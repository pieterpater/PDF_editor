/**
 * Locates the existing text of a PDF page (via pdf.js text content), grouped
 * into horizontal runs in display space, for the "Edit text" tool.
 */
import { Util, type PDFPageProxy } from 'pdfjs-dist';
import type { TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';
import type { FontFamily, PageModel, Rect } from '../model/types';
import type { SourceRegistry } from '../pdf/sources';

export interface TextRun extends Rect {
  text: string;
  /** Baseline y in display space. */
  baseline: number;
  fontSize: number;
  fontFamily: FontFamily;
  bold: boolean;
  italic: boolean;
}

const cache = new Map<string, Promise<TextRun[]>>();

export function textRunsFor(sources: SourceRegistry, page: PageModel): Promise<TextRun[]> {
  if (!page.source) return Promise.resolve([]);
  const key = `${page.source.docId}:${page.source.pageIndex}:${page.rotation}`;
  let runs = cache.get(key);
  if (!runs) {
    const { docId, pageIndex } = page.source;
    runs = Promise.all([sources.page(docId, pageIndex), sources.textContent(docId, pageIndex)]).then(([pdfPage, content]) =>
      buildRuns(pdfPage, page, content.items.filter((i: TextItem | TextMarkedContent): i is TextItem => 'str' in i), content.styles),
    );
    cache.set(key, runs);
    runs.catch(() => cache.delete(key));
  }
  return runs;
}

export function runAt(runs: TextRun[], x: number, y: number): TextRun | undefined {
  let best: TextRun | undefined;
  for (const r of runs) {
    if (x >= r.x - 1 && x <= r.x + r.w + 1 && y >= r.y - 1 && y <= r.y + r.h + 1) {
      // Prefer the smallest run when boxes overlap.
      if (!best || r.w * r.h < best.w * best.h) best = r;
    }
  }
  return best;
}

interface Piece {
  x: number;
  right: number;
  top: number;
  bottom: number;
  baseline: number;
  fontSize: number;
  text: string;
  fontName: string;
}

function buildRuns(
  pdfPage: PDFPageProxy,
  page: PageModel,
  items: TextItem[],
  styles: Record<string, { fontFamily: string; ascent: number; descent: number; vertical?: boolean }>,
): TextRun[] {
  const viewport = pdfPage.getViewport({ scale: 1, rotation: page.rotation });
  const pieces: Piece[] = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const style = styles[item.fontName];
    if (style?.vertical) continue;
    // Text space → display space.
    const m = Util.transform(viewport.transform, item.transform) as number[];
    const fontSize = Math.hypot(m[2], m[3]);
    if (fontSize < 1) continue;
    // Only handle text that reads left-to-right horizontally on screen.
    const angle = Math.atan2(m[1], m[0]);
    if (Math.abs(angle) > 0.02) continue;
    const scaleX = Math.hypot(m[0], m[1]) / Math.hypot(item.transform[0], item.transform[1]);
    const width = item.width * scaleX;
    const ascent = style?.ascent && style.ascent > 0.3 ? style.ascent : 0.8;
    const descent = style?.descent && style.descent < 0 ? -style.descent : 0.2;
    pieces.push({
      x: m[4],
      right: m[4] + width,
      baseline: m[5],
      top: m[5] - ascent * fontSize,
      bottom: m[5] + descent * fontSize,
      fontSize,
      text: item.str,
      fontName: item.fontName,
    });
  }

  // Merge pieces that sit on the same baseline and touch horizontally.
  pieces.sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const runs: TextRun[] = [];
  let cur: (Piece & { fonts: string[] }) | null = null;
  const flush = () => {
    if (!cur) return;
    const font = describeFont(pdfPage, cur.fonts[0], styles[cur.fonts[0]]?.fontFamily);
    runs.push({
      x: cur.x,
      y: cur.top,
      w: cur.right - cur.x,
      h: cur.bottom - cur.top,
      text: cur.text.replace(/\s+/g, ' ').trim(),
      baseline: cur.baseline,
      fontSize: cur.fontSize,
      ...font,
    });
    cur = null;
  };
  for (const p of pieces) {
    if (
      cur &&
      Math.abs(p.baseline - cur.baseline) < cur.fontSize * 0.2 &&
      Math.abs(p.fontSize - cur.fontSize) < cur.fontSize * 0.25 &&
      p.x - cur.right < cur.fontSize * 0.8 &&
      p.x - cur.right > -cur.fontSize * 0.5
    ) {
      const gap = p.x - cur.right;
      const needsSpace = gap > cur.fontSize * 0.15 && !cur.text.endsWith(' ') && !p.text.startsWith(' ');
      cur.text += (needsSpace ? ' ' : '') + p.text;
      cur.right = Math.max(cur.right, p.right);
      cur.top = Math.min(cur.top, p.top);
      cur.bottom = Math.max(cur.bottom, p.bottom);
      cur.fonts.push(p.fontName);
    } else {
      flush();
      cur = { ...p, fonts: [p.fontName] };
    }
  }
  flush();
  return runs.filter((r) => r.text.length > 0);
}

function describeFont(pdfPage: PDFPageProxy, fontName: string, fallbackFamily: string | undefined) {
  let name = '';
  let bold = false;
  let italic = false;
  try {
    // Font objects are available once the page has been rendered.
    if (pdfPage.commonObjs.has(fontName)) {
      const font = pdfPage.commonObjs.get(fontName) as { name?: string; bold?: boolean; black?: boolean; italic?: boolean };
      name = font.name ?? '';
      bold = !!(font.bold || font.black);
      italic = !!font.italic;
    }
  } catch {
    // Fall back to the generic family only.
  }
  const lower = `${name} ${fallbackFamily ?? ''}`.toLowerCase();
  bold ||= /bold|black|heavy|semibold|demi/.test(name.toLowerCase());
  italic ||= /italic|oblique/.test(name.toLowerCase());
  let fontFamily: FontFamily = 'helvetica';
  if (/mono|courier|consol|menlo|code/.test(lower)) fontFamily = 'courier';
  else if (/serif/.test(lower) && !/sans/.test(lower)) fontFamily = 'times';
  else if (/times|roman|georgia|garamond|cambria|minion|book|palatino/.test(lower)) fontFamily = 'times';
  return { fontFamily, bold, italic };
}
