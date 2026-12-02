// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { prepareSvg } from '@/lib/media/svg';
import { sniff } from '@/lib/media/detect';

const limits = { imagePixels: 1_000_000 };
const svg = (attributes: string, content = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${content}</svg>`;
const readText = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });

describe('SVG document preparation', () => {
  it('uses document dimensions and preserves the viewBox', async () => {
    const result = prepareSvg(svg('width="120" height="80" viewBox="0 0 60 40"'), limits);
    expect(result.header).toMatchObject({ width: 120, height: 80 });
    expect(await readText(result.blob)).toContain('viewBox="0 0 60 40"');
  });

  it.each([
    ['viewBox="0 0 240 120"', 240, 120],
    ['width="400" viewBox="0 0 240 120"', 400, 200],
    ['height="100" viewBox="0 0 240 120"', 200, 100],
    ['width="100%" height="100%" viewBox="0 0 80 40"', 80, 40],
    ['width="1in" height="72pt"', 96, 96],
    ['', 300, 150],
  ])('resolves %s to %s × %s pixels', (attributes, width, height) => {
    expect(prepareSvg(svg(attributes), limits).header).toMatchObject({ width, height });
  });

  it.each([
    '<svg><path></svg>',
    svg('width="0" height="10"'),
    svg('viewBox="0 0 -1 50"'),
    '<html xmlns="http://www.w3.org/1999/xhtml"/>',
    svg('width="10000" height="10000"'),
    svg('', '<script>alert(1)</script>'),
    svg('onload="alert(1)"'),
    svg('', '<foreignObject/>'),
    '<!DOCTYPE svg [<!ENTITY a "x">]><svg/>',
  ])('rejects malformed, oversized or active content', (source) => {
    expect(() => prepareSvg(source, limits)).toThrow();
  });

  it('normalizes a missing namespace and fixes root CSS dimensions', async () => {
    const result = prepareSvg('<svg width="10" height="20" style="width:99999px"/>', limits);
    const source = await readText(result.blob);
    expect(source).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(source).toContain('width:10px!important;height:20px!important;');
  });

  it('detects self-closing SVG and XML with long comments', () => {
    for (const source of ['<svg/>', `<?xml version="1.0"?><!--${'x'.repeat(700)}--><svg/>`]) {
      expect(sniff(new TextEncoder().encode(source))).toEqual({ kind: 'known', format: 'svg' });
    }
  });
});
