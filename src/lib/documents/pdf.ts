import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { Document, Packer, Paragraph, TextRun, ImageRun } from 'docx';
import { MediaError } from '@/lib/media/errors';
import { checkCancelled, cleanText, DOCUMENT_PAGES, DOCX_MIME, pageNumbers } from './shared';
import { pdfTargetBytes, type PdfTargetSize } from './shared';
import { searchPdfTarget, PDF_TARGET_ATTEMPTS } from './target-size';

GlobalWorkerOptions.workerSrc = workerUrl;
export type PaperSize = 'original' | 'a4' | 'letter';
export type DocumentAction = 'compress' | 'word' | 'pdf' | 'text';
export type Compression = 'lossless' | 'balanced' | 'small';
export interface DocumentOptions {
  action: DocumentAction;
  pages: string;
  paper: PaperSize;
  compression: Compression;
  wordMode: 'text' | 'images';
  targetSize?: PdfTargetSize;
}
export interface DocumentResult {
  blob: Blob;
  filename: string;
  pages: number;
  notes: string[];
  target?: { bytes: number; met: boolean };
}
export type Progress = (fraction: number, label: string) => void;
const PAPER = { a4: [595.28, 841.89], letter: [612, 792] } as const;

export async function openPdf(file: Blob, signal?: AbortSignal): Promise<PDFDocumentProxy> {
  checkCancelled(signal);
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
  });
  const abort = () => {
    void task.destroy();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    checkCancelled(signal);
    const pdf = await task.promise;
    if (pdf.numPages < 1 || pdf.numPages > DOCUMENT_PAGES) {
      await pdf.loadingTask.destroy();
      throw new MediaError(
        'TOO_LARGE',
        `Documents with up to ${DOCUMENT_PAGES} pages are supported.`,
      );
    }
    return pdf;
  } catch (error) {
    signal?.removeEventListener('abort', abort);
    await task.destroy();
    checkCancelled(signal);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

async function renderPage(
  pdf: PDFDocumentProxy,
  number: number,
  dpi: number,
  quality: number,
  signal?: AbortSignal,
  png = false,
) {
  checkCancelled(signal);
  const page = await pdf.getPage(number);
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(
    dpi / 72,
    Math.sqrt(4_000_000 / (natural.width * natural.height)),
    32767 / Math.max(natural.width, natural.height),
  );
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const task = page.render({ canvas, viewport, background: '#ffffff' });
  const abort = () => task.cancel();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    checkCancelled(signal);
    await task.promise;
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new MediaError('ENCODER_FAILED'))),
        png ? 'image/png' : 'image/jpeg',
        quality,
      ),
    );
    checkCancelled(signal);
    return {
      blob,
      width: natural.width,
      height: natural.height,
      pixelWidth: canvas.width,
      pixelHeight: canvas.height,
    };
  } finally {
    signal?.removeEventListener('abort', abort);
    canvas.width = canvas.height = 1;
    page.cleanup();
  }
}

export async function pdfPreview(file: Blob, signal?: AbortSignal) {
  const pdf = await openPdf(file, signal);
  try {
    const preview = await renderPage(pdf, 1, 72, 0.8, signal);
    return { pages: pdf.numPages, preview: preview.blob };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function paragraphLines(
  items: Awaited<
    ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['getTextContent']>
  >['items'],
): string[] {
  const lines: string[] = [];
  let line = '';
  let lastY: number | undefined;
  for (const item of items) {
    if (!('str' in item)) continue;
    const y = item.transform[5] as number;
    if (lastY !== undefined && Math.abs(y - lastY) > 3 && line.trim()) {
      lines.push(line.trim());
      line = '';
    }
    line += (line && !/\s$/.test(line) && !/^\s/.test(item.str) ? ' ' : '') + item.str;
    lastY = y;
    if (item.hasEOL) {
      lines.push(line.trim());
      line = '';
      lastY = undefined;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

function outputName(name: string, operation: string, ext: string) {
  return `${name.replace(/\.[^.]+$/, '') || 'document'}-${operation}.${ext}`;
}

export async function exportPdf(
  file: File,
  options: DocumentOptions,
  signal: AbortSignal,
  progress: Progress,
): Promise<DocumentResult> {
  const pdf = await openPdf(file, signal);
  const abort = () => {
    void pdf.loadingTask.destroy();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const pages = pageNumbers(options.pages, pdf.numPages);
    const notes: string[] = [];
    const targetBytes =
      options.action === 'compress' ? pdfTargetBytes(options.targetSize) : undefined;
    if (targetBytes !== undefined) {
      const canKeepOriginal = options.paper === 'original' && pages.length === pdf.numPages;
      if (canKeepOriginal && file.size <= targetBytes)
        return {
          blob: file,
          filename: outputName(file.name, 'optimized', 'pdf'),
          pages: pages.length,
          notes: ['The original is already within the target size and was kept unchanged.'],
          target: { bytes: targetBytes, met: true },
        };
      const searched = await searchPdfTarget(
        targetBytes,
        async (dpi, quality, attempt) => {
          const candidate = await PDFDocument.create();
          for (const [index, number] of pages.entries()) {
            checkCancelled(signal);
            progress(
              ((attempt - 1 + index / pages.length) / PDF_TARGET_ATTEMPTS) * 0.9,
              `Trying target size: attempt ${attempt}, page ${index + 1} of ${pages.length}`,
            );
            const rendered = await renderPage(pdf, number, dpi, quality, signal);
            const dimensions =
              options.paper === 'original'
                ? [rendered.width, rendered.height]
                : PAPER[options.paper];
            const page = candidate.addPage([dimensions[0]!, dimensions[1]!]);
            const image = await candidate.embedJpg(await rendered.blob.arrayBuffer());
            const scale = Math.min(
              dimensions[0]! / rendered.width,
              dimensions[1]! / rendered.height,
            );
            page.drawImage(image, {
              x: (dimensions[0]! - rendered.width * scale) / 2,
              y: (dimensions[1]! - rendered.height * scale) / 2,
              width: rendered.width * scale,
              height: rendered.height * scale,
            });
          }
          checkCancelled(signal);
          return new Blob(
            [(await candidate.save({ useObjectStreams: true })) as Uint8Array<ArrayBuffer>],
            { type: 'application/pdf' },
          );
        },
        signal,
      );
      let blob = searched.best.blob;
      notes.push(
        'Target-size compression adjusts image quality and resolution. Pages become images; text search, selection, links and form fields are removed.',
      );
      if (canKeepOriginal && file.size < blob.size) {
        blob = file;
        notes.length = 0;
        notes.push(
          'The original was smaller than every compression attempt and was kept unchanged.',
        );
      }
      if (blob.size > targetBytes)
        notes.push(
          'The target could not be reached within the quality and resolution limits. This is the smallest result found; try a larger target or fewer pages.',
        );
      return {
        blob,
        filename: outputName(file.name, 'optimized', 'pdf'),
        pages: pages.length,
        notes,
        target: { bytes: targetBytes, met: blob.size <= targetBytes },
      };
    }
    if (options.action === 'word' || options.action === 'text') {
      const sections: ConstructorParameters<typeof Document>[0]['sections'][number][] = [];
      const texts: string[] = [];
      let imagePages = 0;
      for (const [index, number] of pages.entries()) {
        checkCancelled(signal);
        progress(index / pages.length, `Reading page ${number} of ${pdf.numPages}`);
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: 1 });
        const lines = paragraphLines((await page.getTextContent()).items);
        texts.push(lines.join('\n'));
        const useImage =
          options.action === 'word' && (options.wordMode === 'images' || !lines.join('').trim());
        const dimensions =
          options.paper === 'original' ? [viewport.width, viewport.height] : PAPER[options.paper];
        if (useImage) {
          imagePages++;
          const rendered = await renderPage(pdf, number, 120, 0.85, signal);
          const scale = Math.min(
            (dimensions[0]! - 6) / viewport.width,
            (dimensions[1]! - 6) / viewport.height,
          );
          sections.push({
            properties: {
              page: {
                size: {
                  width: Math.round(dimensions[0]! * 20),
                  height: Math.round(dimensions[1]! * 20),
                },
                margin: { top: 0, bottom: 0, left: 0, right: 0 },
              },
            },
            children: [
              new Paragraph({
                spacing: { before: 0, after: 0 },
                children: [
                  new ImageRun({
                    type: 'jpg',
                    data: new Uint8Array(await rendered.blob.arrayBuffer()),
                    transformation: {
                      width: (viewport.width * scale * 96) / 72,
                      height: (viewport.height * scale * 96) / 72,
                    },
                  }),
                ],
              }),
            ],
          });
        } else {
          sections.push({
            properties: {
              page: {
                size: {
                  width: Math.round(dimensions[0]! * 20),
                  height: Math.round(dimensions[1]! * 20),
                },
                margin: { top: 720, bottom: 720, left: 720, right: 720 },
              },
            },
            children: lines.map(
              (line) =>
                new Paragraph({
                  children: [new TextRun({ text: line, size: 22 })],
                  spacing: { after: 80 },
                }),
            ),
          });
        }
        page.cleanup();
      }
      const text = cleanText(texts.join('\n\n'));
      if (options.action === 'text') {
        if (!text)
          throw new MediaError(
            'UNSUPPORTED_FORMAT',
            'No selectable text was found. This may be a scanned PDF; use Word export with page images. OCR is not available.',
          );
        return {
          blob: new Blob([text], { type: 'text/plain;charset=utf-8' }),
          filename: outputName(file.name, 'text', 'txt'),
          pages: pages.length,
          notes: ['Only selectable PDF text is included. Scanned page text requires OCR.'],
        };
      }
      notes.push(
        imagePages === pages.length
          ? 'Word output uses the modern .docx format with page images to preserve the document appearance.'
          : 'Word output uses the modern .docx format. Extracted text is editable, but columns, tables, fonts and exact layout may change.',
      );
      if (imagePages)
        notes.push(
          `${imagePages} page(s) were inserted as images to preserve their appearance. Text on those pages is not editable; OCR is not included.`,
        );
      progress(0.95, 'Creating Word document');
      checkCancelled(signal);
      return {
        blob: await Packer.toBlob(new Document({ sections })),
        filename: outputName(file.name, 'converted', 'docx'),
        pages: pages.length,
        notes,
      };
    }

    let output = await PDFDocument.create();
    if (options.compression === 'lossless') {
      const original = await PDFDocument.load(await file.arrayBuffer());
      const keepDocument = options.paper === 'original' && pages.length === pdf.numPages;
      if (keepDocument) output = original;
      const copied =
        options.paper === 'original' && !keepDocument
          ? await output.copyPages(
              original,
              pages.map((p) => p - 1),
            )
          : [];
      for (const [index, number] of pages.entries()) {
        checkCancelled(signal);
        progress(index / pages.length, `Optimizing page ${index + 1} of ${pages.length}`);
        if (keepDocument) continue;
        if (options.paper !== 'original') {
          const [w, h] = PAPER[options.paper];
          const source = original.getPage(number - 1);
          const { width, height } = source.getSize();
          const rotation = ((source.getRotation().angle % 360) + 360) % 360;
          const visualWidth = rotation % 180 ? height : width;
          const visualHeight = rotation % 180 ? width : height;
          const scale = Math.min(w / visualWidth, h / visualHeight);
          const page = output.addPage([w, h]);
          if (source.node.Contents()) {
            const embedded = await output.embedPage(source);
            const dx = rotation === 180 ? width : rotation === 270 ? height : 0;
            const dy = rotation === 90 ? width : rotation === 180 ? height : 0;
            page.drawPage(embedded, {
              x: (w - visualWidth * scale) / 2 + dx * scale,
              y: (h - visualHeight * scale) / 2 + dy * scale,
              width: width * scale,
              height: height * scale,
              rotate: degrees(-rotation),
            });
          }
        } else output.addPage(copied[index]!);
      }
      notes.push(
        'Lossless optimization keeps PDF text and page artwork. Some PDFs are already optimized and cannot be made smaller.',
      );
      if (options.paper !== 'original')
        notes.push(
          'Page resizing keeps page artwork but does not retain interactive annotations, links or forms.',
        );
    } else {
      const small = options.compression === 'small';
      for (const [index, number] of pages.entries()) {
        progress(index / pages.length, `Compressing page ${index + 1} of ${pages.length}`);
        const rendered = await renderPage(
          pdf,
          number,
          small ? 90 : 130,
          small ? 0.5 : 0.75,
          signal,
        );
        const dimensions =
          options.paper === 'original' ? [rendered.width, rendered.height] : PAPER[options.paper];
        const page = output.addPage([dimensions[0]!, dimensions[1]!]);
        const image = await output.embedJpg(await rendered.blob.arrayBuffer());
        const scale = Math.min(dimensions[0]! / rendered.width, dimensions[1]! / rendered.height);
        page.drawImage(image, {
          x: (dimensions[0]! - rendered.width * scale) / 2,
          y: (dimensions[1]! - rendered.height * scale) / 2,
          width: rendered.width * scale,
          height: rendered.height * scale,
        });
      }
      notes.push(
        'Pages were flattened into compressed images. Text selection, search, links and form fields are removed.',
      );
    }
    checkCancelled(signal);
    const bytes = await output.save({ useObjectStreams: true });
    let blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
    if (options.paper === 'original' && pages.length === pdf.numPages && blob.size >= file.size) {
      blob = file;
      notes.length = 0;
      notes.push(
        'The original is already smaller, so it is kept without increasing the file size.',
      );
    }
    return {
      blob,
      filename: outputName(file.name, 'optimized', 'pdf'),
      pages: pages.length,
      notes,
    };
  } finally {
    signal.removeEventListener('abort', abort);
    await pdf.loadingTask.destroy();
  }
}

export async function exportWord(
  file: File,
  text: string,
  options: DocumentOptions,
  signal: AbortSignal,
  progress: Progress,
): Promise<DocumentResult> {
  checkCancelled(signal);
  const notes = [
    'Word conversion keeps body text and paragraphs. Tables are flattened; images, headers, footers and original formatting are not retained.',
  ];
  if (options.action === 'text')
    return {
      blob: new Blob([text], { type: 'text/plain;charset=utf-8' }),
      filename: outputName(file.name, 'text', 'txt'),
      pages: 0,
      notes,
    };
  if (options.action === 'word') {
    const blob = await Packer.toBlob(
      new Document({
        sections: [{ children: text.split('\n').map((line) => new Paragraph(line)) }],
      }),
    );
    return {
      blob: new Blob([blob], { type: DOCX_MIME }),
      filename: outputName(file.name, 'converted', 'docx'),
      pages: 0,
      notes,
    };
  }
  const output = await PDFDocument.create();
  const font = await output.embedFont(StandardFonts.Helvetica);
  const supported = new Set(font.getCharacterSet());
  const selectable = [...text].every(
    (char) => char === '\n' || char === '\t' || supported.has(char.codePointAt(0)!),
  );
  const [width, height] = options.paper === 'letter' ? PAPER.letter : PAPER.a4;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new MediaError('CODEC_UNAVAILABLE');
  ctx.font = '16px sans-serif';
  const measure = (s: string) =>
    selectable ? font.widthOfTextAtSize(s, 12) : ctx.measureText(s).width * 0.75;
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.replace(/\t/g, '    ').split(/(\s+)/)) {
      if (measure(line + word) <= width - 96) {
        line += word;
        continue;
      }
      if (line) {
        lines.push(line.trimEnd());
        line = '';
      }
      for (const char of word) {
        if (measure(line + char) > width - 96 && line) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  const perPage = Math.floor((height - 96) / 18);
  const count = Math.ceil(lines.length / perPage);
  if (count > DOCUMENT_PAGES)
    throw new MediaError(
      'TOO_LARGE',
      `The reflowed document exceeds ${DOCUMENT_PAGES} pages. Split it into smaller files.`,
    );
  try {
    for (let i = 0; i < count; i++) {
      checkCancelled(signal);
      progress(i / count, `Creating PDF page ${i + 1} of ${count}`);
      const page = output.addPage([width, height]);
      const pageLines = lines.slice(i * perPage, (i + 1) * perPage);
      if (selectable) {
        pageLines.forEach((line, index) => {
          if (line)
            page.drawText(line, {
              x: 48,
              y: height - 60 - index * 18,
              size: 12,
              font,
              color: rgb(0, 0, 0),
            });
        });
      } else {
        canvas.width = Math.ceil(width * 2);
        canvas.height = Math.ceil(height * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.font = '24px sans-serif';
        ctx.fillStyle = '#000000';
        pageLines.forEach((line, index) => ctx.fillText(line, 96, 120 + index * 36));
        const png = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (result) => (result ? resolve(result) : reject(new MediaError('ENCODER_FAILED'))),
            'image/png',
          ),
        );
        page.drawImage(await output.embedPng(await png.arrayBuffer()), {
          x: 0,
          y: 0,
          width,
          height,
        });
      }
    }
    if (!selectable)
      notes.push(
        'Text uses characters outside the built-in PDF font. Pages were rendered with your device fonts to retain their appearance; PDF text is not selectable.',
      );
    return {
      blob: new Blob([(await output.save()) as Uint8Array<ArrayBuffer>], {
        type: 'application/pdf',
      }),
      filename: outputName(file.name, 'converted', 'pdf'),
      pages: count,
      notes,
    };
  } finally {
    canvas.width = canvas.height = 1;
  }
}
