import { MediaError } from '@/lib/media/errors';
import type { DocumentFormatId } from '@/lib/media/formats';
import { cleanText, DOCUMENT_BYTES, DOCUMENT_TEXT } from './shared';

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

async function wordXml(file: Blob): Promise<string> {
  const { unzipSync, strFromU8 } = await import('fflate');
  let total = 0;
  let entries = 0;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (entry) => {
      total += entry.originalSize;
      if (++entries > 5000 || total > 50_000_000 || entry.originalSize > 10_000_000)
        throw new MediaError(
          'TOO_LARGE',
          'The expanded Word document is too large. Remove large embedded files and retry.',
        );
      return entry.name === 'word/document.xml' || entry.name === '[Content_Types].xml';
    },
  });
  if (!files['word/document.xml'] || !files['[Content_Types].xml'])
    throw new MediaError('UNSUPPORTED_FORMAT', 'This ZIP file is not a Word DOCX document.');
  const xml = strFromU8(files['word/document.xml']);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new MediaError('UNSUPPORTED_FORMAT', 'Word XML entity declarations are not supported.');
  return xml;
}

export function textFromWordXml(xml: string): string {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (
    document.getElementsByTagName('parsererror').length ||
    document.documentElement.namespaceURI !== WORD_NS ||
    document.documentElement.localName !== 'document'
  )
    throw new MediaError('CORRUPTED_FILE', 'The Word document contains invalid document XML.');
  const paragraphs = Array.from(document.getElementsByTagNameNS(WORD_NS, 'p')).map((p) => {
    let text = '';
    for (const node of p.getElementsByTagNameNS(WORD_NS, '*')) {
      if (node.localName === 't') text += node.textContent ?? '';
      else if (node.localName === 'tab') text += '\t';
      else if (node.localName === 'br' || node.localName === 'cr') text += '\n';
    }
    return text;
  });
  return cleanText(paragraphs.join('\n\n'));
}

async function legacyStreams(file: Blob) {
  const CFB = await import('cfb');
  const container = CFB.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
  const word = CFB.find(container, 'WordDocument');
  if (!word)
    throw new MediaError('UNSUPPORTED_FORMAT', 'This compound file is not a Word DOC document.');
  const bytes = Uint8Array.from(word.content);
  if (bytes.length < 426) throw new MediaError('CORRUPTED_FILE');
  const view = new DataView(bytes.buffer);
  if (view.getUint16(0, true) !== 0xa5ec || view.getUint16(2, true) < 0xc1)
    throw new MediaError(
      'UNSUPPORTED_FORMAT',
      'This DOC version is too old. Save it as DOCX in Word and retry.',
    );
  const flags = view.getUint16(10, true);
  if (flags & 0x8100)
    throw new MediaError(
      'UNSUPPORTED_FORMAT',
      'Password-protected Word files are not supported. Save an unprotected DOCX copy and retry.',
    );
  const table = CFB.find(container, flags & 0x200 ? '1Table' : '0Table');
  if (!table) throw new MediaError('CORRUPTED_FILE');
  return { bytes, table: Uint8Array.from(table.content) };
}

/** Word 97–2003 piece-table text extraction (MS-DOC §2.4.1); formatting and embedded objects are not executed. */
/* eslint-disable no-control-regex -- MS-DOC uses control codes for table cells and fields. */
export function textFromLegacyWord(bytes: Uint8Array, table: Uint8Array): string {
  const fib = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fcClx = fib.getUint32(418, true);
  const lcbClx = fib.getUint32(422, true);
  const mainChars = fib.getUint32(76, true);
  if (mainChars > DOCUMENT_TEXT)
    throw new MediaError(
      'TOO_LARGE',
      'This Word document has too much text. Split it into smaller files.',
    );
  if (fcClx + lcbClx > table.length || !lcbClx)
    throw new MediaError(
      'CORRUPTED_FILE',
      'The DOC text table is missing. Save the file as DOCX and retry.',
    );
  const clx = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let offset = fcClx;
  while (offset < fcClx + lcbClx && table[offset] === 1)
    offset += 3 + clx.getUint16(offset + 1, true);
  if (table[offset] !== 2 || offset + 5 > table.length) throw new MediaError('CORRUPTED_FILE');
  const length = clx.getUint32(offset + 1, true);
  offset += 5;
  const count = (length - 4) / 12;
  if (!Number.isInteger(count) || count < 1 || count > 100000 || offset + length > fcClx + lcbClx)
    throw new MediaError('CORRUPTED_FILE');
  let text = '';
  for (let i = 0; i < count; i++) {
    const start = clx.getUint32(offset + i * 4, true);
    const end = Math.min(mainChars, clx.getUint32(offset + (i + 1) * 4, true));
    if (start >= mainChars) break;
    if (end < start) throw new MediaError('CORRUPTED_FILE');
    const fc = clx.getUint32(offset + (count + 1) * 4 + i * 8 + 2, true);
    const compressed = (fc & 0x40000000) !== 0;
    const position = (fc & 0x3fffffff) / (compressed ? 2 : 1);
    const size = (end - start) * (compressed ? 1 : 2);
    if (!Number.isInteger(position) || position + size > bytes.length)
      throw new MediaError('CORRUPTED_FILE');
    text += new TextDecoder(compressed ? 'windows-1252' : 'utf-16le').decode(
      bytes.subarray(position, position + size),
    );
  }
  return cleanText(
    text
      .replace(/\x07/g, '\t')
      .replace(/\x13[^\x14\x15]*\x14/g, '')
      .replace(/[\x13-\x15]/g, ''),
  );
}

/* eslint-enable no-control-regex */
export async function validateDocument(file: File, format: DocumentFormatId) {
  if (file.size > DOCUMENT_BYTES)
    throw new MediaError('TOO_LARGE', 'PDF and Word documents up to 25 MB are supported.');
  if (format === 'docx') textFromWordXml(await wordXml(file));
  if (format === 'doc') await legacyStreams(file);
}

export async function readWord(file: File, format: 'doc' | 'docx'): Promise<string> {
  const text =
    format === 'docx'
      ? textFromWordXml(await wordXml(file))
      : await legacyStreams(file).then(({ bytes, table }) => textFromLegacyWord(bytes, table));
  if (!text)
    throw new MediaError(
      'CORRUPTED_FILE',
      'This Word document has no readable body text. Image-only Word documents cannot be converted by the text converter.',
    );
  return text;
}
