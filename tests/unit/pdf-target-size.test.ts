import { describe, expect, it, vi } from 'vitest';
import { searchPdfTarget, PDF_TARGET_ATTEMPTS } from '@/lib/documents/target-size';
import { pdfTargetBytes } from '@/lib/documents/shared';

const blob = (bytes: number) => new Blob([new Uint8Array(bytes)]);

describe('PDF target size', () => {
  it('converts decimal KB and MB to a maximum whole-byte limit', () => {
    expect(pdfTargetBytes({ value: 250, unit: 'KB' })).toBe(250000);
    expect(pdfTargetBytes({ value: 1.5, unit: 'MB' })).toBe(1500000);
    expect(pdfTargetBytes({ value: 0.0019, unit: 'KB' })).toBe(1);
    expect(pdfTargetBytes()).toBeUndefined();
    for (const value of [0, -1, NaN, Infinity, 100001])
      expect(() => pdfTargetBytes({ value, unit: 'KB' })).toThrow();
  });
  it('keeps the highest tested quality that fits at the preferred resolution', async () => {
    const result = await searchPdfTarget(600, async (_dpi, quality) =>
      blob(Math.ceil(quality * 1000)),
    );
    expect(result.met).toBe(true);
    expect(result.best.blob.size).toBeLessThanOrEqual(600);
    expect(result.best.dpi).toBe(150);
    expect(result.best.quality).toBeGreaterThan(0.55);
    expect(result.attempts).toBeLessThanOrEqual(PDF_TARGET_ATTEMPTS);
  });
  it('reduces resolution when quality alone is insufficient', async () => {
    const result = await searchPdfTarget(300, async (dpi, quality) =>
      blob(Math.ceil((dpi * dpi * quality) / 10)),
    );
    expect(result.met).toBe(true);
    expect(result.best.dpi).toBeLessThan(150);
    expect(result.best.blob.size).toBeLessThanOrEqual(300);
  });
  it('reports an unreachable limit and retains the smallest candidate', async () => {
    const encode = vi.fn(async (dpi: number, quality: number) =>
      blob(1000 + Math.ceil(dpi * quality)),
    );
    const result = await searchPdfTarget(1, encode);
    expect(result.met).toBe(false);
    expect(result.best.dpi).toBe(36);
    expect(result.best.quality).toBe(0.22);
    expect(encode.mock.calls.length).toBeLessThanOrEqual(PDF_TARGET_ATTEMPTS);
  });
  it('stops between attempts on cancellation', async () => {
    const controller = new AbortController();
    const encode = vi.fn(async () => {
      controller.abort();
      return blob(5000);
    });
    await expect(searchPdfTarget(1, encode, controller.signal)).rejects.toThrow();
    expect(encode).toHaveBeenCalledTimes(1);
  });
});
