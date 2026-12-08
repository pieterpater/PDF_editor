import { describe, expect, it } from 'vitest';
import {
  addAnnotations,
  createBlankPage,
  deletePages,
  duplicatePages,
  movePages,
  removeAnnotations,
  restackAnnotations,
  rotatePages,
} from '../src/model/document';
import type { Annotation, DocState } from '../src/model/types';
import { Store } from '../src/state/store';

function doc(n: number): DocState {
  return { pages: Array.from({ length: n }, (_, i) => ({ ...createBlankPage(100, 200), id: `p${i}` })) };
}

const ids = (d: DocState) => d.pages.map((p) => p.id);

const rect = (id: string): Annotation => ({ id, type: 'rect', x: 1, y: 2, w: 3, h: 4, stroke: '#000', fill: null, strokeWidth: 1, opacity: 1 });

describe('page operations', () => {
  it('moves pages before a target index', () => {
    expect(ids(movePages(doc(5), ['p3'], 0))).toEqual(['p3', 'p0', 'p1', 'p2', 'p4']);
    expect(ids(movePages(doc(5), ['p0'], 5))).toEqual(['p1', 'p2', 'p3', 'p4', 'p0']);
    expect(ids(movePages(doc(5), ['p0', 'p2'], 4))).toEqual(['p1', 'p3', 'p0', 'p2', 'p4']);
  });

  it('returns the same document when nothing moves', () => {
    const d = doc(3);
    expect(movePages(d, ['p1'], 1)).toBe(d);
    expect(movePages(d, ['p1'], 2)).toBe(d);
  });

  it('deletes and duplicates pages', () => {
    expect(ids(deletePages(doc(4), ['p1', 'p2']))).toEqual(['p0', 'p3']);
    const withAnn = addAnnotations(doc(2), 'p0', [rect('a1')]);
    const { doc: dup, newIds } = duplicatePages(withAnn, ['p0']);
    expect(dup.pages).toHaveLength(3);
    expect(dup.pages[1].id).toBe(newIds[0]);
    // Copies get fresh annotation ids.
    expect(dup.pages[1].annotations[0].id).not.toBe('a1');
  });

  it('rotates pages with their annotations', () => {
    const d = addAnnotations(doc(1), 'p0', [rect('a1')]);
    const r = rotatePages(d, ['p0'], 90);
    expect(r.pages[0].rotation).toBe(90);
    // Page displayed as 200 x 100 now: (x, y) -> (H - y, x) with H = 200.
    expect(r.pages[0].annotations[0]).toMatchObject({ x: 200 - 2 - 4, y: 1, w: 4, h: 3 });
    expect(rotatePages(r, ['p0'], -90).pages[0].rotation).toBe(0);
  });

  it('restacks annotations', () => {
    const d = addAnnotations(doc(1), 'p0', [rect('a'), rect('b'), rect('c')]);
    expect(restackAnnotations(d, 'p0', ['a'], 'front').pages[0].annotations.map((a) => a.id)).toEqual(['b', 'c', 'a']);
    expect(restackAnnotations(d, 'p0', ['c'], 'back').pages[0].annotations.map((a) => a.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('store history', () => {
  it('undoes and redoes committed changes', () => {
    const store = new Store();
    store.reset(doc(2));
    store.commit((d) => addAnnotations(d, 'p0', [rect('a')]));
    store.commit((d) => deletePages(d, ['p1']));
    expect(store.doc.pages).toHaveLength(1);
    store.undo();
    expect(store.doc.pages).toHaveLength(2);
    store.undo();
    expect(store.doc.pages[0].annotations).toHaveLength(0);
    expect(store.canUndo).toBe(false);
    store.redo();
    expect(store.doc.pages[0].annotations).toHaveLength(1);
  });

  it('records a transient interaction as a single step', () => {
    const store = new Store();
    store.reset(doc(1));
    store.transient((d) => addAnnotations(d, 'p0', [rect('a')]));
    store.transient((d) => addAnnotations(d, 'p0', [rect('b')]));
    store.endTransient(true);
    expect(store.doc.pages[0].annotations).toHaveLength(2);
    store.undo();
    expect(store.doc.pages[0].annotations).toHaveLength(0);
  });

  it('reverts a cancelled transient change', () => {
    const store = new Store();
    store.reset(doc(1));
    store.transient((d) => addAnnotations(d, 'p0', [rect('a')]));
    store.endTransient(false);
    expect(store.doc.pages[0].annotations).toHaveLength(0);
    expect(store.canUndo).toBe(false);
  });

  it('tracks unsaved changes and drops stale selection', () => {
    const store = new Store();
    store.reset(addAnnotations(doc(1), 'p0', [rect('a')]));
    expect(store.dirty).toBe(false);
    store.updateUI({ selection: { pageId: 'p0', ids: ['a'] } });
    store.commit((d) => removeAnnotations(d, 'p0', ['a']));
    expect(store.dirty).toBe(true);
    expect(store.ui.selection).toBeNull();
    store.undo();
    expect(store.dirty).toBe(false);
  });
});

describe('store notifications', () => {
  it('delivers nested updates in order so no listener ends on a stale state', () => {
    const store = new Store();
    const seen: number[] = [];
    store.subscribe((state, prev) => {
      if (prev.ui.zoom === 1 && state.ui.zoom === 2) store.updateUI({ zoom: 3 });
    });
    store.subscribe((state) => seen.push(state.ui.zoom));
    store.updateUI({ zoom: 2 });
    expect(seen).toEqual([2, 3]);
    expect(store.ui.zoom).toBe(3);
  });
});
