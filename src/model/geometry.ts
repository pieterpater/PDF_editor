import type { Annotation, PageModel, Rect, Rotation } from './types';

export type Matrix = [number, number, number, number, number, number];

export interface Point {
  x: number;
  y: number;
}

export function normalizeRotation(deg: number): Rotation {
  const r = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return r as Rotation;
}

/** Width/height of the page as displayed (after rotation), in points. */
export function displaySize(page: Pick<PageModel, 'box' | 'rotation'>): { width: number; height: number } {
  const { width, height } = page.box;
  return page.rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

/**
 * Matrix mapping display space with the y axis pointing *up* (origin at the
 * displayed page's bottom-left corner) to unrotated PDF user space. Used as
 * the page CTM when drawing annotations on export, so drawing code can work in
 * display coordinates regardless of the page's /Rotate.
 */
export function displayToUserMatrix(page: Pick<PageModel, 'box' | 'rotation'>): Matrix {
  const { x0, y0, width: w, height: h } = page.box;
  switch (page.rotation) {
    case 0:
      return [1, 0, 0, 1, x0, y0];
    case 90:
      return [0, 1, -1, 0, x0 + w, y0];
    case 180:
      return [-1, 0, 0, -1, x0 + w, y0 + h];
    case 270:
      return [0, -1, 1, 0, x0, y0 + h];
  }
}

export function applyMatrix(m: Matrix, x: number, y: number): Point {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

// ---------------------------------------------------------------------------
// Rectangles

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export function rectContains(r: Rect, x: number, y: number, pad = 0): boolean {
  return x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
}

export function unionRects(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w);
    y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// ---------------------------------------------------------------------------
// Annotation geometry

export function annotationBounds(a: Annotation): Rect {
  switch (a.type) {
    case 'line':
    case 'arrow':
      return normalizeRect(a.x1, a.y1, a.x2, a.y2);
    case 'ink': {
      let x1 = Infinity;
      let y1 = Infinity;
      let x2 = -Infinity;
      let y2 = -Infinity;
      for (let i = 0; i < a.points.length; i += 2) {
        x1 = Math.min(x1, a.points[i]);
        x2 = Math.max(x2, a.points[i]);
        y1 = Math.min(y1, a.points[i + 1]);
        y2 = Math.max(y2, a.points[i + 1]);
      }
      if (!Number.isFinite(x1)) return { x: 0, y: 0, w: 0, h: 0 };
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    default:
      return { x: a.x, y: a.y, w: a.w, h: a.h };
  }
}

/** Bounds including the visual extent of strokes. */
export function annotationVisualBounds(a: Annotation): Rect {
  const b = annotationBounds(a);
  let pad = 0;
  if (a.type === 'line' || a.type === 'ink') pad = a.strokeWidth / 2;
  else if (a.type === 'arrow') pad = arrowHeadLength(a.strokeWidth);
  else if ((a.type === 'rect' || a.type === 'ellipse') && a.stroke) pad = a.strokeWidth / 2;
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

export function translateAnnotation<T extends Annotation>(a: T, dx: number, dy: number): T {
  switch (a.type) {
    case 'line':
    case 'arrow':
      return { ...a, x1: a.x1 + dx, y1: a.y1 + dy, x2: a.x2 + dx, y2: a.y2 + dy };
    case 'ink':
      return { ...a, points: a.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
    default:
      return { ...a, x: (a as Rect).x + dx, y: (a as Rect).y + dy };
  }
}

/**
 * Maps an annotation from bounds `from` to bounds `to` (scaling geometry).
 * Text annotations scale their font size by the horizontal factor; the caller
 * is responsible for re-measuring the text box afterwards.
 */
export function resizeAnnotation<T extends Annotation>(a: T, from: Rect, to: Rect): T {
  const sx = from.w > 1e-6 ? to.w / from.w : 1;
  const sy = from.h > 1e-6 ? to.h / from.h : 1;
  const mx = (x: number) => to.x + (x - from.x) * sx;
  const my = (y: number) => to.y + (y - from.y) * sy;
  switch (a.type) {
    case 'line':
    case 'arrow':
      return { ...a, x1: mx(a.x1), y1: my(a.y1), x2: mx(a.x2), y2: my(a.y2) };
    case 'ink':
      return { ...a, points: a.points.map((v, i) => (i % 2 === 0 ? mx(v) : my(v))) };
    case 'text': {
      const scale = a.rotation % 180 === 0 ? sx : sy;
      return { ...a, x: mx(a.x), y: my(a.y), w: a.w * sx, h: a.h * sy, fontSize: Math.max(1, a.fontSize * scale) };
    }
    default: {
      const r = a as Rect;
      return { ...a, x: mx(r.x), y: my(r.y), w: r.w * sx, h: r.h * sy };
    }
  }
}

/**
 * Rotates a point of a page whose display size is `width` x `height` by
 * `delta` degrees clockwise (a multiple of 90).
 */
export function rotatePoint(x: number, y: number, delta: Rotation, width: number, height: number): Point {
  switch (delta) {
    case 0:
      return { x, y };
    case 90:
      return { x: height - y, y: x };
    case 180:
      return { x: width - x, y: height - y };
    case 270:
      return { x: y, y: width - x };
  }
}

function rotateRect(r: Rect, delta: Rotation, width: number, height: number): Rect {
  const p1 = rotatePoint(r.x, r.y, delta, width, height);
  const p2 = rotatePoint(r.x + r.w, r.y + r.h, delta, width, height);
  return normalizeRect(p1.x, p1.y, p2.x, p2.y);
}

/** Rotates an annotation together with its page (page display size before rotation). */
export function rotateAnnotation<T extends Annotation>(a: T, delta: Rotation, width: number, height: number): T {
  switch (a.type) {
    case 'line':
    case 'arrow': {
      const p1 = rotatePoint(a.x1, a.y1, delta, width, height);
      const p2 = rotatePoint(a.x2, a.y2, delta, width, height);
      return { ...a, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
    }
    case 'ink': {
      const pts: number[] = [];
      for (let i = 0; i < a.points.length; i += 2) {
        const p = rotatePoint(a.points[i], a.points[i + 1], delta, width, height);
        pts.push(p.x, p.y);
      }
      return { ...a, points: pts };
    }
    case 'text':
    case 'image':
      return { ...a, ...rotateRect(a, delta, width, height), rotation: normalizeRotation(a.rotation + delta) };
    default:
      return { ...a, ...rotateRect(a as Rect, delta, width, height) };
  }
}

export function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Whether the point hits the annotation; `tolerance` is in points. */
export function hitTest(a: Annotation, x: number, y: number, tolerance: number): boolean {
  switch (a.type) {
    case 'line':
    case 'arrow':
      return distanceToSegment(x, y, a.x1, a.y1, a.x2, a.y2) <= a.strokeWidth / 2 + tolerance;
    case 'ink': {
      const reach = a.strokeWidth / 2 + tolerance;
      if (!rectContains(annotationBounds(a), x, y, reach)) return false;
      const p = a.points;
      if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= reach;
      for (let i = 0; i + 3 < p.length; i += 2) {
        if (distanceToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= reach) return true;
      }
      return false;
    }
    case 'ellipse': {
      const rx = a.w / 2 + tolerance;
      const ry = a.h / 2 + tolerance;
      if (rx <= 0 || ry <= 0) return false;
      const nx = (x - (a.x + a.w / 2)) / rx;
      const ny = (y - (a.y + a.h / 2)) / ry;
      return nx * nx + ny * ny <= 1;
    }
    default:
      return rectContains(a as Rect, x, y, tolerance);
  }
}

export function annotationIntersectsRect(a: Annotation, r: Rect): boolean {
  return rectsIntersect(annotationBounds(a), r);
}

// ---------------------------------------------------------------------------
// Paths shared by the on-screen renderer and the PDF exporter

const fmt = (n: number) => (Math.round(n * 100) / 100).toString();

/** Smooth SVG path through ink points (quadratic curves through midpoints). */
export function inkPath(points: number[]): string {
  const n = points.length / 2;
  if (n === 0) return '';
  if (n === 1) {
    // A dot: zero-length segment drawn with a round cap.
    return `M${fmt(points[0])} ${fmt(points[1])}L${fmt(points[0] + 0.01)} ${fmt(points[1])}`;
  }
  if (n === 2) return `M${fmt(points[0])} ${fmt(points[1])}L${fmt(points[2])} ${fmt(points[3])}`;
  let d = `M${fmt(points[0])} ${fmt(points[1])}`;
  for (let i = 1; i < n - 1; i++) {
    const cx = points[i * 2];
    const cy = points[i * 2 + 1];
    const mx = (cx + points[i * 2 + 2]) / 2;
    const my = (cy + points[i * 2 + 3]) / 2;
    d += `Q${fmt(cx)} ${fmt(cy)} ${fmt(mx)} ${fmt(my)}`;
  }
  d += `L${fmt(points[(n - 1) * 2])} ${fmt(points[(n - 1) * 2 + 1])}`;
  return d;
}

export function arrowHeadLength(strokeWidth: number): number {
  return 6 + strokeWidth * 3;
}

export function linePath(x1: number, y1: number, x2: number, y2: number): string {
  return `M${fmt(x1)} ${fmt(y1)}L${fmt(x2)} ${fmt(y2)}`;
}

/** Shaft plus an open arrow head at (x2, y2). */
export function arrowPath(x1: number, y1: number, x2: number, y2: number, strokeWidth: number): string {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const len = Math.min(arrowHeadLength(strokeWidth), Math.hypot(x2 - x1, y2 - y1) * 0.6 + strokeWidth);
  const spread = (28 * Math.PI) / 180;
  const ax = x2 - len * Math.cos(angle - spread);
  const ay = y2 - len * Math.sin(angle - spread);
  const bx = x2 - len * Math.cos(angle + spread);
  const by = y2 - len * Math.sin(angle + spread);
  return `${linePath(x1, y1, x2, y2)}M${fmt(ax)} ${fmt(ay)}L${fmt(x2)} ${fmt(y2)}L${fmt(bx)} ${fmt(by)}`;
}

/** Drops points closer than `minDist` to the previous kept point (keeps the last point). */
export function simplifyPoints(points: number[], minDist: number): number[] {
  if (points.length <= 4) return points.slice();
  const out = [points[0], points[1]];
  for (let i = 2; i < points.length - 2; i += 2) {
    const lx = out[out.length - 2];
    const ly = out[out.length - 1];
    if (Math.hypot(points[i] - lx, points[i + 1] - ly) >= minDist) out.push(points[i], points[i + 1]);
  }
  out.push(points[points.length - 2], points[points.length - 1]);
  return out;
}

/** Snaps the vector (dx, dy) to the nearest 45° direction, keeping its length. */
export function snapAngle(dx: number, dy: number): Point {
  const len = Math.hypot(dx, dy);
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: Math.cos(angle) * len, y: Math.sin(angle) * len };
}

// ---------------------------------------------------------------------------
// Rotated content (text and images)

/**
 * Matrix mapping a rotated element's own content space (origin at the content's
 * top-left, y down, size `contentW` x `contentH`) to display space, for an
 * element whose display bounding box is `r` and whose content is rotated
 * clockwise by `rotation` around the box centre.
 */
export function contentToDisplayMatrix(r: Rect, rotation: Rotation, contentW: number, contentH: number): Matrix {
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  // translate(cx, cy) · rotate(rotation) · translate(-contentW / 2, -contentH / 2)
  const tx = -contentW / 2;
  const ty = -contentH / 2;
  return [cos, sin, -sin, cos, cx + cos * tx - sin * ty, cy + sin * tx + cos * ty];
}
