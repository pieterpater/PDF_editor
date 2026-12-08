import { describe, expect, it } from 'vitest';
import {
  annotationBounds,
  applyMatrix,
  contentToDisplayMatrix,
  displaySize,
  displayToUserMatrix,
  hitTest,
  inkPath,
  normalizeRotation,
  resizeAnnotation,
  rotateAnnotation,
  rotatePoint,
  simplifyPoints,
  snapAngle,
} from '../src/model/geometry';
import type { Annotation, PageModel, Rotation } from '../src/model/types';
import { resizeBounds } from '../src/ui/handles';

const page = (rotation: Rotation): Pick<PageModel, 'box' | 'rotation'> => ({
  box: { x0: 10, y0: 20, width: 300, height: 200 },
  rotation,
});

describe('displayToUserMatrix', () => {
  // Expected position of the displayed page's top-left corner in user space,
  // for a page box spanning x 10..310, y 20..220 and clockwise rotation.
  const topLeft: Record<Rotation, [number, number]> = {
    0: [10, 220], // unrotated top-left
    90: [10, 20], // bottom-left rotates to the top-left
    180: [310, 20],
    270: [310, 220],
  };

  for (const rotation of [0, 90, 180, 270] as Rotation[]) {
    it(`maps the displayed top-left corner for rotation ${rotation}`, () => {
      const p = page(rotation);
      const { height } = displaySize(p);
      // Display space with y up: the top-left corner is (0, height).
      const pt = applyMatrix(displayToUserMatrix(p), 0, height);
      expect(pt.x).toBeCloseTo(topLeft[rotation][0]);
      expect(pt.y).toBeCloseTo(topLeft[rotation][1]);
    });

    it(`maps the display area onto the page box for rotation ${rotation}`, () => {
      const p = page(rotation);
      const { width, height } = displaySize(p);
      const m = displayToUserMatrix(p);
      const corners = [
        [0, 0],
        [width, 0],
        [0, height],
        [width, height],
      ].map(([x, y]) => applyMatrix(m, x, y));
      expect(Math.min(...corners.map((c) => c.x))).toBeCloseTo(10);
      expect(Math.max(...corners.map((c) => c.x))).toBeCloseTo(310);
      expect(Math.min(...corners.map((c) => c.y))).toBeCloseTo(20);
      expect(Math.max(...corners.map((c) => c.y))).toBeCloseTo(220);
    });
  }
});

describe('rotation of annotations', () => {
  it('rotatePoint by 90 then 270 is the identity', () => {
    const p = rotatePoint(40, 70, 90, 300, 200);
    // After rotating by 90 the display is 200 x 300.
    const back = rotatePoint(p.x, p.y, 270, 200, 300);
    expect(back.x).toBeCloseTo(40);
    expect(back.y).toBeCloseTo(70);
  });

  it('rotating a page four times restores every annotation', () => {
    const anns: Annotation[] = [
      { id: 'r', type: 'rect', x: 10, y: 20, w: 30, h: 40, stroke: '#000', fill: null, strokeWidth: 1, opacity: 1 },
      { id: 'l', type: 'arrow', x1: 5, y1: 6, x2: 50, y2: 60, stroke: '#000', strokeWidth: 2, opacity: 1 },
      { id: 'i', type: 'ink', points: [1, 2, 3, 4, 5, 6], stroke: '#000', strokeWidth: 2, opacity: 1 },
      {
        id: 't',
        type: 'text',
        x: 10,
        y: 10,
        w: 50,
        h: 12,
        text: 'hi',
        fontFamily: 'helvetica',
        fontSize: 10,
        bold: false,
        italic: false,
        color: '#000',
        rotation: 0,
        opacity: 1,
      },
    ];
    let w = 300;
    let h = 200;
    let current = anns;
    for (let i = 0; i < 4; i++) {
      current = current.map((a) => rotateAnnotation(a, 90, w, h));
      [w, h] = [h, w];
    }
    for (let i = 0; i < anns.length; i++) {
      const a = annotationBounds(anns[i]);
      const b = annotationBounds(current[i]);
      expect(b.x).toBeCloseTo(a.x);
      expect(b.y).toBeCloseTo(a.y);
      expect(b.w).toBeCloseTo(a.w);
      expect(b.h).toBeCloseTo(a.h);
    }
    expect((current[3] as Extract<Annotation, { type: 'text' }>).rotation).toBe(0);
  });

  it('turns text sideways when its page is rotated', () => {
    const text: Annotation = {
      id: 't',
      type: 'text',
      x: 10,
      y: 20,
      w: 60,
      h: 12,
      text: 'hello',
      fontFamily: 'times',
      fontSize: 10,
      bold: false,
      italic: false,
      color: '#000',
      rotation: 0,
      opacity: 1,
    };
    const r = rotateAnnotation(text, 90, 300, 200);
    expect(r.type === 'text' && r.rotation).toBe(90);
    expect(r.type === 'text' && [r.w, r.h]).toEqual([12, 60]);
  });

  it('normalizes rotations', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(360)).toBe(0);
  });
});

describe('contentToDisplayMatrix', () => {
  it('keeps content in place without rotation', () => {
    const m = contentToDisplayMatrix({ x: 10, y: 20, w: 100, h: 50 }, 0, 100, 50);
    expect(applyMatrix(m, 0, 0)).toEqual({ x: 10, y: 20 });
    expect(applyMatrix(m, 100, 50)).toEqual({ x: 110, y: 70 });
  });

  it('rotates content clockwise inside its box', () => {
    // A 100 x 50 content block rotated 90° occupies a 50 x 100 display box.
    const m = contentToDisplayMatrix({ x: 0, y: 0, w: 50, h: 100 }, 90, 100, 50);
    const origin = applyMatrix(m, 0, 0);
    // The content's top-left ends up at the box's top-right.
    expect(origin.x).toBeCloseTo(50);
    expect(origin.y).toBeCloseTo(0);
    const end = applyMatrix(m, 100, 0);
    expect(end.x).toBeCloseTo(50);
    expect(end.y).toBeCloseTo(100);
  });
});

describe('hit testing', () => {
  it('hits lines near the stroke only', () => {
    const line: Annotation = { id: 'l', type: 'line', x1: 0, y1: 0, x2: 100, y2: 0, stroke: '#000', strokeWidth: 2, opacity: 1 };
    expect(hitTest(line, 50, 2, 2)).toBe(true);
    expect(hitTest(line, 50, 10, 2)).toBe(false);
  });

  it('hits ellipses inside their outline', () => {
    const e: Annotation = { id: 'e', type: 'ellipse', x: 0, y: 0, w: 100, h: 50, stroke: '#000', fill: null, strokeWidth: 1, opacity: 1 };
    expect(hitTest(e, 50, 25, 0)).toBe(true);
    expect(hitTest(e, 2, 2, 0)).toBe(false);
  });
});

describe('resizing', () => {
  it('keeps the aspect ratio from a corner', () => {
    const r = resizeBounds({ x: 0, y: 0, w: 100, h: 50 }, 'se', 200, 60, true);
    expect(r).toEqual({ x: 0, y: 0, w: 200, h: 100 });
  });

  it('anchors the opposite corner', () => {
    const r = resizeBounds({ x: 10, y: 10, w: 100, h: 50 }, 'nw', 60, 30, false);
    expect(r).toEqual({ x: 60, y: 30, w: 50, h: 30 });
  });

  it('scales text font size with the box', () => {
    const text: Annotation = {
      id: 't',
      type: 'text',
      x: 0,
      y: 0,
      w: 100,
      h: 12,
      text: 'x',
      fontFamily: 'helvetica',
      fontSize: 10,
      bold: false,
      italic: false,
      color: '#000',
      rotation: 0,
      opacity: 1,
    };
    const r = resizeAnnotation(text, { x: 0, y: 0, w: 100, h: 12 }, { x: 0, y: 0, w: 200, h: 24 });
    expect(r.type === 'text' && r.fontSize).toBe(20);
  });
});

describe('paths', () => {
  it('builds smooth ink paths', () => {
    expect(inkPath([0, 0, 10, 10, 20, 0])).toBe('M0 0Q10 10 15 5L20 0');
    expect(inkPath([5, 5])).toMatch(/^M5 5L/);
  });

  it('simplifies dense points but keeps the end points', () => {
    const pts = [0, 0, 0.1, 0, 0.2, 0, 5, 0, 5.1, 0];
    expect(simplifyPoints(pts, 1)).toEqual([0, 0, 5, 0, 5.1, 0]);
  });

  it('snaps to 45 degree angles', () => {
    const v = snapAngle(10, 1);
    expect(v.y).toBeCloseTo(0);
    expect(v.x).toBeCloseTo(Math.hypot(10, 1));
  });
});
