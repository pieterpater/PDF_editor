/** Selection handles: computing their positions and applying resize drags. */
import { annotationBounds, unionRects } from '../model/geometry';
import type { Annotation, Rect } from '../model/types';

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'p1' | 'p2';

export interface Handle {
  id: HandleId;
  x: number;
  y: number;
}

/** Handle size in screen pixels. */
export const HANDLE_SIZE = 9;

export const HANDLE_CURSORS: Record<HandleId, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  p1: 'move',
  p2: 'move',
};

export function selectionBounds(annotations: Annotation[]): Rect | null {
  return unionRects(annotations.map(annotationBounds));
}

/** Whether resizing the selection should keep its aspect ratio by default. */
export function locksAspect(annotations: Annotation[]): boolean {
  return annotations.length === 1 && (annotations[0].type === 'text' || annotations[0].type === 'image');
}

export function handlesFor(annotations: Annotation[]): Handle[] {
  if (annotations.length === 0) return [];
  if (annotations.length === 1) {
    const a = annotations[0];
    if (a.type === 'line' || a.type === 'arrow') {
      return [
        { id: 'p1', x: a.x1, y: a.y1 },
        { id: 'p2', x: a.x2, y: a.y2 },
      ];
    }
  }
  const b = selectionBounds(annotations)!;
  const x1 = b.x;
  const y1 = b.y;
  const x2 = b.x + b.w;
  const y2 = b.y + b.h;
  const xm = (x1 + x2) / 2;
  const ym = (y1 + y2) / 2;
  const corners: Handle[] = [
    { id: 'nw', x: x1, y: y1 },
    { id: 'ne', x: x2, y: y1 },
    { id: 'se', x: x2, y: y2 },
    { id: 'sw', x: x1, y: y2 },
  ];
  if (annotations.length === 1 && annotations[0].type === 'text') return corners;
  return [
    ...corners,
    { id: 'n', x: xm, y: y1 },
    { id: 'e', x: x2, y: ym },
    { id: 's', x: xm, y: y2 },
    { id: 'w', x: x1, y: ym },
  ];
}

/**
 * New bounds when dragging `handle` of `start` to (px, py). With `keepAspect`
 * the box scales uniformly around the opposite corner/edge.
 */
export function resizeBounds(start: Rect, handle: HandleId, px: number, py: number, keepAspect: boolean, minSize = 2): Rect {
  let x1 = start.x;
  let y1 = start.y;
  let x2 = start.x + start.w;
  let y2 = start.y + start.h;
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');
  if (west) x1 = Math.min(px, x2 - minSize);
  if (east) x2 = Math.max(px, x1 + minSize);
  if (north) y1 = Math.min(py, y2 - minSize);
  if (south) y2 = Math.max(py, y1 + minSize);

  if (keepAspect && start.w > 0 && start.h > 0) {
    const horizontal = west || east;
    const vertical = north || south;
    let scale: number;
    if (horizontal && vertical) scale = Math.max((x2 - x1) / start.w, (y2 - y1) / start.h);
    else if (horizontal) scale = (x2 - x1) / start.w;
    else scale = (y2 - y1) / start.h;
    const w = start.w * scale;
    const h = start.h * scale;
    if (horizontal && vertical) {
      if (west) x1 = x2 - w;
      else x2 = x1 + w;
      if (north) y1 = y2 - h;
      else y2 = y1 + h;
    } else if (horizontal) {
      // Grow vertically around the centre.
      const cy = start.y + start.h / 2;
      y1 = cy - h / 2;
      y2 = cy + h / 2;
      if (west) x1 = x2 - w;
      else x2 = x1 + w;
    } else {
      const cx = start.x + start.w / 2;
      x1 = cx - w / 2;
      x2 = cx + w / 2;
      if (north) y1 = y2 - h;
      else y2 = y1 + h;
    }
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
