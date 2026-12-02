// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { pageNumbers, documentError, cleanText } from '@/lib/documents/shared';
import { textFromLegacyWord, textFromWordXml, validateDocument } from '@/lib/documents/word';
import { zipSync, strToU8 } from 'fflate';
import { File as NodeFile } from 'node:buffer';
import { sniff } from '@/lib/media/detect';

describe('document pages and validation', () => {
  it('selects all pages or sorted deduplicated ranges', () => {
    expect(pageNumbers('', 4)).toEqual([1, 2, 3, 4]);
    expect(pageNumbers('4, 1-3, 2', 4)).toEqual([1, 2, 3, 4]);
    expect(pageNumbers('2-3', 4)).toEqual([2, 3]);
  });
  it.each(['0', '5', '3-1', '1,', '1.5', '-1', '1-1000000000', 'no'])(
    'rejects invalid page ranges: %s',
    (value) => {
      expect(() => pageNumbers(value, 4)).toThrow();
    },
  );
  it('rejects excessive page and text counts', () => {
    expect(() => pageNumbers('', 101)).toThrow('100 pages');
    expect(() => cleanText('x'.repeat(2_000_001))).toThrow('too much text');
  });
  it('gives a useful password error without exposing parser internals', () => {
    const error = new Error('private internal details');
    error.name = 'PasswordException';
    expect(documentError(error).detail).toContain('Password-protected');
    expect(documentError(new Error('private internal details')).detail).not.toContain(
      'private internal details',
    );
  });
  it('recognizes document container signatures independently of file extensions', () => {
    expect(sniff(new TextEncoder().encode('%PDF-1.7\n'))).toEqual({ kind: 'known', format: 'pdf' });
    expect(sniff(new Uint8Array([0x50, 0x4b, 3, 4]))).toEqual({ kind: 'known', format: 'docx' });
    expect(sniff(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toEqual({
      kind: 'known',
      format: 'doc',
    });
  });
});

describe('Word body text', () => {
  it('rejects an unrelated ZIP, entity declarations and a DOCX decompression bomb', async () => {
    const input = (entries: Record<string, Uint8Array>) =>
      new NodeFile([zipSync(entries)], 'test.docx') as unknown as File;
    await expect(
      validateDocument(input({ 'not-word.xml': strToU8('<test/>') }), 'docx'),
    ).rejects.toThrow('not a Word DOCX');
    await expect(
      validateDocument(
        input({
          '[Content_Types].xml': strToU8('<Types/>'),
          'word/document.xml': strToU8('<!DOCTYPE foo><foo/>'),
        }),
        'docx',
      ),
    ).rejects.toThrow('entity declarations');
    await expect(
      validateDocument(
        input({
          '[Content_Types].xml': strToU8('<Types/>'),
          'word/document.xml': new Uint8Array(10_000_001),
        }),
        'docx',
      ),
    ).rejects.toThrow('expanded Word document');
  });
  it('keeps text, Unicode, tabs and paragraph boundaries while ignoring embedded markup', () => {
    const xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t><w:tab/><w:t>world বাংলা</w:t><w:br/><w:t>Next line</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>';
    expect(textFromWordXml(xml)).toBe('Hello\tworld বাংলা\nNext line\n\nSecond paragraph');
    expect(document.querySelector('w\\:document')).toBeNull();
  });
  it('rejects malformed or unrelated XML', () => {
    expect(() => textFromWordXml('<w:document>')).toThrow();
    expect(() => textFromWordXml('<html/>')).toThrow();
  });
  it.each([true, false])('reads a DOC piece table, compressed=%s', (compressed) => {
    const text = compressed ? 'Legacy Word\rSecond paragraph' : 'Unicode বাংলা\rSecond paragraph';
    const bytes = new Uint8Array(2048);
    const fib = new DataView(bytes.buffer);
    fib.setUint32(418, 0, true);
    fib.setUint32(422, 21, true);
    fib.setUint32(76, text.length, true);
    if (compressed)
      bytes.set(
        [...text].map((c) => c.charCodeAt(0)),
        1024,
      );
    else
      for (let i = 0; i < text.length; i++) fib.setUint16(1024 + i * 2, text.charCodeAt(i), true);
    const table = new Uint8Array(21);
    const view = new DataView(table.buffer);
    table[0] = 2;
    view.setUint32(1, 16, true);
    view.setUint32(9, text.length, true);
    view.setUint32(15, compressed ? 0x40000000 | 2048 : 1024, true);
    expect(textFromLegacyWord(bytes, table)).toBe(text.replace('\r', '\n'));
    view.setUint32(15, 0x3fffffff, true);
    expect(() => textFromLegacyWord(bytes, table)).toThrow();
  });
});
