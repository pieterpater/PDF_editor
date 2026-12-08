import { CSS_FONT_FAMILY, LINE_HEIGHT, cssFont, type LineMeasurer, type TextStyle } from '../model/text';

let ctx: CanvasRenderingContext2D | null = null;
const REF_SIZE = 100;

/** Measures line widths with the same CSS fonts used to render text on screen. */
export const measureLine: LineMeasurer = (line, style) => {
  if (!line) return 0;
  ctx ??= document.createElement('canvas').getContext('2d')!;
  ctx.font = cssFont(style, REF_SIZE);
  return (ctx.measureText(line.replace(/\t/g, '    ')).width / REF_SIZE) * style.fontSize;
};

const baselineCache = new Map<string, number>();

/**
 * Where the browser puts the first baseline in a block with LINE_HEIGHT line
 * height, as a fraction of the font size. Used to align the inline text
 * editor with the rendered text.
 */
export function cssBaselineRatio(style: Pick<TextStyle, 'fontFamily' | 'bold' | 'italic'>): number {
  const key = `${style.fontFamily}|${style.bold}|${style.italic}`;
  let ratio = baselineCache.get(key);
  if (ratio === undefined) {
    const probe = document.createElement('div');
    probe.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;padding:0;margin:0;white-space:pre;line-height:${LINE_HEIGHT};font:${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${REF_SIZE}px/${LINE_HEIGHT} ${CSS_FONT_FAMILY[style.fontFamily]}`;
    const marker = document.createElement('span');
    marker.style.cssText = 'display:inline-block;width:1px;height:0;vertical-align:baseline';
    probe.append('Hg', marker);
    document.body.append(probe);
    ratio = marker.offsetTop / REF_SIZE;
    probe.remove();
    if (!Number.isFinite(ratio) || ratio <= 0) ratio = 0.9;
    baselineCache.set(key, ratio);
  }
  return ratio;
}
