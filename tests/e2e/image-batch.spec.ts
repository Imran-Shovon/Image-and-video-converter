import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { download, fixture, skipWithoutOffscreenCanvas } from './helpers';

async function images(count: number) {
  const buffer = await sharp({
    create: { width: 24, height: 16, channels: 3, background: '#73d4b3' },
  })
    .png()
    .toBuffer();
  return Array.from({ length: count }, (_, i) => ({
    name: `image-${i + 1}.png`,
    mimeType: 'image/png',
    buffer,
  }));
}

test('selects ten images, carries the batch between pages, and downloads all results @mobile', async ({
  page,
}) => {
  await skipWithoutOffscreenCanvas(page);
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByText('Drop images, video, PDF or Word here', { exact: true }).click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles(await images(10));
  await expect(page.getByText('10 images ready', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: /Preview of image-/ })).toHaveCount(10);
  await expect(page.getByRole('button', { name: /Crop & rotate image/ })).toBeDisabled();
  await page.getByRole('button', { name: /Convert image/ }).click();
  await expect(page.getByTestId('batch-list').locator('li')).toHaveCount(10);
  await page.getByRole('link', { name: 'Back to workspace' }).click();
  await expect(page.getByText('10 images ready', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Convert image/ }).click();
  await expect(page.getByTestId('batch-list').getByText('Ready', { exact: true })).toHaveCount(10);
  await page.getByTestId('process').click();
  await expect(page.getByRole('heading', { name: /10 files.*10 done/ })).toBeVisible();
  const result = await download(page, 'download-zip');
  expect(result.name).toBe('converted-images.zip');
  const end = result.bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThanOrEqual(0);
  expect(result.bytes.readUInt16LE(end + 10)).toBe(10);
});

test('rejects eleven images and lets the user try again', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(await images(11));
  await expect(page.getByRole('alert')).toContainText('Choose up to 10 images at a time');
  await expect(page.getByRole('button', { name: /Convert image/ })).toHaveCount(0);
  await page.getByTestId('file-input').setInputFiles(await images(2));
  await expect(page.getByText('2 images ready', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove image-2.png', exact: true }).click();
  await expect(page.getByText('File ready', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Crop & rotate image/ })).toBeEnabled();
});

test('rejects mixed image and video batches', async ({ page }) => {
  await page.goto('/');
  await page
    .getByTestId('file-input')
    .setInputFiles([fixture('photo.jpg'), fixture('h264-aac.mp4')]);
  await expect(page.getByRole('alert')).toContainText('Images and videos cannot be combined');
  await expect(page.getByRole('button', { name: /Convert image|Convert video/ })).toHaveCount(0);
});

test('enforces the limit when images are dropped', async ({ page }) => {
  await page.goto('/');
  const payloads = (await images(11)).map(({ name, mimeType, buffer }) => ({
    name,
    mimeType,
    bytes: [...buffer],
  }));
  await page.getByTestId('upload-zone').evaluate((zone, files) => {
    const transfer = new DataTransfer();
    for (const file of files)
      transfer.items.add(
        new File([new Uint8Array(file.bytes)], file.name, { type: file.mimeType }),
      );
    zone.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }),
    );
  }, payloads);
  await expect(page.getByRole('alert')).toContainText('Choose up to 10 images at a time');
});
