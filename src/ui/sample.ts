/** Colour sampling from a rendered page bitmap (used to match cover-ups and text colour). */
import type { Rect } from '../model/types';

type RGB = [number, number, number];

const toHex = ([r, g, b]: RGB) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const dist = (a: RGB, b: RGB) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/**
 * Samples a page-space rectangle of the bitmap. Returns the dominant colour
 * around the rectangle's border (the background) and the colour inside that
 * differs most from it (the ink).
 */
export function sampleColors(bitmap: HTMLCanvasElement | null, pageWidth: number, rect: Rect): { background: string; foreground: string } | null {
  if (!bitmap || bitmap.width === 0 || pageWidth <= 0) return null;
  const scale = bitmap.width / pageWidth;
  const pad = Math.max(2, Math.round(scale * 1.5));
  const x0 = Math.max(0, Math.floor(rect.x * scale) - pad);
  const y0 = Math.max(0, Math.floor(rect.y * scale) - pad);
  const x1 = Math.min(bitmap.width, Math.ceil((rect.x + rect.w) * scale) + pad);
  const y1 = Math.min(bitmap.height, Math.ceil((rect.y + rect.h) * scale) + pad);
  const w = x1 - x0;
  const hgt = y1 - y0;
  if (w <= 2 || hgt <= 2) return null;
  let data: Uint8ClampedArray;
  try {
    data = bitmap.getContext('2d')!.getImageData(x0, y0, w, hgt).data;
  } catch {
    return null;
  }
  const at = (x: number, y: number): RGB => {
    const i = (y * w + x) * 4;
    // Composite over white so transparent areas count as white paper.
    const a = data[i + 3] / 255;
    return [data[i] * a + 255 * (1 - a), data[i + 1] * a + 255 * (1 - a), data[i + 2] * a + 255 * (1 - a)];
  };

  // Background: most frequent (quantised) colour along the border.
  const counts = new Map<string, { n: number; sum: RGB }>();
  const addBorder = (x: number, y: number) => {
    const c = at(x, y);
    const key = c.map((v) => v >> 4).join(',');
    const entry = counts.get(key) ?? { n: 0, sum: [0, 0, 0] };
    entry.n++;
    entry.sum = [entry.sum[0] + c[0], entry.sum[1] + c[1], entry.sum[2] + c[2]];
    counts.set(key, entry);
  };
  for (let x = 0; x < w; x++) {
    addBorder(x, 0);
    addBorder(x, hgt - 1);
  }
  for (let y = 1; y < hgt - 1; y++) {
    addBorder(0, y);
    addBorder(w - 1, y);
  }
  let best = { n: 0, sum: [255, 255, 255] as RGB };
  for (const entry of counts.values()) if (entry.n > best.n) best = entry;
  const background: RGB = best.n ? [best.sum[0] / best.n, best.sum[1] / best.n, best.sum[2] / best.n] : [255, 255, 255];

  // Foreground: the inner pixel farthest from the background.
  let fg: RGB = [0, 0, 0];
  let fgDist = -1;
  const step = Math.max(1, Math.floor(Math.min(w, hgt) / 40));
  for (let y = pad; y < hgt - pad; y += step) {
    for (let x = pad; x < w - pad; x += step) {
      const c = at(x, y);
      const d = dist(c, background);
      if (d > fgDist) {
        fgDist = d;
        fg = c;
      }
    }
  }
  return { background: toHex(background), foreground: fgDist > 60 ? toHex(fg) : '#000000' };
}
