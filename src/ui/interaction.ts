/** Pointer interaction on pages: selecting, moving, resizing and drawing annotations. */
import { addAnnotations, updateAnnotations } from '../model/document';
import {
  annotationIntersectsRect,
  hitTest,
  normalizeRect,
  resizeAnnotation,
  simplifyPoints,
  snapAngle,
  translateAnnotation,
} from '../model/geometry';
import { BASELINE_RATIO, LINE_HEIGHT, layoutTextAnnotation } from '../model/text';
import type { Annotation, InkAnnotation, PageModel, Rect, TextAnnotation } from '../model/types';
import type { Selection, ToolId, ToolStyles } from '../state/store';
import { isEditableTarget, primaryKey, s, setAttrs } from '../util/dom';
import { uid } from '../util/id';
import type { EditorContext } from './context';
import { HANDLE_CURSORS, HANDLE_SIZE, handlesFor, locksAspect, resizeBounds, selectionBounds, type HandleId } from './handles';
import { sampleColors } from './sample';
import type { TextEditor } from './text-editor';
import { measureLine } from './text-measure';
import { runAt, textRunsFor, type TextRun } from './text-runs';
import { toast } from './toast';
import type { PageView, Viewer } from './viewer';

type Gesture =
  | { kind: 'pan'; pointerId: number; startX: number; startY: number; scrollLeft: number; scrollTop: number }
  | {
      kind: 'move';
      pointerId: number;
      view: PageView;
      startX: number;
      startY: number;
      ids: string[];
      origin: Map<string, Annotation>;
      moved: boolean;
      clickedId: string;
    }
  | { kind: 'resize'; pointerId: number; view: PageView; handle: HandleId; ids: string[]; start: Rect; origin: Map<string, Annotation>; keepAspect: boolean }
  | { kind: 'endpoint'; pointerId: number; view: PageView; id: string; which: 'p1' | 'p2' }
  | { kind: 'marquee'; pointerId: number; view: PageView; x0: number; y0: number; base: string[]; rect: SVGRectElement }
  | { kind: 'shape'; pointerId: number; view: PageView; tool: ToolId; x0: number; y0: number; id: string; created: boolean }
  | { kind: 'line'; pointerId: number; view: PageView; tool: 'line' | 'arrow'; x0: number; y0: number; id: string; created: boolean }
  | { kind: 'ink'; pointerId: number; view: PageView; id: string; points: number[] };

/** Tools after which the editor switches back to Select with the new object selected. */
const RETURN_TO_SELECT = new Set<ToolId>(['rect', 'ellipse', 'line', 'arrow']);

/** Screen distance (px) a pointer must travel before a press becomes a drag. */
const DRAG_THRESHOLD = 3;

export class Interaction {
  private gesture: Gesture | null = null;
  private spaceDown = false;
  private hoverView: PageView | null = null;

  constructor(
    private ctx: EditorContext,
    private viewer: Viewer,
    private textEditor: TextEditor,
  ) {
    const el = viewer.el;
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', () => this.cancel());
    el.addEventListener('lostpointercapture', (e) => {
      if (this.gesture && this.gesture.pointerId === e.pointerId) this.finish(e);
    });
    el.addEventListener('pointerleave', () => this.clearHover());
    el.addEventListener('dblclick', (e) => this.onDoubleClick(e));

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isEditableTarget(e.target)) {
        if (!this.spaceDown) {
          this.spaceDown = true;
          el.classList.add('panning');
        }
        if (!this.textEditor.active) e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
        el.classList.remove('panning');
      }
    });
    window.addEventListener('blur', () => {
      this.spaceDown = false;
      el.classList.remove('panning');
    });

    ctx.store.subscribe((state, prev) => {
      if (state.ui.tool !== prev.ui.tool) this.clearHover();
    });
  }

  get busy(): boolean {
    return this.gesture !== null;
  }

  private get store() {
    return this.ctx.store;
  }

  // -------------------------------------------------------------------------

  private onDown(e: PointerEvent) {
    if (this.gesture) return;
    const { tool } = this.store.ui;
    if (e.button === 1 || (e.button === 0 && (this.spaceDown || tool === 'hand'))) {
      e.preventDefault();
      this.begin(e, {
        kind: 'pan',
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: this.viewer.el.scrollLeft,
        scrollTop: this.viewer.el.scrollTop,
      });
      this.viewer.el.classList.add('grabbing');
      return;
    }
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('.text-editor, .empty-state')) return;

    if (this.textEditor.active) {
      this.textEditor.commit();
      if (tool !== 'select') return;
    }

    const pt = this.viewer.pointFromEvent(e);
    if (!pt) {
      if (tool === 'select' && !e.shiftKey) this.store.updateUI({ selection: null });
      return;
    }
    const { view, x, y } = pt;
    if (this.store.ui.currentPageId !== view.page.id) this.store.updateUI({ currentPageId: view.page.id });
    // Keep keyboard shortcuts working after clicking on the page.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== this.viewer.el) {
      this.viewer.el.focus({ preventScroll: true });
    }
    e.preventDefault();

    switch (tool) {
      case 'select':
        this.downSelect(e, view, x, y);
        break;
      case 'text':
        this.downText(view, x, y);
        break;
      case 'edit-text':
        this.downEditText(view, x, y);
        break;
      case 'pen': {
        const st = this.store.ui.styles.pen;
        const ann: InkAnnotation = { id: uid('a'), type: 'ink', points: [x, y], stroke: st.stroke, strokeWidth: st.strokeWidth, opacity: st.opacity };
        this.store.transient((d) => addAnnotations(d, view.page.id, [ann]));
        this.begin(e, { kind: 'ink', pointerId: e.pointerId, view, id: ann.id, points: [x, y] });
        break;
      }
      case 'line':
      case 'arrow':
        this.begin(e, { kind: 'line', pointerId: e.pointerId, view, tool, x0: x, y0: y, id: uid('a'), created: false });
        break;
      case 'highlight':
      case 'rect':
      case 'ellipse':
      case 'whiteout':
      case 'redact':
        this.begin(e, { kind: 'shape', pointerId: e.pointerId, view, tool, x0: x, y0: y, id: uid('a'), created: false });
        break;
      case 'hand':
        break;
    }
  }

  private begin(e: PointerEvent, gesture: Gesture) {
    this.gesture = gesture;
    try {
      this.viewer.el.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events cannot be captured; the gesture still works while the pointer is over the viewer.
    }
  }

  private downSelect(e: PointerEvent, view: PageView, x: number, y: number) {
    const page = view.page;
    const sel = this.store.ui.selection;
    const selected = sel?.pageId === page.id ? page.annotations.filter((a) => sel.ids.includes(a.id)) : [];

    const handle = this.handleAt(view, selected, x, y);
    if (handle) {
      if (handle === 'p1' || handle === 'p2') {
        this.begin(e, { kind: 'endpoint', pointerId: e.pointerId, view, id: selected[0].id, which: handle });
      } else {
        this.begin(e, {
          kind: 'resize',
          pointerId: e.pointerId,
          view,
          handle,
          ids: selected.map((a) => a.id),
          start: selectionBounds(selected)!,
          origin: new Map(selected.map((a) => [a.id, a])),
          keepAspect: locksAspect(selected),
        });
      }
      return;
    }

    const hit = this.hitAt(page, x, y, view.zoom);
    if (!hit) {
      const base = e.shiftKey && sel?.pageId === page.id ? sel.ids : [];
      if (!e.shiftKey) this.store.updateUI({ selection: null });
      const rect = s('rect', { class: 'marquee', x, y, width: 0, height: 0 });
      view.feedback.append(rect);
      this.begin(e, { kind: 'marquee', pointerId: e.pointerId, view, x0: x, y0: y, base, rect });
      return;
    }

    let ids: string[];
    const current = sel?.pageId === page.id ? sel.ids : [];
    if (e.shiftKey || primaryKey(e)) {
      ids = current.includes(hit.id) ? current.filter((id) => id !== hit.id) : [...current, hit.id];
      this.store.updateUI({ selection: ids.length ? { pageId: page.id, ids } : null });
      if (!ids.includes(hit.id)) return;
    } else {
      ids = current.includes(hit.id) ? current : [hit.id];
      this.store.updateUI({ selection: { pageId: page.id, ids } });
    }
    this.begin(e, {
      kind: 'move',
      pointerId: e.pointerId,
      view,
      startX: x,
      startY: y,
      ids,
      origin: new Map(page.annotations.filter((a) => ids.includes(a.id)).map((a) => [a.id, a])),
      moved: false,
      clickedId: hit.id,
    });
  }

  private downText(view: PageView, x: number, y: number) {
    const hit = this.hitAt(view.page, x, y, view.zoom, (a) => a.type === 'text');
    if (hit) {
      this.textEditor.start(view.page.id, hit.id);
      return;
    }
    const st = this.store.ui.styles.text;
    const ann = layoutTextAnnotation(
      {
        id: uid('a'),
        type: 'text',
        x,
        y: y - (st.fontSize * LINE_HEIGHT) / 2,
        w: 0,
        h: 0,
        text: '',
        fontFamily: st.fontFamily,
        fontSize: st.fontSize,
        bold: st.bold,
        italic: st.italic,
        color: st.color,
        opacity: st.opacity,
        rotation: 0,
      },
      measureLine,
    );
    this.store.transient((d) => addAnnotations(d, view.page.id, [ann]));
    this.textEditor.start(view.page.id, ann.id, { isNew: true });
  }

  private downEditText(view: PageView, x: number, y: number) {
    const hit = this.hitAt(view.page, x, y, view.zoom, (a) => a.type === 'text');
    if (hit) {
      this.textEditor.start(view.page.id, hit.id);
      return;
    }
    const page = view.page;
    textRunsFor(this.ctx.sources, page)
      .then((runs) => {
        const run = runAt(runs, x, y);
        if (run) this.convertRun(view, run);
        else if (!page.source) toast('This page has no original text. Use “Add text” to write on it.');
        else if (runs.length === 0) toast('No editable text found on this page (it may be a scanned image).', 'warning');
        else toast('Click on a line of text in the page to edit it.');
      })
      .catch((err) => {
        console.error(err);
        toast('Could not read the text of this page.', 'error');
      });
  }

  /** Replaces a run of the page's own text with a cover-up and an editable text box. */
  private convertRun(view: PageView, run: TextRun) {
    const pageId = view.page.id;
    const pad = Math.max(0.5, run.fontSize * 0.08);
    const coverRect = { x: run.x - pad, y: run.y - pad, w: run.w + pad * 2, h: run.h + pad * 2 };
    const colors = sampleColors(view.bitmap, view.size.width, coverRect);
    const fontSize = Math.round(run.fontSize * 10) / 10;
    const text = layoutTextAnnotation(
      {
        id: uid('a'),
        type: 'text',
        x: run.x,
        y: run.baseline - fontSize * BASELINE_RATIO[run.fontFamily],
        w: 0,
        h: 0,
        text: run.text,
        fontFamily: run.fontFamily,
        fontSize,
        bold: run.bold,
        italic: run.italic,
        color: colors?.foreground ?? '#000000',
        opacity: 1,
        rotation: 0,
      },
      measureLine,
    );
    const cover: Annotation = { id: uid('a'), type: 'whiteout', ...coverRect, color: colors?.background ?? '#ffffff', opacity: 1 };
    this.store.transient((d) => addAnnotations(d, pageId, [cover, text]));
    this.textEditor.start(pageId, text.id, { isNew: true, keepSiblings: true, revertIfUnchanged: run.text });
  }

  private onDoubleClick(e: MouseEvent) {
    if (this.store.ui.tool !== 'select') return;
    const pt = this.viewer.pointFromEvent(e);
    if (!pt) return;
    const hit = this.hitAt(pt.view.page, pt.x, pt.y, pt.view.zoom, (a) => a.type === 'text');
    if (hit) this.textEditor.start(pt.view.page.id, hit.id);
  }

  // -------------------------------------------------------------------------

  private onMove(e: PointerEvent) {
    const g = this.gesture;
    if (!g) {
      this.hover(e);
      return;
    }
    if (e.pointerId !== g.pointerId) return;

    if (g.kind === 'pan') {
      this.viewer.el.scrollLeft = g.scrollLeft - (e.clientX - g.startX);
      this.viewer.el.scrollTop = g.scrollTop - (e.clientY - g.startY);
      return;
    }

    const view = g.view;
    const pageId = view.page.id;
    const { x, y } = this.viewer.pointOnPage(view, e.clientX, e.clientY);
    const { width: W, height: H } = view.size;
    const cx = clamp(x, 0, W);
    const cy = clamp(y, 0, H);

    switch (g.kind) {
      case 'move': {
        let dx = x - g.startX;
        let dy = y - g.startY;
        if (!g.moved && Math.hypot(dx, dy) * view.zoom < DRAG_THRESHOLD) return;
        g.moved = true;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        this.store.transient((d) => updateAnnotations(d, pageId, g.ids, (a) => translateAnnotation(g.origin.get(a.id)!, dx, dy)));
        break;
      }
      case 'resize': {
        const keep = g.keepAspect !== e.shiftKey;
        const next = resizeBounds(g.start, g.handle, x, y, keep, 1);
        this.store.transient((d) =>
          updateAnnotations(d, pageId, g.ids, (a) => {
            const r = resizeAnnotation(g.origin.get(a.id)!, g.start, next);
            return r.type === 'text' ? layoutTextAnnotation(r, measureLine) : r;
          }),
        );
        break;
      }
      case 'endpoint': {
        this.store.transient((d) =>
          updateAnnotations(d, pageId, [g.id], (a) => {
            if (a.type !== 'line' && a.type !== 'arrow') return a;
            const [ox, oy] = g.which === 'p1' ? [a.x2, a.y2] : [a.x1, a.y1];
            let px = x;
            let py = y;
            if (e.shiftKey) {
              const v = snapAngle(x - ox, y - oy);
              px = ox + v.x;
              py = oy + v.y;
            }
            return g.which === 'p1' ? { ...a, x1: px, y1: py } : { ...a, x2: px, y2: py };
          }),
        );
        break;
      }
      case 'marquee': {
        const r = normalizeRect(g.x0, g.y0, x, y);
        setAttrs(g.rect, { x: r.x, y: r.y, width: r.w, height: r.h });
        break;
      }
      case 'shape': {
        if (!g.created && Math.hypot(cx - g.x0, cy - g.y0) * view.zoom < DRAG_THRESHOLD) return;
        let x2 = cx;
        let y2 = cy;
        if (e.shiftKey) {
          const side = Math.max(Math.abs(cx - g.x0), Math.abs(cy - g.y0));
          x2 = g.x0 + Math.sign(cx - g.x0 || 1) * side;
          y2 = g.y0 + Math.sign(cy - g.y0 || 1) * side;
        }
        const rect = normalizeRect(g.x0, g.y0, x2, y2);
        if (!g.created) {
          g.created = true;
          const ann = newRectAnnotation(g.tool, g.id, rect, this.store.ui.styles);
          this.store.transient((d) => addAnnotations(d, pageId, [ann]));
        } else {
          this.store.transient((d) => updateAnnotations(d, pageId, [g.id], (a) => ({ ...a, ...rect })));
        }
        break;
      }
      case 'line': {
        if (!g.created && Math.hypot(cx - g.x0, cy - g.y0) * view.zoom < DRAG_THRESHOLD) return;
        let x2 = cx;
        let y2 = cy;
        if (e.shiftKey) {
          const v = snapAngle(cx - g.x0, cy - g.y0);
          x2 = g.x0 + v.x;
          y2 = g.y0 + v.y;
        }
        if (!g.created) {
          g.created = true;
          const st = this.store.ui.styles.line;
          const ann: Annotation = { id: g.id, type: g.tool, x1: g.x0, y1: g.y0, x2, y2, stroke: st.stroke, strokeWidth: st.strokeWidth, opacity: st.opacity };
          this.store.transient((d) => addAnnotations(d, pageId, [ann]));
        } else {
          this.store.transient((d) => updateAnnotations(d, pageId, [g.id], (a) => ({ ...a, x2, y2 })));
        }
        break;
      }
      case 'ink': {
        const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        for (const ev of events.length ? events : [e]) {
          const p = this.viewer.pointOnPage(view, ev.clientX, ev.clientY);
          const lx = g.points[g.points.length - 2];
          const ly = g.points[g.points.length - 1];
          if (Math.hypot(p.x - lx, p.y - ly) * view.zoom >= 1) g.points.push(p.x, p.y);
        }
        const points = g.points.slice();
        this.store.transient((d) => updateAnnotations(d, pageId, [g.id], (a) => ({ ...a, points })));
        break;
      }
    }
  }

  private onUp(e: PointerEvent) {
    const g = this.gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    this.finish(e);
  }

  private finish(e: PointerEvent) {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    try {
      this.viewer.el.releasePointerCapture(g.pointerId);
    } catch {
      // already released
    }
    this.viewer.el.classList.remove('grabbing');
    const { store } = this;

    switch (g.kind) {
      case 'pan':
        break;
      case 'move':
        if (g.moved) store.endTransient(true);
        else if (!e.shiftKey && !primaryKey(e) && g.ids.length > 1) {
          store.updateUI({ selection: { pageId: g.view.page.id, ids: [g.clickedId] } });
        }
        break;
      case 'resize':
      case 'endpoint':
        store.endTransient(true);
        break;
      case 'marquee': {
        g.rect.remove();
        const { x, y } = this.viewer.pointOnPage(g.view, e.clientX, e.clientY);
        const r = normalizeRect(g.x0, g.y0, x, y);
        if (r.w * g.view.zoom < 2 && r.h * g.view.zoom < 2) break;
        const hits = g.view.page.annotations.filter((a) => annotationIntersectsRect(a, r)).map((a) => a.id);
        const ids = [...new Set([...g.base, ...hits])];
        store.updateUI({ selection: ids.length ? { pageId: g.view.page.id, ids } : null });
        break;
      }
      case 'shape': {
        if (!g.created) break;
        const ann = g.view.page.annotations.find((a) => a.id === g.id);
        const tooSmall = !ann || ('w' in ann && (ann.w < 2 || ann.h < 2));
        if (tooSmall) store.endTransient(false);
        else store.endTransient(true, this.afterCreate(g.tool, g.view.page.id, g.id));
        break;
      }
      case 'line': {
        if (!g.created) break;
        const ann = g.view.page.annotations.find((a) => a.id === g.id);
        const tooShort = !ann || (ann.type !== 'line' && ann.type !== 'arrow') || Math.hypot(ann.x2 - ann.x1, ann.y2 - ann.y1) < 2;
        if (tooShort) store.endTransient(false);
        else store.endTransient(true, this.afterCreate(g.tool, g.view.page.id, g.id));
        break;
      }
      case 'ink': {
        const points = simplifyPoints(g.points, 0.6 / g.view.zoom);
        store.transient((d) => updateAnnotations(d, g.view.page.id, [g.id], (a) => ({ ...a, points })));
        store.endTransient(true);
        break;
      }
    }
  }

  private afterCreate(tool: ToolId, pageId: string, id: string): { tool?: ToolId; selection?: Selection | null } {
    return RETURN_TO_SELECT.has(tool) ? { tool: 'select', selection: { pageId, ids: [id] } } : {};
  }

  /** Aborts the current gesture, reverting any live change. */
  cancel() {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    try {
      this.viewer.el.releasePointerCapture(g.pointerId);
    } catch {
      // already released
    }
    this.viewer.el.classList.remove('grabbing');
    if (g.kind === 'marquee') g.rect.remove();
    if (this.store.inTransient && g.kind !== 'pan') this.store.endTransient(false);
  }

  // -------------------------------------------------------------------------
  // Hover feedback

  private hover(e: PointerEvent) {
    const pt = this.viewer.pointFromEvent(e);
    const view = pt?.view ?? null;
    if (this.hoverView && this.hoverView !== view) this.clearHover();
    if (!pt || !view) return;
    this.hoverView = view;
    const { tool } = this.store.ui;
    if (tool === 'select') {
      const sel = this.store.ui.selection;
      const selected = sel?.pageId === view.page.id ? view.page.annotations.filter((a) => sel.ids.includes(a.id)) : [];
      const handle = this.handleAt(view, selected, pt.x, pt.y);
      view.el.style.cursor = handle ? HANDLE_CURSORS[handle] : this.hitAt(view.page, pt.x, pt.y, view.zoom) ? 'move' : '';
    } else if (tool === 'text') {
      view.el.style.cursor = '';
    } else if (tool === 'edit-text') {
      const ownText = this.hitAt(view.page, pt.x, pt.y, view.zoom, (a) => a.type === 'text');
      if (ownText) {
        this.showHoverBox(view, ownText as TextAnnotation);
        return;
      }
      const page = view.page;
      void textRunsFor(this.ctx.sources, page).then((runs) => {
        if (this.hoverView !== view || this.store.ui.tool !== 'edit-text' || view.page !== page) return;
        const run = runAt(runs, pt.x, pt.y);
        if (run) this.showHoverBox(view, run);
        else view.feedback.querySelector('.hover-box')?.remove();
      });
    }
  }

  private showHoverBox(view: PageView, r: Rect) {
    let box = view.feedback.querySelector<SVGRectElement>('.hover-box');
    if (!box) {
      box = s('rect', { class: 'hover-box' });
      view.feedback.append(box);
    }
    const pad = 1.5;
    setAttrs(box, { x: r.x - pad, y: r.y - pad, width: r.w + pad * 2, height: r.h + pad * 2 });
  }

  private clearHover() {
    if (!this.hoverView) return;
    this.hoverView.feedback.querySelector('.hover-box')?.remove();
    this.hoverView.el.style.cursor = '';
    this.hoverView = null;
  }

  // -------------------------------------------------------------------------

  private handleAt(view: PageView, selected: Annotation[], x: number, y: number): HandleId | null {
    if (selected.length === 0) return null;
    const reach = (HANDLE_SIZE / 2 + 3) / view.zoom;
    for (const handle of handlesFor(selected)) {
      if (Math.abs(handle.x - x) <= reach && Math.abs(handle.y - y) <= reach) return handle.id;
    }
    return null;
  }

  /** Topmost annotation under the point. */
  private hitAt(page: PageModel, x: number, y: number, zoom: number, filter?: (a: Annotation) => boolean): Annotation | undefined {
    const tolerance = 4 / zoom;
    for (let i = page.annotations.length - 1; i >= 0; i--) {
      const a = page.annotations[i];
      if (filter && !filter(a)) continue;
      if (hitTest(a, x, y, tolerance)) return a;
    }
    return undefined;
  }
}

function newRectAnnotation(tool: ToolId, id: string, rect: Rect, styles: ToolStyles): Annotation {
  switch (tool) {
    case 'highlight':
      return { id, type: 'highlight', ...rect, color: styles.highlight.color, opacity: styles.highlight.opacity };
    case 'whiteout':
      return { id, type: 'whiteout', ...rect, color: styles.whiteout.color, opacity: 1 };
    case 'redact':
      return { id, type: 'redact', ...rect, opacity: 1 };
    default:
      return {
        id,
        type: tool === 'ellipse' ? 'ellipse' : 'rect',
        ...rect,
        stroke: styles.shape.stroke,
        fill: styles.shape.fill,
        strokeWidth: styles.shape.strokeWidth,
        opacity: styles.shape.opacity,
      };
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
