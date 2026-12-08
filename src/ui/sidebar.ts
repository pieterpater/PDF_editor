/** Page thumbnails: navigation, multi-selection, drag-to-reorder and page actions. */
import { movePages } from '../model/document';
import { displaySize } from '../model/geometry';
import type { Annotation, PageModel } from '../model/types';
import type { AppState } from '../state/store';
import { h, primaryKey, s, setAttrs } from '../util/dom';
import { renderAnnotation } from './annotation-svg';
import type { EditorContext } from './context';
import { icon, type IconName } from './icons';
import { RenderQueue, isRenderCancelled, renderPdfPage, type PageRender } from './render';

const THUMB_WIDTH = 120;

class Thumbnail {
  readonly el: HTMLDivElement;
  private frame: HTMLDivElement;
  private svg: SVGSVGElement;
  private label: HTMLSpanElement;
  private canvas: HTMLCanvasElement | null = null;
  private renderedKey = '';
  private inflight: PageRender | null = null;
  visible = false;

  constructor(
    private ctx: EditorContext,
    private queue: RenderQueue,
    public page: PageModel,
  ) {
    this.svg = s('svg', { class: 'thumb-overlay' });
    this.frame = h('div', { className: 'thumb-frame' }, this.svg);
    this.label = h('span', { className: 'thumb-label' });
    const action = (name: IconName, title: string, fn: () => void) =>
      h(
        'button',
        {
          type: 'button',
          className: 'thumb-action',
          title,
          'aria-label': title,
          onpointerdown: (e: Event) => e.stopPropagation(),
          onclick: (e: Event) => {
            e.stopPropagation();
            fn();
          },
        },
        icon(name, 14),
      );
    this.el = h(
      'div',
      { className: 'thumb', 'data-page-id': page.id, role: 'option', tabindex: '-1' },
      this.frame,
      h(
        'div',
        { className: 'thumb-actions' },
        action('rotateLeft', 'Rotate left', () => ctx.actions.rotatePages([this.page.id], -90)),
        action('rotateRight', 'Rotate right', () => ctx.actions.rotatePages([this.page.id], 90)),
        action('trash', 'Delete page', () => ctx.actions.deletePages([this.page.id])),
      ),
      this.label,
    );
    this.layout();
    this.drawAnnotations();
  }

  update(page: PageModel, index: number) {
    const prev = this.page;
    this.page = page;
    this.label.textContent = String(index + 1);
    this.el.setAttribute('aria-label', `Page ${index + 1}`);
    if (prev.rotation !== page.rotation || prev.box !== page.box) this.layout();
    if (prev.annotations !== page.annotations || prev.rotation !== page.rotation) this.drawAnnotations();
    this.requestRender();
  }

  private layout() {
    const { width, height } = displaySize(this.page);
    this.frame.style.width = `${THUMB_WIDTH}px`;
    this.frame.style.height = `${Math.round((THUMB_WIDTH * height) / width)}px`;
    setAttrs(this.svg, { viewBox: `0 0 ${width} ${height}` });
  }

  private drawAnnotations() {
    const assetUrl = (id: string) => this.ctx.assets.get(id)?.url;
    this.svg.replaceChildren(...this.page.annotations.map((a: Annotation) => renderAnnotation(a, { assetUrl })));
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    if (visible) this.requestRender();
    else this.queue.cancel(this);
  }

  private key(): string {
    const { source, rotation } = this.page;
    return source ? `${source.docId}:${source.pageIndex}|${rotation}` : 'blank';
  }

  private requestRender() {
    if (!this.visible || this.key() === this.renderedKey) return;
    if (!this.page.source) {
      this.canvas?.remove();
      this.canvas = null;
      this.renderedKey = 'blank';
      return;
    }
    this.queue.enqueue(this, () => this.render());
  }

  private async render() {
    const key = this.key();
    const { source, rotation } = this.page;
    if (!this.visible || key === this.renderedKey || !source) return;
    const pdfPage = await this.ctx.sources.page(source.docId, source.pageIndex);
    const { width } = displaySize(this.page);
    this.inflight?.cancel();
    const job = renderPdfPage(pdfPage, rotation, (THUMB_WIDTH * Math.min(2, window.devicePixelRatio || 1)) / width);
    this.inflight = job;
    try {
      const canvas = await job.promise;
      if (this.inflight !== job) return;
      canvas.className = 'thumb-canvas';
      if (this.canvas) this.canvas.replaceWith(canvas);
      else this.frame.prepend(canvas);
      this.canvas = canvas;
      this.renderedKey = key;
    } catch (err) {
      if (!isRenderCancelled(err)) throw err;
    } finally {
      if (this.inflight === job) this.inflight = null;
    }
  }

  destroy() {
    this.inflight?.cancel();
    this.queue.cancel(this);
    this.el.remove();
  }
}

export class Sidebar {
  readonly el: HTMLElement;
  private list: HTMLDivElement;
  private count: HTMLSpanElement;
  private dropMarker: HTMLDivElement;
  private thumbs = new Map<string, Thumbnail>();
  private io: IntersectionObserver;
  private anchorId: string | null = null;
  private drag: {
    pointerId: number;
    startY: number;
    ids: string[];
    active: boolean;
    target: number;
    ghost: HTMLElement | null;
  } | null = null;
  private selectionButtons: HTMLButtonElement[] = [];
  /** Thumbnails render on their own queue so they never hold up the main pages. */
  private queue = new RenderQueue(1);

  constructor(private ctx: EditorContext) {
    const { actions } = ctx;
    const button = (name: IconName, title: string, fn: () => void, needsSelection = false) => {
      const b = h('button', { type: 'button', className: 'icon-btn', title, 'aria-label': title, onclick: fn }, icon(name, 16));
      if (needsSelection) this.selectionButtons.push(b);
      return b;
    };
    const targets = () => this.targetPages();

    this.count = h('span', { className: 'muted' });
    this.list = h('div', { className: 'thumbs', role: 'listbox', 'aria-label': 'Pages', 'aria-multiselectable': 'true', tabindex: '0' });
    this.dropMarker = h('div', { className: 'drop-marker' });
    this.el = h(
      'aside',
      { className: 'sidebar', 'aria-label': 'Pages' },
      h('div', { className: 'panel-header' }, h('span', {}, 'Pages '), this.count),
      h(
        'div',
        { className: 'sidebar-tools' },
        button('newPage', 'Insert blank page after the current page', () => actions.addBlankPage()),
        button('insert', 'Insert pages from PDF or image files', () => actions.insertFiles()),
        button('rotateLeft', 'Rotate selected pages left', () => actions.rotatePages(targets(), -90), true),
        button('rotateRight', 'Rotate selected pages right', () => actions.rotatePages(targets(), 90), true),
        button('duplicate', 'Duplicate selected pages', () => actions.duplicatePages(targets()), true),
        button('extract', 'Save selected pages as a new PDF', () => actions.extractPages(targets()), true),
        button('trash', 'Delete selected pages', () => actions.deletePages(targets()), true),
      ),
      this.list,
    );

    this.io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.pageId!;
          this.thumbs.get(id)?.setVisible(entry.isIntersecting);
        }
      },
      { root: this.list, rootMargin: '200px 0px' },
    );

    this.list.addEventListener('pointerdown', (e) => this.onDown(e));
    this.list.addEventListener('pointermove', (e) => this.onMove(e));
    this.list.addEventListener('pointerup', (e) => this.onUp(e));
    this.list.addEventListener('pointercancel', () => this.endDrag(false));
    this.list.addEventListener('keydown', (e) => this.onKey(e));

    ctx.store.subscribe((state, prev) => this.onState(state, prev));
    this.onState(ctx.store.state, null);
  }

  /** Pages the sidebar actions apply to: the selection, or the current page. */
  targetPages(): string[] {
    const { selectedPageIds, currentPageId } = this.ctx.store.ui;
    if (selectedPageIds.length) return selectedPageIds;
    return currentPageId ? [currentPageId] : [];
  }

  private onState(state: AppState, prev: AppState | null) {
    const { pages } = state.doc;
    if (!prev || prev.doc.pages !== pages) {
      const ids = new Set(pages.map((p) => p.id));
      for (const [id, thumb] of this.thumbs) {
        if (!ids.has(id)) {
          this.io.unobserve(thumb.el);
          thumb.destroy();
          this.thumbs.delete(id);
        }
      }
      let cursor: Element | null = this.list.firstElementChild;
      pages.forEach((page, i) => {
        let thumb = this.thumbs.get(page.id);
        if (!thumb) {
          thumb = new Thumbnail(this.ctx, this.queue, page);
          this.thumbs.set(page.id, thumb);
          this.io.observe(thumb.el);
        }
        thumb.update(page, i);
        if (thumb.el !== cursor) this.list.insertBefore(thumb.el, cursor);
        else cursor = cursor.nextElementSibling;
      });
      this.count.textContent = pages.length ? `(${pages.length})` : '';
    }
    const { currentPageId, selectedPageIds } = state.ui;
    if (!prev || prev.ui.currentPageId !== currentPageId || prev.ui.selectedPageIds !== selectedPageIds || prev.doc.pages !== pages) {
      for (const [id, thumb] of this.thumbs) {
        thumb.el.classList.toggle('current', id === currentPageId);
        const selected = selectedPageIds.includes(id);
        thumb.el.classList.toggle('selected', selected);
        thumb.el.setAttribute('aria-selected', String(selected));
      }
      if (prev && prev.ui.currentPageId !== currentPageId && currentPageId) this.reveal(currentPageId);
      const hasTarget = selectedPageIds.length > 0 || !!currentPageId;
      for (const b of this.selectionButtons) b.disabled = !hasTarget || pages.length === 0;
    }
    this.el.classList.toggle('is-empty', pages.length === 0);
  }

  private reveal(pageId: string) {
    const el = this.thumbs.get(pageId)?.el;
    if (!el) return;
    const top = el.offsetTop - this.list.offsetTop;
    if (top < this.list.scrollTop || top + el.offsetHeight > this.list.scrollTop + this.list.clientHeight) {
      this.list.scrollTop = top - this.list.clientHeight / 2 + el.offsetHeight / 2;
    }
  }

  // -------------------------------------------------------------------------
  // Selection and drag-to-reorder

  private onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const thumbEl = (e.target as Element).closest<HTMLElement>('.thumb');
    if (!thumbEl) return;
    const id = thumbEl.dataset.pageId!;
    const { store } = this.ctx;
    const pages = store.doc.pages;
    const selected = store.ui.selectedPageIds;

    if (e.shiftKey && this.anchorId) {
      const a = pages.findIndex((p) => p.id === this.anchorId);
      const b = pages.findIndex((p) => p.id === id);
      const [from, to] = a < b ? [a, b] : [b, a];
      store.updateUI({ selectedPageIds: pages.slice(from, to + 1).map((p) => p.id), currentPageId: id });
      return;
    }
    if (primaryKey(e)) {
      const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
      this.anchorId = id;
      store.updateUI({ selectedPageIds: next });
      return;
    }

    this.anchorId = id;
    const ids = selected.includes(id) ? pages.filter((p) => selected.includes(p.id)).map((p) => p.id) : [id];
    store.updateUI({ selectedPageIds: ids, currentPageId: id });
    this.ctx.actions.scrollToPage(id);
    this.list.focus({ preventScroll: true });
    this.drag = { pointerId: e.pointerId, startY: e.clientY, ids, active: false, target: -1, ghost: null };
    this.list.setPointerCapture(e.pointerId);
  }

  private onMove(e: PointerEvent) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.active) {
      if (Math.abs(e.clientY - d.startY) < 6) return;
      d.active = true;
      this.list.classList.add('dragging');
      d.ghost = h('div', { className: 'drag-ghost' }, d.ids.length > 1 ? `${d.ids.length} pages` : 'Move page');
      document.body.append(d.ghost);
      for (const id of d.ids) this.thumbs.get(id)?.el.classList.add('drag-source');
    }
    d.ghost!.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;

    // Insertion index from the pointer position relative to thumbnail midpoints.
    const pages = this.ctx.store.doc.pages;
    let target = pages.length;
    for (let i = 0; i < pages.length; i++) {
      const r = this.thumbs.get(pages[i].id)!.el.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        target = i;
        break;
      }
    }
    d.target = target;
    const ref = pages[target] ? this.thumbs.get(pages[target].id)!.el : null;
    const listRect = this.list.getBoundingClientRect();
    const y = ref
      ? ref.getBoundingClientRect().top - 6
      : this.thumbs.get(pages[pages.length - 1].id)!.el.getBoundingClientRect().bottom + 2;
    this.dropMarker.style.top = `${y - listRect.top + this.list.scrollTop}px`;
    if (!this.dropMarker.isConnected) this.list.append(this.dropMarker);

    // Auto-scroll near the edges.
    if (e.clientY < listRect.top + 30) this.list.scrollTop -= 10;
    else if (e.clientY > listRect.bottom - 30) this.list.scrollTop += 10;
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.endDrag(d.active);
  }

  private endDrag(apply: boolean) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    try {
      this.list.releasePointerCapture(d.pointerId);
    } catch {
      // already released
    }
    d.ghost?.remove();
    this.dropMarker.remove();
    this.list.classList.remove('dragging');
    for (const id of d.ids) this.thumbs.get(id)?.el.classList.remove('drag-source');
    if (apply && d.target >= 0) this.ctx.store.commit((doc) => movePages(doc, d.ids, d.target));
  }

  private onKey(e: KeyboardEvent) {
    const { store, actions } = this.ctx;
    const pages = store.doc.pages;
    const current = pages.findIndex((p) => p.id === store.ui.currentPageId);
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      actions.deletePages(this.targetPages());
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const next = pages[Math.max(0, Math.min(pages.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (!next) return;
      this.anchorId = next.id;
      store.updateUI({ currentPageId: next.id, selectedPageIds: [next.id] });
      actions.scrollToPage(next.id);
    } else if (primaryKey(e) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopPropagation();
      store.updateUI({ selectedPageIds: pages.map((p) => p.id) });
    } else if (e.key === 'Escape') {
      store.updateUI({ selectedPageIds: [] });
    }
  }
}
