/** Renders annotations as SVG, in display-space coordinates (1 unit = 1 point). */
import { arrowPath, contentToDisplayMatrix, inkPath, linePath } from '../model/geometry';
import { BASELINE_RATIO, CSS_FONT_FAMILY, LINE_HEIGHT, textContentBox, textLines } from '../model/text';
import type { Annotation } from '../model/types';
import { s } from '../util/dom';

export interface SvgRenderContext {
  assetUrl(assetId: string): string | undefined;
}

export function renderAnnotation(a: Annotation, ctx: SvgRenderContext): SVGElement {
  const el = build(a, ctx);
  el.setAttribute('data-id', a.id);
  if (a.opacity < 1) el.setAttribute('opacity', String(a.opacity));
  return el;
}

function build(a: Annotation, ctx: SvgRenderContext): SVGElement {
  switch (a.type) {
    case 'text': {
      const { width, height } = textContentBox(a);
      const m = contentToDisplayMatrix(a, a.rotation, width, height);
      const lineHeight = a.fontSize * LINE_HEIGHT;
      const baseline = a.fontSize * BASELINE_RATIO[a.fontFamily];
      const text = s('text', {
        'font-family': CSS_FONT_FAMILY[a.fontFamily],
        'font-size': a.fontSize,
        'font-weight': a.bold ? 'bold' : 'normal',
        'font-style': a.italic ? 'italic' : 'normal',
        fill: a.color,
        'xml:space': 'preserve',
        style: 'white-space:pre',
      });
      textLines(a.text).forEach((line, i) => {
        text.append(s('tspan', { x: 0, y: i * lineHeight + baseline }, line.replace(/\t/g, '    ')));
      });
      return s('g', { transform: `matrix(${m.join(' ')})` }, text);
    }
    case 'rect':
      return s('rect', {
        x: a.x,
        y: a.y,
        width: a.w,
        height: a.h,
        fill: a.fill ?? 'none',
        stroke: a.stroke ?? 'none',
        'stroke-width': a.stroke ? a.strokeWidth : 0,
      });
    case 'ellipse':
      return s('ellipse', {
        cx: a.x + a.w / 2,
        cy: a.y + a.h / 2,
        rx: a.w / 2,
        ry: a.h / 2,
        fill: a.fill ?? 'none',
        stroke: a.stroke ?? 'none',
        'stroke-width': a.stroke ? a.strokeWidth : 0,
      });
    case 'line':
    case 'arrow':
    case 'ink':
      return s('path', {
        d:
          a.type === 'ink'
            ? inkPath(a.points)
            : a.type === 'arrow'
              ? arrowPath(a.x1, a.y1, a.x2, a.y2, a.strokeWidth)
              : linePath(a.x1, a.y1, a.x2, a.y2),
        fill: 'none',
        stroke: a.stroke,
        'stroke-width': a.strokeWidth,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      });
    case 'highlight':
      return s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color, class: 'ann-highlight' });
    case 'whiteout':
      return s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color });
    case 'redact':
      return s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: '#000', class: 'ann-redact' });
    case 'image': {
      const sideways = a.rotation % 180 !== 0;
      const width = sideways ? a.h : a.w;
      const height = sideways ? a.w : a.h;
      const m = contentToDisplayMatrix(a, a.rotation, width, height);
      return s(
        'g',
        { transform: `matrix(${m.join(' ')})` },
        s('image', { href: ctx.assetUrl(a.assetId) ?? '', x: 0, y: 0, width, height, preserveAspectRatio: 'none' }),
      );
    }
  }
}
