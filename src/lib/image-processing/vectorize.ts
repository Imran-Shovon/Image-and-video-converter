import { fitWithin } from './geometry';

/** Trace bounded pixel data into actual SVG paths, retaining the requested document dimensions. */
export async function vectorize(data: ImageData, colors: number): Promise<Uint8Array> {
  const { default: ImageTracer } = await import('imagetracerjs');
  const size = fitWithin(data, 1024, 1024);
  let pixels = data;
  if (size.width !== data.width || size.height !== data.height) {
    const { lanczosResize } = await import('./encoders');
    pixels = await lanczosResize(data, size.width, size.height);
  }
  const svg = ImageTracer.imagedataToSVG(pixels, {
    numberofcolors: Math.max(2, Math.min(64, Math.round(colors))),
    colorsampling: 2,
    colorquantcycles: 3,
    pathomit: 0,
    strokewidth: 0,
    roundcoords: 2,
    viewbox: false,
    desc: false,
  });
  const sized = svg.replace(
    /<svg\b[^>]*>/,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${data.width}" height="${data.height}" viewBox="0 0 ${pixels.width} ${pixels.height}">`,
  );
  return new TextEncoder().encode(sized);
}
