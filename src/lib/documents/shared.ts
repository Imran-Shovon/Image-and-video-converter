import { MediaError } from '@/lib/media/errors';

export const DOCUMENT_BYTES = 25_000_000;
export const DOCUMENT_PAGES = 100;
export const DOCUMENT_TEXT = 2_000_000;
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export interface PdfTargetSize {
  value: number;
  unit: 'KB' | 'MB';
}

export function pdfTargetBytes(target?: PdfTargetSize): number | undefined {
  if (!target) return undefined;
  const bytes = Math.floor(target.value * (target.unit === 'MB' ? 1_000_000 : 1000));
  if (!Number.isFinite(bytes) || bytes < 1 || bytes > 100_000_000)
    throw new MediaError(
      'INVALID_SETTINGS',
      'Enter a target file size greater than zero and no larger than 100 MB.',
    );
  return bytes;
}

export function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new MediaError('CANCELLED');
}

export function pageNumbers(value: string, count: number): number[] {
  if (!Number.isInteger(count) || count < 1 || count > DOCUMENT_PAGES)
    throw new MediaError(
      'TOO_LARGE',
      `Documents with up to ${DOCUMENT_PAGES} pages are supported.`,
    );
  if (!value.trim()) return Array.from({ length: count }, (_, i) => i + 1);
  const pages = new Set<number>();
  for (const part of value.split(',')) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!match)
      throw new MediaError(
        'INVALID_SETTINGS',
        'Use page numbers such as 1-3, 5. Leave blank for all pages.',
      );
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > count)
      throw new MediaError(
        'INVALID_SETTINGS',
        `Choose pages between 1 and ${count}, with ranges in ascending order.`,
      );
    for (let i = start; i <= end; i++) pages.add(i);
  }
  return [...pages].sort((a, b) => a - b);
}

export function cleanText(text: string): string {
  if (text.length > DOCUMENT_TEXT)
    throw new MediaError(
      'TOO_LARGE',
      'This document has too much text to process in the browser. Split it into smaller documents.',
    );
  return (
    text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex -- XML/Word export cannot contain these control codes.
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .trim()
  );
}

export function documentError(error: unknown): MediaError {
  if (error instanceof MediaError) return error;
  const name = error instanceof Error ? error.name : '';
  if (/password|encrypt/i.test(name))
    return new MediaError(
      'UNSUPPORTED_FORMAT',
      'Password-protected documents cannot be converted. Open the document in its original app and save an unprotected copy.',
    );
  return new MediaError(
    'CORRUPTED_FILE',
    'This document could not be read. It may be damaged, encrypted, or use an unsupported document version.',
  );
}
