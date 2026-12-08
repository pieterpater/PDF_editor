/** The scrolling page area: lazily rendered pages with their annotation overlays. */
import { displaySize } from '../model/geometry';
import type { Annotation, PageModel } from '../model/types';
import type { AppState, Selection } from '../state/store';
import { ZOOM_MAX, ZOOM_MIN } from '../state/store';
import { h, s, setAttrs } from '../util/dom';
import { renderAnnotation } from './annotation-svg';
import type { EditorContext } from './context';
import { HANDLE_SIZE, handlesFor, selectionBounds } from './handles';
import { icon } from './icons';
import { isRenderCancelled, renderPdfPage, type PageRender } from './render';

const PAGE_GAP = 20;
const VIEW_PADDING = 32;

export class PageView {
  readonly el: HTMLDivElement;
  readonly svg: SVGSVGElement;
  /** Tool feedback (hover outlines, marquee) — owned by the interaction layer. */
  readonly feedback: SVGGElement;
  private annLayer: SVGGElement;
  private selectionLayer: SVGGElement;
  private canvas: HTMLCanvasElement | null = null;
  private renderedKey = '';
  private inflight: PageRender | null = null;
  private elements = new Map<string, { ann: Annotation; el: SVGElement }>();
  private releaseTimer = 0;
  private hiddenId: string | null = null;
  visible = false;

  constructor(
    private ctx: EditorContext,
    public page: PageModel,
    public zoom: number,
  ) {
    this.annLayer = s('g', { class: 'annotations' });
    this.selectionLayer = s('g', { class: 'selection' });
    this.feedback = s('g', { class: 'feedback' });
    this.svg = s('svg', { class: 'page-overlay' }, this.annLayer, this.selectionLayer, this.feedback);
    this.el = h('div', { className: 'page', 'data-page-id': page.id }, this.svg);
    this.layout();
    this.syncAnnotations();
  }

  get size() {
    return displaySize(this.page);
  }

  update(page: PageModel, zoom: number) {
    const prev = this.page;
    const prevZoom = this.zoom;
    this.page = page;
    this.zoom = zoom;
    if (prevZoom !== zoom || prev.rotation !== page.rotation || prev.box !== page.box) this.layout();
    if (prev.annotations !== page.annotations) this.syncAnnotations();
    this.requestRender();
  }

  private layout() {
    const { width, height } = this.size;
    this.el.style.width = `${width * this.zoom}px`;
    this.el.style.height = `${height * this.zoom}px`;
    setAttrs(this.svg, { viewBox: `0 0 ${width} ${height}` });
    this.el.style.setProperty('--zoom', String(this.zoom));
  }

  /** Keyed reconciliation: only annotations whose object changed are re-rendered. */
  syncAnnotations() {
    const seen = new Set<string>();
    let cursor: Element | null = this.annLayer.firstElementChild;
    for (const ann of this.page.annotations) {
      seen.add(ann.id);
      let entry = this.elements.get(ann.id);
      if (!entry || entry.ann !== ann) {
        const el = renderAnnotation(ann, { assetUrl: (id) => this.ctx.assets.get(id)?.url });
        if (entry) {
          if (cursor === entry.el) cursor = el;
          entry.el.replaceWith(el);
        }
        entry = { ann, el };
        this.elements.set(ann.id, entry);
      }
      entry.el.style.visibility = ann.id === this.hiddenId ? 'hidden' : '';
      if (entry.el !== cursor) this.annLayer.insertBefore(entry.el, cursor);
      else cursor = cursor.nextElementSibling;
    }
    for (const [id, entry] of this.elements) {
      if (!seen.has(id)) {
        entry.el.remove();
        this.elements.delete(id);
      }
    }
  }

  /** Hides an annotation while it is being edited in place. */
  setHidden(id: string | null) {
    if (this.hiddenId === id) return;
    this.hiddenId = id;
    for (const [annId, entry] of this.elements) entry.el.style.visibility = annId === id ? 'hidden' : '';
  }

  renderSelection(selection: Selection | null) {
    this.selectionLayer.replaceChildren();
    if (!selection || selection.pageId !== this.page.id) return;
    const anns = this.page.annotations.filter((a) => selection.ids.includes(a.id));
    if (anns.length === 0) return;
    const px = 1 / this.zoom;
    const bounds = selectionBounds(anns)!;
    const single = anns.length === 1 && (anns[0].type === 'line' || anns[0].type === 'arrow');
    if (!single) {
      const pad = 3 * px;
      this.selectionLayer.append(
        s('rect', {
          class: 'selection-box',
          x: bounds.x - pad,
          y: bounds.y - pad,
          width: bounds.w + pad * 2,
          height: bounds.h + pad * 2,
        }),
      );
    }
    if (anns.length > 1) {
      for (const a of anns) {
        const b = selectionBounds([a])!;
        this.selectionLayer.append(s('rect', { class: 'selection-item', x: b.x, y: b.y, width: b.w, height: b.h }));
      }
    }
    const size = HANDLE_SIZE * px;
    for (const handle of handlesFor(anns)) {
      this.selectionLayer.append(
        handle.id === 'p1' || handle.id === 'p2'
          ? s('circle', { class: 'handle', cx: handle.x, cy: handle.y, r: size / 2 })
          : s('rect', { class: 'handle', x: handle.x - size / 2, y: handle.y - size / 2, width: size, height: size, rx: 1.5 * px }),
      );
    }
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    window.clearTimeout(this.releaseTimer);
    if (visible) {
      this.requestRender();
    } else {
      this.ctx.renderQueue.cancel(this);
      // Free canvas memory for pages that stay off-screen for a while.
      this.releaseTimer = window.setTimeout(() => this.releaseCanvas(), 4000);
    }
  }

  private desiredKey(): string {
    const { source, rotation } = this.page;
    if (!source) return 'blank';
    const scale = Math.round(this.zoom * (window.devicePixelRatio || 1) * 1000) / 1000;
    return `${source.docId}:${source.pageIndex}|${rotation}|${scale}`;
  }

  requestRender() {
    if (!this.visible) return;
    const key = this.desiredKey();
    if (key === this.renderedKey) return;
    if (key === 'blank') {
      this.releaseCanvas();
      this.renderedKey = key;
      return;
    }
    this.ctx.renderQueue.enqueue(this, () => this.render());
  }

  private async render() {
    const key = this.desiredKey();
    const { source, rotation } = this.page;
    if (!this.visible || key === this.renderedKey || !source) return;
    this.inflight?.cancel();
    const pdfPage = await this.ctx.sources.page(source.docId, source.pageIndex);
    const scale = this.zoom * (window.devicePixelRatio || 1);
    const job = renderPdfPage(pdfPage, rotation, scale);
    this.inflight = job;
    try {
      const canvas = await job.promise;
      if (this.inflight !== job) return;
      canvas.className = 'page-canvas';
      if (this.canvas) this.canvas.replaceWith(canvas);
      else this.el.prepend(canvas);
      this.releaseBitmap(this.canvas);
      this.canvas = canvas;
      this.renderedKey = key;
      this.el.classList.remove('page-error');
    } catch (err) {
      if (!isRenderCancelled(err)) {
        this.el.classList.add('page-error');
        throw err;
      }
    } finally {
      if (this.inflight === job) this.inflight = null;
    }
    // The zoom may have changed while rendering.
    this.requestRender();
  }

  private releaseBitmap(canvas: HTMLCanvasElement | null) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  private releaseCanvas() {
    this.inflight?.cancel();
    this.inflight = null;
    if (this.canvas) {
      this.canvas.remove();
      this.releaseBitmap(this.canvas);
      this.canvas = null;
    }
    this.renderedKey = '';
  }

  /** The rendered page bitmap, if any (used to sample colours). */
  get bitmap(): HTMLCanvasElement | null {
    return this.canvas;
  }

  destroy() {
    window.clearTimeout(this.releaseTimer);
    this.ctx.renderQueue.cancel(this);
    this.releaseCanvas();
    this.el.remove();
  }
}

export interface PagePoint {
  view: PageView;
  x: number;
  y: number;
}

export class Viewer {
  readonly el: HTMLDivElement;
  private pagesEl: HTMLDivElement;
  private emptyEl: HTMLDivElement;
  private views = new Map<string, PageView>();
  private io: IntersectionObserver;
  private scrollFrame = 0;
  /** Point to keep fixed on screen across the next zoom change. */
  private zoomAnchor: { pageId: string; x: number; y: number; clientX: number; clientY: number } | null = null;

  constructor(private ctx: EditorContext) {
    this.pagesEl = h('div', { className: 'pages' });
    this.emptyEl = this.buildEmptyState();
    this.el = h('div', { className: 'viewer', tabindex: '-1' }, this.pagesEl, this.emptyEl);

    this.io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.pageId!;
          this.views.get(id)?.setVisible(entry.isIntersecting);
        }
      },
      { root: this.el, rootMargin: '50% 0px' },
    );

    this.el.addEventListener('scroll', () => {
      if (this.scrollFrame) return;
      this.scrollFrame = requestAnimationFrame(() => {
        this.scrollFrame = 0;
        this.updateCurrentPage();
      });
    });

    new ResizeObserver(() => {
      const { fit } = this.ctx.store.ui;
      if (fit) this.applyFit(fit);
    }).observe(this.el);

    // Ctrl/Cmd + wheel (and trackpad pinch) zooms around the pointer.
    this.el.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
        this.zoomTo(this.ctx.store.ui.zoom * factor, e.clientX, e.clientY);
      },
      { passive: false },
    );

    ctx.store.subscribe((state, prev) => this.onState(state, prev));
    this.onState(ctx.store.state, null);
  }

  private buildEmptyState(): HTMLDivElement {
    const { actions } = this.ctx;
    return h(
      'div',
      { className: 'empty-state' },
      h(
        'div',
        { className: 'empty-card' },
        h('div', { className: 'empty-icon' }, icon('file', 40)),
        h('h1', {}, 'Edit a PDF'),
        h('p', {}, 'Open a PDF to add text, drawings, highlights, images and signatures, fill in or cover content, redact, and rearrange pages.'),
        h(
          'div',
          { className: 'empty-actions' },
          h('button', { type: 'button', className: 'btn btn-primary btn-lg', onclick: () => actions.openFiles() }, icon('open'), 'Open PDF'),
          h('button', { type: 'button', className: 'btn btn-lg', onclick: () => actions.newDocument() }, icon('newPage'), 'Blank document'),
        ),
        h('p', { className: 'muted small' }, 'or drop PDF or image files anywhere in this window. Files never leave your device.'),
      ),
    );
  }

  view(pageId: string): PageView | undefined {
    return this.views.get(pageId);
  }

  /** Finds the page under a client point; with `clamp`, uses `fallback`'s page even outside it. */
  pointFromEvent(e: { clientX: number; clientY: number; target?: EventTarget | null }): PagePoint | null {
    const target = e.target instanceof Element ? e.target.closest<HTMLElement>('.page') : null;
    const view = target ? this.views.get(target.dataset.pageId!) : this.pageAtClient(e.clientX, e.clientY);
    return view ? this.pointOnPage(view, e.clientX, e.clientY) : null;
  }

  pointOnPage(view: PageView, clientX: number, clientY: number): PagePoint {
    const rect = view.el.getBoundingClientRect();
    return { view, x: (clientX - rect.left) / view.zoom, y: (clientY - rect.top) / view.zoom };
  }

  private pageAtClient(clientX: number, clientY: number): PageView | undefined {
    for (const view of this.views.values()) {
      const r = view.el.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return view;
    }
    return undefined;
  }

  private onState(state: AppState, prev: AppState | null) {
    const { doc, ui } = state;
    const empty = doc.pages.length === 0;
    this.el.classList.toggle('is-empty', empty);
    this.el.dataset.tool = ui.tool;

    const zoomChanged = !prev || prev.ui.zoom !== ui.zoom;
    if (zoomChanged && prev) this.captureAnchor();

    if (!prev || prev.doc.pages !== doc.pages || zoomChanged) this.reconcile(doc.pages, ui.zoom);

    if (zoomChanged) this.restoreAnchor();

    if (!prev || prev.ui.selection !== ui.selection || prev.doc.pages !== doc.pages || zoomChanged) {
      const affected = new Set<string>();
      if (prev?.ui.selection) affected.add(prev.ui.selection.pageId);
      if (ui.selection) affected.add(ui.selection.pageId);
      if (zoomChanged || (prev && prev.doc.pages !== doc.pages)) {
        for (const id of this.views.keys()) affected.add(id);
      }
      for (const id of affected) this.views.get(id)?.renderSelection(ui.selection);
    }

    if (!prev || prev.ui.editingId !== ui.editingId) {
      for (const view of this.views.values()) {
        view.setHidden(view.page.annotations.some((a) => a.id === ui.editingId) ? ui.editingId : null);
      }
    }

    if (prev && prev.doc.pages.length === 0 && doc.pages.length > 0 && ui.fit) this.applyFit(ui.fit);
  }

  private reconcile(pages: PageModel[], zoom: number) {
    const ids = new Set(pages.map((p) => p.id));
    for (const [id, view] of this.views) {
      if (!ids.has(id)) {
        this.io.unobserve(view.el);
        view.destroy();
        this.views.delete(id);
      }
    }
    let cursor: Element | null = this.pagesEl.firstElementChild;
    for (const page of pages) {
      let view = this.views.get(page.id);
      if (!view) {
        view = new PageView(this.ctx, page, zoom);
        this.views.set(page.id, view);
        this.io.observe(view.el);
      } else if (view.page !== page || view.zoom !== zoom) {
        view.update(page, zoom);
      }
      if (view.el !== cursor) this.pagesEl.insertBefore(view.el, cursor);
      else cursor = cursor.nextElementSibling;
    }
  }

  // -------------------------------------------------------------------------
  // Zoom

  /** Zooms keeping the given client point (default: viewport centre) fixed. */
  zoomTo(zoom: number, clientX?: number, clientY?: number) {
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(zoom * 1000) / 1000));
    const r = this.el.getBoundingClientRect();
    this.anchorClient = { clientX: clientX ?? r.left + r.width / 2, clientY: clientY ?? r.top + r.height / 2 };
    this.ctx.store.updateUI({ zoom: z, fit: null });
  }

  private anchorClient: { clientX: number; clientY: number } | null = null;

  private captureAnchor() {
    const r = this.el.getBoundingClientRect();
    const { clientX, clientY } = this.anchorClient ?? { clientX: r.left + r.width / 2, clientY: r.top + r.height / 3 };
    this.anchorClient = null;
    // Find the page nearest to the anchor point, in the old layout.
    let best: PageView | null = null;
    let bestDist = Infinity;
    for (const view of this.views.values()) {
      const pr = view.el.getBoundingClientRect();
      const dist = clientY < pr.top ? pr.top - clientY : clientY > pr.bottom ? clientY - pr.bottom : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = view;
      }
    }
    if (!best) {
      this.zoomAnchor = null;
      return;
    }
    const p = this.pointOnPage(best, clientX, clientY);
    this.zoomAnchor = { pageId: best.page.id, x: p.x, y: p.y, clientX, clientY };
  }

  private restoreAnchor() {
    const anchor = this.zoomAnchor;
    this.zoomAnchor = null;
    if (!anchor) return;
    const view = this.views.get(anchor.pageId);
    if (!view) return;
    const pr = view.el.getBoundingClientRect();
    const targetX = pr.left + anchor.x * view.zoom;
    const targetY = pr.top + anchor.y * view.zoom;
    this.el.scrollLeft += targetX - anchor.clientX;
    this.el.scrollTop += targetY - anchor.clientY;
  }

  /** Zoom that fits the widest page (or the whole current page) into the viewport. */
  fitZoom(mode: 'width' | 'page'): number {
    const pages = this.ctx.store.doc.pages;
    if (pages.length === 0) return 1;
    const availW = Math.max(100, this.el.clientWidth - VIEW_PADDING * 2);
    const availH = Math.max(100, this.el.clientHeight - VIEW_PADDING * 2);
    const maxW = Math.max(...pages.map((p) => displaySize(p).width));
    if (mode === 'width') return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(availW / maxW, 2)));
    const current = pages.find((p) => p.id === this.ctx.store.ui.currentPageId) ?? pages[0];
    const size = displaySize(current);
    return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(availW / size.width, availH / size.height)));
  }

  applyFit(mode: 'width' | 'page') {
    const zoom = Math.round(this.fitZoom(mode) * 1000) / 1000;
    if (zoom !== this.ctx.store.ui.zoom) this.ctx.store.updateUI({ zoom, fit: mode });
    else if (this.ctx.store.ui.fit !== mode) this.ctx.store.updateUI({ fit: mode });
    if (mode === 'page' && this.ctx.store.ui.currentPageId) this.scrollToPage(this.ctx.store.ui.currentPageId);
  }

  // -------------------------------------------------------------------------
  // Navigation

  scrollToPage(pageId: string, behavior: ScrollBehavior = 'auto') {
    const view = this.views.get(pageId);
    if (!view) return;
    this.el.scrollTo({ top: view.el.offsetTop - PAGE_GAP, behavior });
  }

  /** Scrolls the minimum amount needed to bring a page rect (in points) into view. */
  revealRect(pageId: string, x: number, y: number, w: number, hgt: number) {
    const view = this.views.get(pageId);
    if (!view) return;
    const top = view.el.offsetTop + y * view.zoom - 40;
    const bottom = view.el.offsetTop + (y + hgt) * view.zoom + 40;
    if (top < this.el.scrollTop) this.el.scrollTop = top;
    else if (bottom > this.el.scrollTop + this.el.clientHeight) this.el.scrollTop = bottom - this.el.clientHeight;
    const left = view.el.offsetLeft + x * view.zoom - 40;
    const right = view.el.offsetLeft + (x + w) * view.zoom + 40;
    if (left < this.el.scrollLeft) this.el.scrollLeft = left;
    else if (right > this.el.scrollLeft + this.el.clientWidth) this.el.scrollLeft = right - this.el.clientWidth;
  }

  private updateCurrentPage() {
    const vr = this.el.getBoundingClientRect();
    let best: PageView | null = null;
    let bestScore = -Infinity;
    for (const view of this.views.values()) {
      if (!view.visible) continue;
      const r = view.el.getBoundingClientRect();
      const visible = Math.min(r.bottom, vr.bottom) - Math.max(r.top, vr.top);
      // Prefer the page occupying most of the viewport; break ties towards the top.
      const score = visible - Math.max(0, r.top - vr.top) * 0.001;
      if (score > bestScore) {
        bestScore = score;
        best = view;
      }
    }
    if (best && best.page.id !== this.ctx.store.ui.currentPageId) this.ctx.store.updateUI({ currentPageId: best.page.id });
  }

  /** The page view in the middle of the viewport (or the current page). */
  currentView(): PageView | undefined {
    const id = this.ctx.store.ui.currentPageId;
    return (id && this.views.get(id)) || this.views.values().next().value;
  }

  /** Centre of the visible part of a page, in page points. */
  visibleCenter(view: PageView): { x: number; y: number } {
    const vr = this.el.getBoundingClientRect();
    const pr = view.el.getBoundingClientRect();
    const top = Math.max(vr.top, pr.top);
    const bottom = Math.min(vr.bottom, pr.bottom);
    const left = Math.max(vr.left, pr.left);
    const right = Math.min(vr.right, pr.right);
    const { width, height } = view.size;
    if (bottom <= top || right <= left) return { x: width / 2, y: height / 2 };
    return {
      x: ((left + right) / 2 - pr.left) / view.zoom,
      y: ((top + bottom) / 2 - pr.top) / view.zoom,
    };
  }
}
