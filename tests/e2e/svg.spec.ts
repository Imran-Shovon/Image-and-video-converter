import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { download, runTool, skipWithoutOffscreenCanvas } from './helpers';

const source =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80"><rect x="20" y="10" width="60" height="40" fill="#ff0000"/></svg>';
const file = (text = source, name = 'art.svg') => ({
  name,
  mimeType: 'image/svg+xml',
  buffer: Buffer.from(text),
});

test.beforeEach(({ page }) => skipWithoutOffscreenCanvas(page));

for (const format of ['png', 'jpeg', 'webp', 'avif', 'gif', 'bmp']) {
  test(`converts SVG to ${format} with the document dimensions`, async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('file-input').setInputFiles(file());
    await expect(page.getByRole('img', { name: 'Preview of art.svg' })).toBeVisible();
    await page.getByRole('button', { name: /Convert image/ }).click();
    await expect(page.getByTestId('process')).toBeEnabled();
    await page.getByLabel('Output format').selectOption(format);
    await runTool(page);
    const result = await download(page);
    expect(result.name).toBe(`art-converted.${format === 'jpeg' ? 'jpg' : format}`);
    if (format === 'bmp') {
      expect(result.bytes.subarray(0, 2).toString()).toBe('BM');
      expect([result.bytes.readInt32LE(18), result.bytes.readInt32LE(22)]).toEqual([120, 80]);
    } else {
      expect(await sharp(result.bytes).metadata()).toMatchObject({ width: 120, height: 80 });
    }
    if (format === 'png') {
      const red = await sharp(result.bytes)
        .extract({ left: 30, top: 20, width: 1, height: 1 })
        .ensureAlpha()
        .raw()
        .toBuffer();
      expect([...red]).toEqual([255, 0, 0, 255]);
      const corner = await sharp(result.bytes)
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .ensureAlpha()
        .raw()
        .toBuffer();
      expect(corner[3]).toBe(0);
    }
  });
}

for (const format of ['png', 'jpeg'] as const) {
  test(`traces ${format} into real SVG paths and accepts the SVG again @mobile`, async ({
    page,
  }) => {
    let input = sharp(Buffer.from(source));
    if (format === 'jpeg') input = input.flatten({ background: '#ffffff' });
    const buffer = await input.toFormat(format).toBuffer();
    await page.goto('/image/convert');
    await page
      .getByTestId('file-input')
      .setInputFiles({ name: `logo.${format}`, mimeType: `image/${format}`, buffer });
    await page.getByLabel('Output format').selectOption('svg');
    await page.getByRole('slider', { name: 'Vector colours' }).press('Home');
    await page.getByRole('slider', { name: 'Vector colours' }).press('ArrowRight');
    await runTool(page);
    const result = await download(page);
    expect(result.name).toBe('logo-converted.svg');
    const text = result.bytes.toString();
    expect(text).toContain('<path');
    expect(text).not.toMatch(/<image\b|data:image|<script\b/);
    expect(await sharp(result.bytes).metadata()).toMatchObject({
      width: 120,
      height: 80,
      format: 'svg',
    });
    const center = await sharp(result.bytes)
      .extract({ left: 40, top: 30, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer();
    expect(center[0]).toBeGreaterThan(220);
    expect(center[1]).toBeLessThan(35);
    if (format === 'png') {
      const corner = await sharp(result.bytes)
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .ensureAlpha()
        .raw()
        .toBuffer();
      expect(corner[3]).toBe(0);
    }
    await page.goto('/image/convert');
    await page
      .getByTestId('file-input')
      .setInputFiles({ name: result.name, mimeType: 'image/svg+xml', buffer: result.bytes });
    await page.getByLabel('Output format').selectOption('png');
    await runTool(page);
    expect(await sharp((await download(page)).bytes).metadata()).toMatchObject({
      width: 120,
      height: 80,
      format: 'png',
    });
  });
}

test('resizes a viewBox-only SVG and detects it despite a wrong file extension', async ({
  page,
}) => {
  await page.goto('/image/resize');
  await page
    .getByTestId('file-input')
    .setInputFiles({
      ...file(source.replace('width="120" height="80" ', '')),
      name: 'art.txt',
      mimeType: 'text/plain',
    });
  await expect(page.getByTestId('process')).toBeEnabled();
  await page.getByLabel('Output format').selectOption('png');
  await runTool(page);
  expect(await sharp((await download(page)).bytes).metadata()).toMatchObject({
    width: 60,
    height: 40,
  });
});

test('converts a batch containing SVG and PNG images to SVG', async ({ page }) => {
  await page.goto('/');
  await page
    .getByTestId('file-input')
    .setInputFiles([
      file(),
      {
        name: 'raster.png',
        mimeType: 'image/png',
        buffer: await sharp(Buffer.from(source)).png().toBuffer(),
      },
    ]);
  await page.getByRole('button', { name: /Convert image/ }).click();
  await expect(page.getByTestId('batch-list').getByText('Ready', { exact: true })).toHaveCount(2);
  await page.getByLabel('Output format').selectOption('svg');
  await page.getByTestId('process').click();
  await expect(page.getByRole('heading', { name: /2 files.*2 done/ })).toBeVisible();
  const result = await download(page, 'download-zip');
  expect(result.name).toBe('converted-images.zip');
  expect(result.bytes.toString()).toContain('art-converted.svg');
  expect(result.bytes.toString()).toContain('raster-converted.svg');
});

test('rejects malformed, oversized and scripted SVGs', async ({ page }) => {
  await page.goto('/');
  for (const [text, message] of [
    ['<svg><path></svg>', 'not valid XML'],
    [source.replace('width="120"', 'width="999999999"'), 'image limits'],
    [source.replace('</svg>', '<script>alert(1)</script></svg>'), 'scripts'],
  ]) {
    await page.getByTestId('file-input').setInputFiles(file(text));
    await expect(page.getByRole('alert')).toContainText(message!);
  }
});

test('does not fetch external SVG resources', async ({ page }) => {
  const external: string[] = [];
  await page.route('https://svg-external.invalid/**', (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto('/image/convert');
  await page
    .getByTestId('file-input')
    .setInputFiles(
      file(
        source.replace(
          '</svg>',
          '<image href="https://svg-external.invalid/image.png" width="10" height="10"/><style>@import url("https://svg-external.invalid/style.css");</style></svg>',
        ),
      ),
    );
  await page.getByLabel('Output format').selectOption('png');
  await runTool(page);
  await download(page);
  expect(external).toEqual([]);
});
