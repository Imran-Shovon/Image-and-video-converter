import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate';
import * as CFB from 'cfb';
import sharp from 'sharp';

async function pdfFile(pages = 3, scanned = false, rotated = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const page = pdf.addPage([400, 300]);
    if (scanned) {
      const data = Buffer.alloc(900 * 700 * 3);
      let state = 0x12345678;
      for (let j = 0; j < data.length; j++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        data[j] = state >>> 24;
      }
      const image = await pdf.embedPng(
        await sharp(data, { raw: { width: 900, height: 700, channels: 3 } })
          .png()
          .toBuffer(),
      );
      page.drawImage(image, { x: 0, y: 0, width: 400, height: 300 });
    } else
      page.drawText(`Document page ${i}: Hello from the converter`, {
        x: 30,
        y: 200,
        size: 12,
        font,
      });
    if (rotated) page.setRotation(degrees(90));
  }
  return {
    name: 'sample.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save({ useObjectStreams: false })),
  };
}

async function wordFile(text = 'Hello Word\nSecond paragraph') {
  const doc = new Document({
    sections: [
      {
        children: text
          .split('\n')
          .map((line) => new Paragraph({ children: [new TextRun({ text: line, bold: true })] })),
      },
    ],
  });
  return {
    name: 'sample.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await Packer.toBuffer(doc),
  };
}

function legacyFile(encrypted = false) {
  const text = 'Hello legacy Word\rSecond paragraph';
  const word = Buffer.alloc(2048);
  word.writeUInt16LE(0xa5ec, 0);
  word.writeUInt16LE(0xc1, 2);
  word.writeUInt16LE(encrypted ? 0x300 : 0x200, 10);
  word.writeUInt32LE(text.length, 76);
  word.writeUInt32LE(0, 418);
  word.writeUInt32LE(21, 422);
  word.write(text, 1024, 'latin1');
  const table = Buffer.alloc(21);
  table[0] = 2;
  table.writeUInt32LE(16, 1);
  table.writeUInt32LE(text.length, 9);
  table.writeUInt32LE(0x40000800, 15);
  const container = CFB.utils.cfb_new();
  CFB.utils.cfb_add(container, 'WordDocument', word);
  CFB.utils.cfb_add(container, '1Table', table);
  return {
    name: 'legacy.doc',
    mimeType: 'application/msword',
    buffer: Buffer.from(CFB.write(container, { type: 'buffer' })),
  };
}

async function run(page: Page) {
  await page.getByTestId('document-process').click();
  await expect(page.getByTestId('document-result')).toBeVisible();
}
async function download(page: Page) {
  const event = page.waitForEvent('download');
  await page.getByTestId('document-download').click();
  const result = await event;
  const stream = await result.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return { name: result.suggestedFilename(), bytes: Buffer.concat(chunks) };
}

test('uploads a PDF from the workspace and exports selected editable pages to Word @mobile', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(await pdfFile());
  await page.getByRole('button', { name: /PDF & Word tools/ }).click();
  await expect(page.getByRole('img', { name: 'First page of sample.pdf' })).toBeVisible();
  await page.getByLabel('Action', { exact: true }).selectOption('word');
  await page.getByLabel('Pages', { exact: true }).fill('2-3');
  await run(page);
  const result = await download(page);
  expect(result.name).toBe('sample-converted.docx');
  const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
  expect(xml).toContain('Document page 2');
  expect(xml).toContain('Document page 3');
  expect(xml).not.toContain('Document page 1');
  expect(
    await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(),
  ).toMatchObject({ violations: [] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});

test('compresses a scanned PDF and reports a real reduction', async ({ page }) => {
  const input = await pdfFile(1, true);
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(input);
  await expect(page.getByLabel('Compression', { exact: true })).toHaveValue('balanced');
  await expect(page.getByText('Pages become compressed images.', { exact: false })).toBeVisible();
  await run(page);
  const result = await download(page);
  expect(result.bytes.length).toBeLessThan(input.buffer.length);
  expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  await expect(page.getByTestId('document-result')).toContainText('smaller');
});

test('compresses a PDF below a custom KB limit and verifies the downloaded byte size @mobile', async ({
  page,
}) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile(1, true));
  await page.getByRole('switch', { name: 'Target file size', exact: true }).click();
  await page.getByLabel('Target size', { exact: true }).fill('60');
  await run(page);
  await expect(page.getByTestId('document-result')).toContainText('Target size reached');
  const result = await download(page);
  expect(result.bytes.length).toBeLessThanOrEqual(60_000);
  expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  await expect(page.getByTestId('document-result')).toContainText('60 KB');
});

test('supports MB targets and keeps an original that already fits', async ({ page }) => {
  const input = await pdfFile(1);
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(input);
  await page.getByRole('switch', { name: 'Target file size', exact: true }).click();
  await page.getByLabel('Target unit', { exact: true }).selectOption('MB');
  await expect(page.getByLabel('Target size', { exact: true })).toHaveValue('0.5');
  await page.getByLabel('Target size', { exact: true }).fill('1');
  await run(page);
  await expect(page.getByTestId('document-result')).toContainText('kept unchanged');
  expect((await download(page)).bytes.equals(input.buffer)).toBe(true);
});

test('reports an unreachable PDF target without calling it a success', async ({ page }) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile(1));
  await page.getByRole('switch', { name: 'Target file size', exact: true }).click();
  await page.getByLabel('Target size', { exact: true }).fill('0.01');
  await run(page);
  await expect(page.getByTestId('document-result')).toContainText(
    'Target size could not be reached',
  );
  await expect(page.getByTestId('document-result')).toContainText('Over target');
  expect((await download(page)).bytes.length).toBeGreaterThan(10);
});

test('validates empty or excessive targets and supports cancelling a target search', async ({
  page,
}) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile(2, true));
  await page.getByRole('switch', { name: 'Target file size', exact: true }).click();
  await page.getByLabel('Target size', { exact: true }).fill('');
  await expect(page.getByTestId('document-process')).toBeDisabled();
  await page.getByLabel('Target size', { exact: true }).fill('100001');
  await expect(page.getByTestId('document-process')).toBeDisabled();
  await page.getByLabel('Target size', { exact: true }).fill('1');
  await page.getByTestId('document-process').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('document-process')).toBeEnabled();
  await expect(page.getByTestId('document-result')).toHaveCount(0);
});

test('lossless optimization keeps the original when it is already smaller', async ({ page }) => {
  const input = await pdfFile(1);
  const optimized = await PDFDocument.load(input.buffer);
  input.buffer = Buffer.from(await optimized.save());
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(input);
  await page.getByLabel('Compression', { exact: true }).selectOption('lossless');
  await run(page);
  const result = await download(page);
  expect(result.bytes.length).toBeLessThanOrEqual(input.buffer.length);
  expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  await expect(page.getByTestId('document-result')).toContainText('Little or no size reduction');
  await expect(page.getByRole('button', { name: 'Try balanced compression' })).toBeVisible();
  await page.getByRole('button', { name: 'Try balanced compression' }).click();
  await expect(page.getByTestId('document-result')).toBeVisible();
  await expect(page.getByLabel('Compression', { exact: true })).toHaveValue('balanced');
});

test('lossless optimization preserves interactive form fields', async ({ page }) => {
  const input = await pdfFile(1);
  const source = await PDFDocument.load(input.buffer);
  const field = source.getForm().createTextField('customer');
  field.setText('Keep this form');
  field.addToPage(source.getPage(0), { x: 30, y: 100, width: 200, height: 30 });
  input.buffer = Buffer.from(await source.save({ useObjectStreams: false }));
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(input);
  await page.getByLabel('Compression', { exact: true }).selectOption('lossless');
  await run(page);
  const result = await PDFDocument.load((await download(page)).bytes);
  expect(result.getForm().getTextField('customer').getText()).toBe('Keep this form');
});

test('retries an ineffective lossless result with real balanced compression', async ({ page }) => {
  const input = await pdfFile(1, true);
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(input);
  await page.getByLabel('Compression', { exact: true }).selectOption('lossless');
  await run(page);
  await expect(page.getByTestId('document-result')).toContainText('Little or no size reduction');
  await page.getByRole('button', { name: 'Try balanced compression' }).click();
  await expect(page.getByTestId('document-result')).toBeVisible();
  expect((await download(page)).bytes.length).toBeLessThan(input.buffer.length / 2);
  await expect(page.getByRole('heading', { name: 'Your document is ready' })).toBeVisible();
});

test('resizes a rotated PDF to A4 and selects a single page', async ({ page }) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile(2, false, true));
  await page.getByLabel('Compression', { exact: true }).selectOption('lossless');
  await page.getByLabel('Page size').selectOption('a4');
  await page.getByLabel('Pages', { exact: true }).fill('2');
  await run(page);
  const result = await download(page);
  const pdf = await PDFDocument.load(result.bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 1);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(841.89, 1);
  expect(pdf.getPage(0).getRotation().angle).toBe(0);
});

test('exports scanned pages to Word images and explains that OCR is not included', async ({
  page,
}) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile(1, true));
  await page.getByLabel('Action', { exact: true }).selectOption('word');
  await run(page);
  const result = await download(page);
  const entries = unzipSync(result.bytes);
  expect(
    Object.keys(entries).some((name) => name.startsWith('word/media/') && name.endsWith('.jpg')),
  ).toBe(true);
  await expect(page.getByTestId('document-result')).toContainText('not editable');
});

test('converts DOCX to a valid PDF and extracts its full text', async ({ page }) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await wordFile());
  await expect(page.getByTestId('document-text-preview')).toContainText('Hello Word');
  await run(page);
  const result = await download(page);
  expect(result.name).toBe('sample-converted.pdf');
  expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  await page.goto('/document');
  await page
    .getByTestId('file-input')
    .setInputFiles({ name: result.name, mimeType: 'application/pdf', buffer: result.bytes });
  await page.getByLabel('Action', { exact: true }).selectOption('text');
  await run(page);
  expect((await download(page)).bytes.toString()).toContain('Second paragraph');
});

test('converts Unicode Word text to PDF without replacing its characters @mobile', async ({
  page,
}) => {
  await page.goto('/document');
  await page
    .getByTestId('file-input')
    .setInputFiles(await wordFile('বাংলা লেখা — Unicode document'));
  await run(page);
  expect((await PDFDocument.load((await download(page)).bytes)).getPageCount()).toBe(1);
  await expect(page.getByTestId('document-result')).toContainText('device fonts');
});

test('reads legacy DOC and exports modern DOCX', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(legacyFile());
  await page.getByRole('button', { name: /PDF & Word tools/ }).click();
  await expect(page.getByTestId('document-text-preview')).toContainText('Hello legacy Word');
  await page.getByLabel('Action', { exact: true }).selectOption('word');
  await run(page);
  expect(strFromU8(unzipSync((await download(page)).bytes)['word/document.xml']!)).toContain(
    'Hello legacy Word',
  );
});

test('rejects encrypted DOC, fake Word ZIPs, and corrupted PDF files', async ({ page }) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(legacyFile(true));
  await expect(page.getByRole('alert')).toContainText('Password-protected');
  await page.getByTestId('file-input').setInputFiles({
    name: 'fake.docx',
    mimeType: 'application/zip',
    buffer: Buffer.from(zipSync({ 'not-word.xml': strToU8('<hello/>') })),
  });
  await expect(page.getByRole('alert')).toContainText('not a Word DOCX');
  await page.getByTestId('file-input').setInputFiles({
    name: 'bad.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\nnot a PDF'),
  });
  await expect(page.getByRole('alert')).toContainText('could not be read');
});

test('validates page ranges and leaves the source available after cancellation', async ({
  page,
}) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile());
  await page.getByLabel('Pages', { exact: true }).fill('9');
  await expect(page.getByTestId('document-process')).toBeDisabled();
  await page.getByLabel('Pages', { exact: true }).fill('1-2');
  await page.getByLabel('Action', { exact: true }).selectOption('word');
  await page.getByLabel('Word export').selectOption('images');
  await page.getByTestId('document-process').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('document-process')).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'sample.pdf', exact: true })).toBeVisible();
  await expect(page.getByTestId('document-result')).toHaveCount(0);
});

test('extracts selectable PDF text and rejects text export for a scanned PDF', async ({ page }) => {
  await page.goto('/document');
  await page.getByTestId('file-input').setInputFiles(await pdfFile(1));
  await page.getByLabel('Action', { exact: true }).selectOption('text');
  await run(page);
  expect((await download(page)).bytes.toString()).toContain('Document page 1');
  await page.getByRole('button', { name: 'Choose another document' }).click();
  await page.getByTestId('file-input').setInputFiles(await pdfFile(1, true));
  await page.getByLabel('Action', { exact: true }).selectOption('text');
  await page.getByTestId('document-process').click();
  await expect(page.getByRole('alert')).toContainText('No selectable text');
});
