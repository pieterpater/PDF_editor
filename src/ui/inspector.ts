/** Right-hand properties panel: styles of the selection or of the active tool. */
import { updateAnnotations } from '../model/document';
import { displaySize } from '../model/geometry';
import { FONT_LABELS, layoutTextAnnotation } from '../model/text';
import type { Annotation, FontFamily } from '../model/types';
import type { AppState, ToolId, ToolStyles } from '../state/store';
import { h, modLabel } from '../util/dom';
import type { EditorContext } from './context';
import { icon, type IconName } from './icons';
import { measureLine } from './text-measure';

type Group = 'text' | 'ink' | 'line' | 'shape' | 'highlight' | 'whiteout' | 'redact' | 'image';

const GROUP_OF: Record<Annotation['type'], Group> = {
  text: 'text',
  ink: 'ink',
  line: 'line',
  arrow: 'line',
  rect: 'shape',
  ellipse: 'shape',
  highlight: 'highlight',
  whiteout: 'whiteout',
  redact: 'redact',
  image: 'image',
};

const TOOL_GROUP: Partial<Record<ToolId, Group>> = {
  text: 'text',
  pen: 'ink',
  line: 'line',
  arrow: 'line',
  rect: 'shape',
  ellipse: 'shape',
  highlight: 'highlight',
  whiteout: 'whiteout',
  redact: 'redact',
};

const STYLE_KEY: Partial<Record<Group, keyof ToolStyles>> = {
  text: 'text',
  ink: 'pen',
  line: 'line',
  shape: 'shape',
  highlight: 'highlight',
  whiteout: 'whiteout',
};

const GROUP_TITLES: Record<Group, string> = {
  text: 'Text',
  ink: 'Drawing',
  line: 'Line',
  shape: 'Shape',
  highlight: 'Highlight',
  whiteout: 'Cover-up',
  redact: 'Redaction',
  image: 'Image',
};

const TYPE_TITLES: Record<Annotation['type'], string> = {
  text: 'Text',
  ink: 'Drawing',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  highlight: 'Highlight',
  whiteout: 'Cover-up',
  redact: 'Redaction',
  image: 'Image',
};

const PALETTE = ['#111827', '#6b7280', '#ffffff', '#e11d48', '#f97316', '#facc15', '#16a34a', '#0ea5e9', '#2563eb', '#7c3aed'];
const HIGHLIGHTS = ['#fde047', '#86efac', '#93c5fd', '#f9a8d4', '#fdba74', '#c4b5fd'];

/** A property value; `null` colours mean "none". */
type Values = Record<string, string | number | boolean | null>;

interface Control {
  el: HTMLElement;
  set(values: Values): void;
}

export class Inspector {
  readonly el: HTMLElement;
  private title: HTMLElement;
  private body: HTMLElement;
  private contextKey = '';
  private controls: Control[] = [];

  constructor(private ctx: EditorContext) {
    this.title = h('span', {});
    this.body = h('div', { className: 'inspector-body' });
    this.el = h('aside', { className: 'inspector', 'aria-label': 'Properties' }, h('div', { className: 'panel-header' }, this.title), this.body);
    // Clicking buttons in the panel must not end inline text editing.
    this.el.addEventListener('mousedown', (e) => {
      if ((e.target as Element).closest('button')) e.preventDefault();
    });
    ctx.store.subscribe((state, prev) => this.onState(state, prev));
    this.onState(ctx.store.state, null);
  }

  private selected(state: AppState): Annotation[] {
    const sel = state.ui.selection;
    if (!sel) return [];
    const page = state.doc.pages.find((p) => p.id === sel.pageId);
    return page ? page.annotations.filter((a) => sel.ids.includes(a.id)) : [];
  }

  private onState(state: AppState, prev: AppState | null) {
    if (prev && prev.doc === state.doc && prev.ui.selection === state.ui.selection && prev.ui.tool === state.ui.tool && prev.ui.styles === state.ui.styles && prev.ui.currentPageId === state.ui.currentPageId && prev.ui.fileName === state.ui.fileName) {
      return;
    }
    const anns = this.selected(state);
    const groups = new Set(anns.map((a) => GROUP_OF[a.type]));
    const key = anns.length
      ? `sel:${state.ui.selection!.pageId}:${anns.map((a) => a.id).join(',')}:${[...groups].join(',')}`
      : `tool:${state.ui.tool}:${state.doc.pages.length}:${state.ui.currentPageId}:${state.ui.fileName}:${currentPageSize(state)}`;
    if (key !== this.contextKey) {
      this.contextKey = key;
      this.build(state, anns, groups);
    }
    const values = anns.length ? valuesOf(anns[0]) : this.toolValues(state);
    for (const c of this.controls) c.set(values);
  }

  private toolValues(state: AppState): Values {
    const group = TOOL_GROUP[state.ui.tool];
    const key = group && STYLE_KEY[group];
    return key ? { ...(state.ui.styles[key] as Values) } : {};
  }

  private build(state: AppState, anns: Annotation[], groups: Set<Group>) {
    this.controls = [];
    this.body.replaceChildren();
    if (state.doc.pages.length === 0) {
      this.title.textContent = 'Properties';
      this.body.append(h('p', { className: 'muted' }, 'Open a document to start editing.'));
      return;
    }

    if (anns.length) {
      const group = groups.size === 1 ? [...groups][0] : null;
      this.title.textContent = anns.length === 1 ? TYPE_TITLES[anns[0].type] : `${anns.length} items`;
      if (group) this.buildStyleControls(group);
      else if (anns.every((a) => a.type !== 'redact' && a.type !== 'whiteout')) this.add(this.slider('opacity', 'Opacity', 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
      this.buildSelectionActions(anns);
      return;
    }

    const tool = state.ui.tool;
    const group = TOOL_GROUP[tool];
    if (group) {
      this.title.textContent = GROUP_TITLES[group];
      this.buildStyleControls(group);
      this.body.append(h('p', { className: 'hint' }, TOOL_HINTS[tool] ?? ''));
      return;
    }
    if (tool === 'edit-text') {
      this.title.textContent = 'Edit text';
      this.body.append(
        h('p', { className: 'hint' }, 'Click a line of the document’s text to edit it. The original is covered with a matching background and replaced by your text.'),
        h('p', { className: 'hint' }, 'Works on PDFs with real text (not scans). Fonts are approximated with standard fonts.'),
      );
      return;
    }
    this.title.textContent = 'Document';
    this.buildDocumentInfo(state);
  }

  private add(control: Control) {
    this.controls.push(control);
    this.body.append(control.el);
  }

  private buildStyleControls(group: Group) {
    switch (group) {
      case 'text':
        this.add(this.fontControls());
        this.add(this.colorControl('color', 'Color', PALETTE, false));
        this.add(this.slider('opacity', 'Opacity', 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
        break;
      case 'ink':
      case 'line':
        this.add(this.colorControl('stroke', 'Color', PALETTE, false));
        this.add(this.slider('strokeWidth', 'Thickness', 0.5, 20, 0.5, (v) => `${v} pt`));
        this.add(this.slider('opacity', 'Opacity', 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
        break;
      case 'shape':
        this.add(this.colorControl('stroke', 'Border', PALETTE, true));
        this.add(this.colorControl('fill', 'Fill', PALETTE, true));
        this.add(this.slider('strokeWidth', 'Border width', 0.5, 20, 0.5, (v) => `${v} pt`));
        this.add(this.slider('opacity', 'Opacity', 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
        break;
      case 'highlight':
        this.add(this.colorControl('color', 'Color', HIGHLIGHTS, false));
        this.add(this.slider('opacity', 'Opacity', 0.1, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
        break;
      case 'whiteout':
        this.add(this.colorControl('color', 'Color', ['#ffffff', '#f3f4f6', '#fef3c7', '#000000'], false));
        this.body.append(h('p', { className: 'hint' }, 'Cover-ups hide content visually. The text underneath stays in the file — use Redact to remove it.'));
        break;
      case 'redact':
        this.body.append(
          h(
            'p',
            { className: 'hint' },
            'Redacted areas are blacked out and the content underneath is permanently removed when you save. Pages with redactions are saved as images, so their text can no longer be selected or searched.',
          ),
        );
        break;
      case 'image':
        this.add(this.slider('opacity', 'Opacity', 0.05, 1, 0.05, (v) => `${Math.round(v * 100)}%`));
        this.body.append(h('p', { className: 'hint' }, 'Drag the corners to resize (hold Shift to stretch freely).'));
        break;
    }
  }

  private buildSelectionActions(anns: Annotation[]) {
    const { actions } = this.ctx;
    const button = (name: IconName, label: string, fn: () => void, danger = false) =>
      h('button', { type: 'button', className: `btn btn-sm${danger ? ' btn-danger-ghost' : ''}`, onclick: fn }, icon(name, 15), label);
    const section = h('div', { className: 'field' }, h('div', { className: 'field-label' }, 'Arrange'));
    const grid = h(
      'div',
      { className: 'button-grid' },
      button('front', 'To front', () => actions.restackSelection('front')),
      button('back', 'To back', () => actions.restackSelection('back')),
      button('duplicate', 'Duplicate', () => actions.duplicateSelection()),
      button('trash', 'Delete', () => actions.deleteSelection(), true),
    );
    section.append(grid);
    this.body.append(section);
    if (anns.length === 1 && anns[0].type === 'text') {
      this.body.append(h('p', { className: 'hint' }, 'Double-click the text to change it.'));
    }
  }

  private buildDocumentInfo(state: AppState) {
    const { pages } = state.doc;
    const current = pages.find((p) => p.id === state.ui.currentPageId);
    const rows: [string, string][] = [
      ['File', state.ui.fileName ?? 'Untitled'],
      ['Pages', String(pages.length)],
    ];
    if (current) {
      const { width, height } = displaySize(current);
      rows.push(['Page size', `${formatLength(width)} × ${formatLength(height)}`]);
    }
    this.body.append(
      h('dl', { className: 'info-list' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      h('div', { className: 'field-label' }, 'Tips'),
      h(
        'ul',
        { className: 'tips' },
        h('li', {}, 'Pick a tool above, then click or drag on a page.'),
        h('li', {}, 'Double-click text boxes to edit them.'),
        h('li', {}, 'Drag thumbnails to reorder pages.'),
        h('li', {}, 'Hold Space and drag to pan; ', `${modLabel} + scroll to zoom.`),
      ),
      h('button', { type: 'button', className: 'btn btn-sm', onclick: () => this.ctx.actions.showShortcuts() }, icon('keyboard', 15), 'Keyboard shortcuts'),
    );
  }

  // -------------------------------------------------------------------------
  // Applying changes

  /**
   * Applies a property change to the selection (or the active tool's defaults).
   * `live` changes (slider drags) are grouped into one undo step that ends
   * with `finish()`.
   */
  private apply(patch: Values, live = false) {
    const { store } = this.ctx;
    const sel = store.ui.selection;
    const anns = this.selected(store.state);
    if (sel && anns.length) {
      const update = (d: AppState['doc']) =>
        updateAnnotations(d, sel.pageId, sel.ids, (a) => {
          const next = applyValues(a, patch);
          return next.type === 'text' ? layoutTextAnnotation(next, measureLine) : next;
        });
      if (live || store.inTransient) store.transient(update);
      else store.commit(update);
      // Remember the choice for the next object of this kind.
      const groups = new Set(anns.map((a) => GROUP_OF[a.type]));
      if (groups.size === 1) this.patchToolStyle([...groups][0], patch);
    } else {
      const group = TOOL_GROUP[store.ui.tool];
      if (group) this.patchToolStyle(group, patch);
    }
  }

  private finish() {
    const { store } = this.ctx;
    if (store.inTransient && !store.ui.editingId) store.endTransient(true);
  }

  private patchToolStyle(group: Group, patch: Values) {
    const key = STYLE_KEY[group];
    if (!key) return;
    const { store } = this.ctx;
    const current = store.ui.styles[key] as unknown as Values;
    const relevant = Object.fromEntries(Object.entries(patch).filter(([k]) => k in current));
    if (Object.keys(relevant).length === 0) return;
    const next = { ...current, ...relevant };
    if (key === 'shape' && next.stroke === null && next.fill === null) return;
    store.updateUI({ styles: { ...store.ui.styles, [key]: next } });
  }

  // -------------------------------------------------------------------------
  // Controls

  private colorControl(prop: string, label: string, palette: string[], allowNone: boolean): Control {
    const swatches: HTMLButtonElement[] = [];
    const make = (color: string | null) => {
      const b = h('button', {
        type: 'button',
        className: `swatch${color === null ? ' swatch-none' : ''}`,
        title: color ?? 'None',
        'aria-label': color ?? 'None',
        style: color ? `--swatch:${color}` : '',
        onclick: () => this.apply({ [prop]: color }),
      });
      b.dataset.color = color ?? 'none';
      swatches.push(b);
      return b;
    };
    const custom = h('input', { type: 'color', className: 'color-input', title: 'Custom colour', 'aria-label': `Custom ${label.toLowerCase()} colour` });
    custom.addEventListener('input', () => this.apply({ [prop]: custom.value }, true));
    custom.addEventListener('change', () => this.finish());
    const el = h(
      'div',
      { className: 'field' },
      h('div', { className: 'field-label' }, label),
      h('div', { className: 'swatches' }, allowNone ? make(null) : null, palette.map((c) => make(c)), custom),
    );
    return {
      el,
      set: (values) => {
        const value = values[prop];
        const v = typeof value === 'string' ? value.toLowerCase() : null;
        let matched = false;
        for (const b of swatches) {
          const on = b.dataset.color === (v ?? 'none');
          b.classList.toggle('active', on);
          matched ||= on;
        }
        custom.classList.toggle('active', !matched && v !== null);
        if (v && document.activeElement !== custom) custom.value = v;
      },
    };
  }

  private slider(prop: string, label: string, min: number, max: number, step: number, format: (v: number) => string): Control {
    const output = h('span', { className: 'field-value' });
    const input = h('input', { type: 'range', min, max, step, className: 'range', 'aria-label': label });
    input.addEventListener('input', () => {
      output.textContent = format(Number(input.value));
      this.apply({ [prop]: Number(input.value) }, true);
    });
    input.addEventListener('change', () => this.finish());
    const el = h('div', { className: 'field' }, h('div', { className: 'field-label' }, label, output), input);
    return {
      el,
      set: (values) => {
        const v = values[prop];
        if (typeof v !== 'number') return;
        if (document.activeElement !== input) input.value = String(v);
        output.textContent = format(v);
      },
    };
  }

  private fontControls(): Control {
    const family = h(
      'select',
      { className: 'select', 'aria-label': 'Font' },
      (Object.keys(FONT_LABELS) as FontFamily[]).map((f) => h('option', { value: f }, FONT_LABELS[f])),
    );
    family.addEventListener('change', () => this.apply({ fontFamily: family.value }));

    const size = h('input', { type: 'number', className: 'input input-size', min: 4, max: 400, step: 1, 'aria-label': 'Font size' });
    size.addEventListener('change', () => {
      const v = Number(size.value);
      if (Number.isFinite(v) && v >= 1) this.apply({ fontSize: Math.min(400, Math.max(1, v)) });
    });
    const toggle = (prop: 'bold' | 'italic', name: IconName, title: string) => {
      const b = h('button', { type: 'button', className: 'icon-btn toggle', title, 'aria-label': title, 'aria-pressed': 'false' }, icon(name, 16));
      b.addEventListener('click', () => this.apply({ [prop]: b.getAttribute('aria-pressed') !== 'true' }));
      return b;
    };
    const bold = toggle('bold', 'bold', `Bold (${modLabel}+B)`);
    const italic = toggle('italic', 'italic', `Italic (${modLabel}+I)`);
    const el = h(
      'div',
      { className: 'field' },
      h('div', { className: 'field-label' }, 'Font'),
      family,
      h('div', { className: 'row' }, size, h('span', { className: 'muted small' }, 'pt'), h('span', { className: 'spacer' }), bold, italic),
    );
    return {
      el,
      set: (values) => {
        if (typeof values.fontFamily === 'string') family.value = values.fontFamily;
        if (typeof values.fontSize === 'number' && document.activeElement !== size) size.value = String(Math.round(values.fontSize * 10) / 10);
        bold.setAttribute('aria-pressed', String(!!values.bold));
        italic.setAttribute('aria-pressed', String(!!values.italic));
      },
    };
  }
}

const TOOL_HINTS: Partial<Record<ToolId, string>> = {
  text: 'Click anywhere on a page to add a text box. Press Esc or click outside to finish.',
  pen: 'Draw freehand on the page.',
  highlight: 'Drag over content to highlight it.',
  rect: 'Drag to draw a rectangle. Hold Shift for a square.',
  ellipse: 'Drag to draw an ellipse. Hold Shift for a circle.',
  line: 'Drag to draw a line. Hold Shift to snap to 45°.',
  arrow: 'Drag to draw an arrow. Hold Shift to snap to 45°.',
  whiteout: 'Drag over content to cover it up.',
  redact: 'Drag over sensitive content to black it out.',
};

function valuesOf(a: Annotation): Values {
  const { id: _id, type: _type, ...rest } = a as Annotation & Record<string, unknown>;
  const values: Values = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) values[k] = v as Values[string];
  }
  return values;
}

/** Sets the patch's properties that exist on the annotation. */
function applyValues(a: Annotation, patch: Values): Annotation {
  let changed = false;
  const next = { ...a } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in a) || (a as unknown as Record<string, unknown>)[k] === v) continue;
    // Lines, arrows and drawings always need a stroke colour.
    if (k === 'stroke' && v === null && (a.type === 'ink' || a.type === 'line' || a.type === 'arrow')) continue;
    next[k] = v;
    changed = true;
  }
  // Keep shapes visible: they need a border or a fill.
  if ((a.type === 'rect' || a.type === 'ellipse') && next.stroke === null && next.fill === null) return a;
  return changed ? (next as unknown as Annotation) : a;
}

function currentPageSize(state: AppState): string {
  const page = state.doc.pages.find((p) => p.id === state.ui.currentPageId);
  if (!page) return '';
  const { width, height } = displaySize(page);
  return `${Math.round(width)}x${Math.round(height)}`;
}

function formatLength(pt: number): string {
  const mm = (pt / 72) * 25.4;
  return `${Math.round(mm)} mm`;
}
