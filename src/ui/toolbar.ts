/** Top bar: file actions, history, tools, page navigation and zoom. */
import type { AppState, ToolId } from '../state/store';
import { h, modLabel } from '../util/dom';
import type { EditorContext } from './context';
import { icon, type IconName } from './icons';

interface ToolDef {
  id: ToolId;
  icon: IconName;
  label: string;
  key: string;
}

export const TOOLS: (ToolDef | 'sep')[] = [
  { id: 'select', icon: 'select', label: 'Select', key: 'V' },
  { id: 'hand', icon: 'hand', label: 'Pan', key: 'H' },
  'sep',
  { id: 'edit-text', icon: 'editText', label: 'Edit text', key: 'E' },
  { id: 'text', icon: 'text', label: 'Add text', key: 'T' },
  'sep',
  { id: 'pen', icon: 'pen', label: 'Draw', key: 'P' },
  { id: 'highlight', icon: 'highlight', label: 'Highlight', key: 'G' },
  { id: 'rect', icon: 'rect', label: 'Rectangle', key: 'R' },
  { id: 'ellipse', icon: 'ellipse', label: 'Ellipse', key: 'O' },
  { id: 'line', icon: 'line', label: 'Line', key: 'L' },
  { id: 'arrow', icon: 'arrow', label: 'Arrow', key: 'A' },
  'sep',
  { id: 'whiteout', icon: 'whiteout', label: 'Cover up (whiteout)', key: 'W' },
  { id: 'redact', icon: 'redact', label: 'Redact', key: 'X' },
];

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export interface ToolbarHandlers {
  placeImage(): void;
  placeSignature(): void;
}

export class Toolbar {
  readonly el: HTMLElement;
  private toolButtons = new Map<ToolId, HTMLButtonElement>();
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;
  private saveBtn: HTMLButtonElement;
  private zoomSelect: HTMLSelectElement;
  private pageInput: HTMLInputElement;
  private pageCount: HTMLSpanElement;
  private fileName: HTMLSpanElement;
  private docOnly: HTMLElement[] = [];

  constructor(
    private ctx: EditorContext,
    extra: ToolbarHandlers,
  ) {
    const { actions } = ctx;
    const btn = (name: IconName, title: string, fn: () => void, opts: { label?: string; docOnly?: boolean; className?: string } = {}) => {
      const b = h(
        'button',
        { type: 'button', className: opts.className ?? 'icon-btn', title, 'aria-label': title, onclick: fn },
        icon(name),
        opts.label ? h('span', { className: 'btn-label' }, opts.label) : null,
      );
      if (opts.docOnly) this.docOnly.push(b);
      return b;
    };

    this.undoBtn = btn('undo', `Undo (${modLabel}+Z)`, () => actions.undo(), { docOnly: true });
    this.redoBtn = btn('redo', `Redo (${modLabel}+Shift+Z)`, () => actions.redo(), { docOnly: true });
    this.saveBtn = btn('download', `Save / download PDF (${modLabel}+S)`, () => actions.save(), {
      label: 'Save',
      docOnly: true,
      className: 'btn btn-primary',
    });
    this.fileName = h('span', { className: 'file-name' });

    const tools = h('div', { className: 'tool-group', role: 'toolbar', 'aria-label': 'Tools' });
    for (const t of TOOLS) {
      if (t === 'sep') {
        tools.append(h('span', { className: 'sep' }));
        continue;
      }
      const b = btn(t.icon, `${t.label} (${t.key})`, () => actions.setTool(t.id), { docOnly: true });
      b.setAttribute('aria-pressed', 'false');
      this.toolButtons.set(t.id, b);
      tools.append(b);
    }
    tools.append(
      h('span', { className: 'sep' }),
      btn('image', 'Insert image (I)', () => extra.placeImage(), { docOnly: true }),
      btn('signature', 'Add signature (S)', () => extra.placeSignature(), { docOnly: true }),
    );

    this.pageInput = h('input', { type: 'text', inputmode: 'numeric', className: 'input page-input', 'aria-label': 'Page number' });
    this.pageInput.addEventListener('change', () => {
      const n = Number.parseInt(this.pageInput.value, 10);
      const pages = ctx.store.doc.pages;
      if (Number.isFinite(n) && pages.length) {
        const page = pages[Math.min(pages.length, Math.max(1, n)) - 1];
        ctx.store.updateUI({ currentPageId: page.id });
        actions.scrollToPage(page.id);
      }
      this.sync(ctx.store.state);
    });
    this.pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.pageInput.blur();
    });
    this.pageCount = h('span', { className: 'muted' });

    this.zoomSelect = h('select', { className: 'select zoom-select', 'aria-label': 'Zoom' });
    this.zoomSelect.addEventListener('change', () => {
      const v = this.zoomSelect.value;
      if (v === 'width' || v === 'page') actions.fit(v);
      else actions.setZoom(Number(v));
      // Hand keyboard focus back so tool shortcuts keep working.
      this.zoomSelect.blur();
    });
    this.docOnly.push(this.zoomSelect, this.pageInput);

    this.el = h(
      'header',
      { className: 'topbar' },
      h(
        'div',
        { className: 'topbar-section' },
        h('div', { className: 'brand' }, icon('file', 20), h('span', {}, 'PDF Editor')),
        btn('open', `Open PDF (${modLabel}+O)`, () => actions.openFiles(), { label: 'Open', className: 'btn' }),
        this.saveBtn,
        h('span', { className: 'sep' }),
        this.undoBtn,
        this.redoBtn,
      ),
      tools,
      h(
        'div',
        { className: 'topbar-section topbar-right' },
        h('div', { className: 'page-nav' }, this.pageInput, this.pageCount),
        h('span', { className: 'sep' }),
        btn('zoomOut', `Zoom out (${modLabel}+−)`, () => actions.zoomBy(1 / 1.2), { docOnly: true }),
        this.zoomSelect,
        btn('zoomIn', `Zoom in (${modLabel}++)`, () => actions.zoomBy(1.2), { docOnly: true }),
      ),
      this.fileName,
    );

    ctx.store.subscribe((state) => this.sync(state));
    this.sync(ctx.store.state);
  }

  private sync(state: AppState) {
    const { ui, doc } = state;
    const hasDoc = doc.pages.length > 0;
    for (const el of this.docOnly) (el as HTMLButtonElement).disabled = !hasDoc;
    for (const [id, b] of this.toolButtons) {
      const on = id === ui.tool;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    this.undoBtn.disabled = !hasDoc || !this.ctx.store.canUndo;
    this.redoBtn.disabled = !hasDoc || !this.ctx.store.canRedo;
    this.fileName.textContent = ui.fileName ? `${ui.fileName}${this.ctx.store.dirty ? ' •' : ''}` : '';
    this.fileName.title = this.ctx.store.dirty ? 'Unsaved changes' : '';

    const index = doc.pages.findIndex((p) => p.id === ui.currentPageId);
    if (document.activeElement !== this.pageInput) this.pageInput.value = hasDoc ? String(index + 1) : '';
    this.pageCount.textContent = hasDoc ? `/ ${doc.pages.length}` : '';

    // Zoom options: presets plus the current value if it isn't one.
    const pct = Math.round(ui.zoom * 100);
    const options: [string, string][] = [
      ['width', 'Fit width'],
      ['page', 'Fit page'],
      ...ZOOM_PRESETS.map((z): [string, string] => [String(z), `${Math.round(z * 100)}%`]),
    ];
    if (!ZOOM_PRESETS.some((z) => Math.round(z * 100) === pct)) options.push([String(ui.zoom), `${pct}%`]);
    const signature = options.map((o) => o[0]).join('|');
    if (this.zoomSelect.dataset.options !== signature) {
      this.zoomSelect.replaceChildren(...options.map(([v, label]) => h('option', { value: v }, label)));
      this.zoomSelect.dataset.options = signature;
    }
    const current = options.find(([v]) => v !== 'width' && v !== 'page' && Math.round(Number(v) * 100) === pct);
    // Show the percentage; the fit entries are actions.
    this.zoomSelect.value = current ? current[0] : String(ui.zoom);
    const label = this.zoomSelect.selectedOptions[0];
    if (label && ui.fit) label.textContent = `${pct}%`;
  }
}
