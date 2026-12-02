import { checkCancelled } from './shared';

export const PDF_TARGET_ATTEMPTS = 12;
export interface PdfTargetAttempt {
  blob: Blob;
  dpi: number;
  quality: number;
}

/** Bound the search, prefer higher resolution, and keep the smallest output if the target is unreachable. */
export async function searchPdfTarget(
  targetBytes: number,
  encode: (dpi: number, quality: number, attempt: number) => Promise<Blob>,
  signal?: AbortSignal,
) {
  let smallest: PdfTargetAttempt | undefined;
  let attempts = 0;
  const tryEncode = async (dpi: number, quality: number) => {
    checkCancelled(signal);
    const candidate = { blob: await encode(dpi, quality, ++attempts), dpi, quality };
    checkCancelled(signal);
    if (!smallest || candidate.blob.size < smallest.blob.size) smallest = candidate;
    return candidate;
  };
  for (const dpi of [150, 100, 65, 36]) {
    const high = await tryEncode(dpi, 0.85);
    if (high.blob.size <= targetBytes) return { best: high, met: true, attempts };
    let fit = await tryEncode(dpi, 0.22);
    if (fit.blob.size > targetBytes) continue;
    let lo = 0.22;
    let hi = 0.85;
    for (let i = 0; i < 4; i++) {
      const quality = (lo + hi) / 2;
      const candidate = await tryEncode(dpi, quality);
      if (candidate.blob.size <= targetBytes) {
        fit = candidate;
        lo = quality;
      } else hi = quality;
    }
    return { best: fit, met: true, attempts };
  }
  return { best: smallest!, met: false, attempts };
}
