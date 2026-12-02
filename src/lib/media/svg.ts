import { MediaError } from './errors';
import type { ImageHeaderInfo } from './image-header';
import type { Limits } from './limits';

const SVG_NS = 'http://www.w3.org/2000/svg';
const UNITS: Record<string, number> = {
  '': 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
  q: 96 / 101.6,
};

function length(value: string | null): number | undefined {
  if (value === null || value.trim().endsWith('%')) return undefined;
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(value);
  if (!match || UNITS[match[2]!.toLowerCase()] === undefined) {
    throw new MediaError(
      'CORRUPTED_FILE',
      'SVG dimensions must use pixels, physical units, or a viewBox.',
    );
  }
  const result = Number(match[1]) * UNITS[match[2]!.toLowerCase()]!;
  if (!Number.isFinite(result) || result <= 0)
    throw new MediaError('CORRUPTED_FILE', 'SVG dimensions must be greater than zero.');
  return result;
}

/** Parse in an inert XML document; uploaded markup is never attached to the page. */
export function prepareSvg(
  source: string,
  limits: Pick<Limits, 'imagePixels'>,
): { blob: Blob; header: ImageHeaderInfo } {
  // Standard SVG DOCTYPEs need no entity expansion. Reject entity declarations before parsing.
  if (/<!ENTITY\b/i.test(source))
    throw new MediaError(
      'UNSUPPORTED_FORMAT',
      'SVG entity declarations are not supported. Export a self-contained SVG.',
    );
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = doc.documentElement;
  if (
    doc.getElementsByTagName('parsererror').length ||
    root.localName !== 'svg' ||
    (root.namespaceURI && root.namespaceURI !== SVG_NS)
  ) {
    throw new MediaError(
      'CORRUPTED_FILE',
      'This SVG is not valid XML. Export the SVG again and retry.',
    );
  }
  for (const element of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    if (
      ['script', 'foreignObject'].includes(element.localName) ||
      Array.from(element.attributes).some((attr) => /^on/i.test(attr.localName))
    ) {
      throw new MediaError(
        'UNSUPPORTED_FORMAT',
        'SVG files with scripts, event handlers, or embedded HTML are not supported. Export a static SVG.',
      );
    }
  }
  const viewBox = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    viewBox &&
    (viewBox.length !== 4 ||
      viewBox.some((v) => !Number.isFinite(v)) ||
      viewBox[2]! <= 0 ||
      viewBox[3]! <= 0)
  ) {
    throw new MediaError('CORRUPTED_FILE', 'This SVG has an invalid viewBox.');
  }
  let width = length(root.getAttribute('width'));
  let height = length(root.getAttribute('height'));
  if (viewBox) {
    if (width === undefined && height !== undefined) width = (height * viewBox[2]!) / viewBox[3]!;
    if (height === undefined && width !== undefined) height = (width * viewBox[3]!) / viewBox[2]!;
    width ??= viewBox[2];
    height ??= viewBox[3];
  }
  width = Math.ceil(width ?? 300);
  height = Math.ceil(height ?? 150);
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width * height > limits.imagePixels ||
    width > 32767 ||
    height > 32767
  ) {
    throw new MediaError(
      'TOO_MANY_PIXELS',
      `SVG dimensions ${width}×${height} exceed this device's image limits. Use a smaller SVG size.`,
    );
  }
  root.setAttribute('xmlns', SVG_NS);
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  root.setAttribute(
    'style',
    `${root.getAttribute('style') ?? ''};width:${width}px!important;height:${height}px!important;`,
  );
  return {
    blob: new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }),
    header: {
      width,
      height,
      animated:
        root.getElementsByTagName('animate').length > 0 ||
        root.getElementsByTagName('animateTransform').length > 0,
      orientation: 1,
    },
  };
}
