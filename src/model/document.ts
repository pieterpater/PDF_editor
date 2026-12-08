/** Pure, immutable operations on the document model. */
import { uid } from '../util/id';
import { displaySize, normalizeRotation, rotateAnnotation } from './geometry';
import type { Annotation, DocState, PageModel, Rotation } from './types';

export function findPage(doc: DocState, pageId: string): PageModel | undefined {
  return doc.pages.find((p) => p.id === pageId);
}

export function pageIndex(doc: DocState, pageId: string): number {
  return doc.pages.findIndex((p) => p.id === pageId);
}

export function updatePage(doc: DocState, pageId: string, fn: (page: PageModel) => PageModel): DocState {
  let changed = false;
  const pages = doc.pages.map((p) => {
    if (p.id !== pageId) return p;
    const next = fn(p);
    if (next !== p) changed = true;
    return next;
  });
  return changed ? { ...doc, pages } : doc;
}

export function addAnnotations(doc: DocState, pageId: string, annotations: Annotation[]): DocState {
  return updatePage(doc, pageId, (p) => ({ ...p, annotations: [...p.annotations, ...annotations] }));
}

export function updateAnnotations(
  doc: DocState,
  pageId: string,
  ids: readonly string[],
  fn: (a: Annotation) => Annotation,
): DocState {
  const set = new Set(ids);
  return updatePage(doc, pageId, (p) => {
    let changed = false;
    const annotations = p.annotations.map((a) => {
      if (!set.has(a.id)) return a;
      const next = fn(a);
      if (next !== a) changed = true;
      return next;
    });
    return changed ? { ...p, annotations } : p;
  });
}

export function removeAnnotations(doc: DocState, pageId: string, ids: readonly string[]): DocState {
  const set = new Set(ids);
  return updatePage(doc, pageId, (p) =>
    p.annotations.some((a) => set.has(a.id)) ? { ...p, annotations: p.annotations.filter((a) => !set.has(a.id)) } : p,
  );
}

/** Moves annotations to the top ('front') or bottom ('back') of the stacking order. */
export function restackAnnotations(doc: DocState, pageId: string, ids: readonly string[], where: 'front' | 'back'): DocState {
  const set = new Set(ids);
  return updatePage(doc, pageId, (p) => {
    const moving = p.annotations.filter((a) => set.has(a.id));
    const rest = p.annotations.filter((a) => !set.has(a.id));
    return { ...p, annotations: where === 'front' ? [...rest, ...moving] : [...moving, ...rest] };
  });
}

/** Rotates pages clockwise by `delta` degrees, carrying their annotations along. */
export function rotatePages(doc: DocState, pageIds: readonly string[], delta: number): DocState {
  const d = normalizeRotation(delta);
  if (d === 0) return doc;
  const set = new Set(pageIds);
  return {
    ...doc,
    pages: doc.pages.map((p) => {
      if (!set.has(p.id)) return p;
      const { width, height } = displaySize(p);
      return {
        ...p,
        rotation: normalizeRotation(p.rotation + d),
        annotations: p.annotations.map((a) => rotateAnnotation(a, d, width, height)),
      };
    }),
  };
}

export function deletePages(doc: DocState, pageIds: readonly string[]): DocState {
  const set = new Set(pageIds);
  return { ...doc, pages: doc.pages.filter((p) => !set.has(p.id)) };
}

/**
 * Moves the given pages (keeping their relative order) so they end up before
 * the page currently at `targetIndex` (or at the end when it equals the page count).
 */
export function movePages(doc: DocState, pageIds: readonly string[], targetIndex: number): DocState {
  const set = new Set(pageIds);
  const moving = doc.pages.filter((p) => set.has(p.id));
  if (moving.length === 0) return doc;
  const before = doc.pages.slice(0, targetIndex).filter((p) => !set.has(p.id));
  const after = doc.pages.slice(targetIndex).filter((p) => !set.has(p.id));
  const pages = [...before, ...moving, ...after];
  return pages.every((p, i) => p === doc.pages[i]) ? doc : { ...doc, pages };
}

export function insertPages(doc: DocState, index: number, pages: PageModel[]): DocState {
  const i = Math.max(0, Math.min(index, doc.pages.length));
  return { ...doc, pages: [...doc.pages.slice(0, i), ...pages, ...doc.pages.slice(i)] };
}

export function cloneAnnotation<T extends Annotation>(a: T): T {
  return { ...a, id: uid('a'), ...(a.type === 'ink' ? { points: a.points.slice() } : {}) };
}

export function clonePage(page: PageModel): PageModel {
  return { ...page, id: uid('p'), annotations: page.annotations.map(cloneAnnotation) };
}

/** Duplicates pages; each copy is inserted right after its original. Returns the new ids too. */
export function duplicatePages(doc: DocState, pageIds: readonly string[]): { doc: DocState; newIds: string[] } {
  const set = new Set(pageIds);
  const newIds: string[] = [];
  const pages: PageModel[] = [];
  for (const p of doc.pages) {
    pages.push(p);
    if (set.has(p.id)) {
      const copy = clonePage(p);
      newIds.push(copy.id);
      pages.push(copy);
    }
  }
  return { doc: newIds.length ? { ...doc, pages } : doc, newIds };
}

export function createBlankPage(width: number, height: number, rotation: Rotation = 0): PageModel {
  return { id: uid('p'), source: null, box: { x0: 0, y0: 0, width, height }, rotation, annotations: [] };
}

/** Common paper sizes in points. */
export const PAGE_SIZES = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
} as const;
