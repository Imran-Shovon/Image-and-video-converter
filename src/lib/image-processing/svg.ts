import { sniffBlob } from '@/lib/media/detect';
import { MediaError } from '@/lib/media/errors';
import { getLimits } from '@/lib/media/limits';
import { prepareSvg } from '@/lib/media/svg';

const rasterized = new WeakMap<Blob, Blob>();

/** SVG is rendered only as an isolated image, then handed to the pixel worker as PNG. */
export async function rasterizeSvg(
  file: Blob,
  signal?: AbortSignal,
): Promise<{ file: Blob; svg: boolean }> {
  const cached = rasterized.get(file);
  if (cached) return { file: cached, svg: true };
  const detected = await sniffBlob(file);
  if (detected.kind !== 'known' || detected.format !== 'svg') return { file, svg: false };
  if (file.size > getLimits().imageBytes) throw new MediaError('TOO_LARGE');
  const { blob, header } = prepareSvg(await file.text(), getLimits());
  if (signal?.aborted) throw new MediaError('CANCELLED');
  const image = new Image();
  const url = URL.createObjectURL(blob);
  const canvas = document.createElement('canvas');
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: MediaError) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        image.onload = null;
        image.onerror = null;
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => finish(new MediaError('CANCELLED'));
      const timer = setTimeout(
        () =>
          finish(new MediaError('TIMEOUT', 'The SVG took too long to render. Try a simpler SVG.')),
        30_000,
      );
      image.onload = () => finish();
      image.onerror = () =>
        finish(
          new MediaError(
            'CORRUPTED_FILE',
            'This SVG could not be rendered. Export a self-contained SVG and retry.',
          ),
        );
      signal?.addEventListener('abort', onAbort, { once: true });
      image.src = url;
    });
    if (signal?.aborted) throw new MediaError('CANCELLED');
    canvas.width = header.width;
    canvas.height = header.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new MediaError('CODEC_UNAVAILABLE');
    ctx.drawImage(image, 0, 0, header.width, header.height);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new MediaError('ENCODER_FAILED'))),
        'image/png',
      ),
    );
    if (signal?.aborted) throw new MediaError('CANCELLED');
    rasterized.set(file, png);
    return { file: png, svg: true };
  } finally {
    image.src = '';
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 1;
  }
}
