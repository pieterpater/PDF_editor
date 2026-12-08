import type { DocState, FontFamily } from '../model/types';

export type ToolId =
  | 'select'
  | 'hand'
  | 'edit-text'
  | 'text'
  | 'pen'
  | 'highlight'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'whiteout'
  | 'redact';

export interface Selection {
  pageId: string;
  ids: string[];
}

export interface ToolStyles {
  text: { color: string; fontFamily: FontFamily; fontSize: number; bold: boolean; italic: boolean; opacity: number };
  pen: { stroke: string; strokeWidth: number; opacity: number };
  highlight: { color: string; opacity: number };
  shape: { stroke: string | null; fill: string | null; strokeWidth: number; opacity: number };
  line: { stroke: string; strokeWidth: number; opacity: number };
  whiteout: { color: string };
}

export type FitMode = 'width' | 'page' | null;

export interface UIState {
  tool: ToolId;
  zoom: number;
  /** When set, zoom follows the viewport size. */
  fit: FitMode;
  selection: Selection | null;
  /** Text annotation currently being edited inline. */
  editingId: string | null;
  currentPageId: string | null;
  /** Pages selected in the thumbnail sidebar. */
  selectedPageIds: string[];
  styles: ToolStyles;
  fileName: string | null;
}

export interface AppState {
  doc: DocState;
  ui: UIState;
}

export type Listener = (state: AppState, prev: AppState) => void;

export const DEFAULT_STYLES: ToolStyles = {
  text: { color: '#111827', fontFamily: 'helvetica', fontSize: 14, bold: false, italic: false, opacity: 1 },
  pen: { stroke: '#e11d48', strokeWidth: 2, opacity: 1 },
  highlight: { color: '#fde047', opacity: 0.5 },
  shape: { stroke: '#2563eb', fill: null, strokeWidth: 2, opacity: 1 },
  line: { stroke: '#2563eb', strokeWidth: 2, opacity: 1 },
  whiteout: { color: '#ffffff' },
};

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 6;

const HISTORY_LIMIT = 200;

export function initialState(): AppState {
  return {
    doc: { pages: [] },
    ui: {
      tool: 'select',
      zoom: 1,
      fit: 'width',
      selection: null,
      editingId: null,
      currentPageId: null,
      selectedPageIds: [],
      styles: structuredClone(DEFAULT_STYLES),
      fileName: null,
    },
  };
}

/**
 * Application state container with undo/redo for the document.
 *
 * Document changes are either committed as one undoable step (`commit`) or
 * applied live during an interaction such as a drag (`transient`) and recorded
 * as a single step when the interaction ends (`endTransient`).
 */
export class Store {
  private current: AppState;
  private listeners = new Set<Listener>();
  private past: DocState[] = [];
  private future: DocState[] = [];
  private pendingBase: DocState | null = null;
  private savedDoc: DocState;

  constructor(state: AppState = initialState()) {
    this.current = state;
    this.savedDoc = state.doc;
  }

  get state(): AppState {
    return this.current;
  }

  get doc(): DocState {
    return this.current.doc;
  }

  get ui(): UIState {
    return this.current.ui;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(next: AppState) {
    const prev = this.current;
    if (next.doc === prev.doc && next.ui === prev.ui) return;
    this.current = next;
    this.notify(next, prev);
  }

  private queue: [AppState, AppState][] = [];
  private notifying = false;

  /**
   * Delivers state transitions to listeners in order. Updates made by a
   * listener are queued, so every listener sees every transition (and the
   * latest state last) rather than a stale state after a nested update.
   */
  private notify(next: AppState, prev: AppState) {
    this.queue.push([next, prev]);
    if (this.notifying) return;
    this.notifying = true;
    try {
      while (this.queue.length) {
        const [n, p] = this.queue.shift()!;
        for (const listener of [...this.listeners]) listener(n, p);
      }
    } finally {
      this.notifying = false;
      this.queue = [];
    }
  }

  updateUI(patch: Partial<UIState> | ((ui: UIState) => Partial<UIState>)) {
    const p = typeof patch === 'function' ? patch(this.current.ui) : patch;
    const keys = Object.keys(p) as (keyof UIState)[];
    if (keys.every((k) => this.current.ui[k] === p[k])) return;
    this.set({ doc: this.current.doc, ui: sanitizeUI(this.current.doc, { ...this.current.ui, ...p }) });
  }

  /** Applies a document change as one undoable step, optionally updating the UI at the same time. */
  commit(fn: (doc: DocState) => DocState, ui?: Partial<UIState>) {
    this.endTransient(true);
    const before = this.current.doc;
    const doc = fn(before);
    if (doc !== before) {
      this.past.push(before);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      this.future = [];
    }
    this.set({ doc, ui: sanitizeUI(doc, { ...this.current.ui, ...ui }) });
  }

  /** Applies a live change that is not recorded until `endTransient` is called. */
  transient(fn: (doc: DocState) => DocState) {
    if (!this.pendingBase) this.pendingBase = this.current.doc;
    const doc = fn(this.current.doc);
    this.set({ doc, ui: sanitizeUI(doc, this.current.ui) });
  }

  get inTransient(): boolean {
    return this.pendingBase !== null;
  }

  /** Document state before the pending transient change, if any. */
  get transientBase(): DocState | null {
    return this.pendingBase;
  }

  /** Records (keep = true) or reverts (keep = false) the pending transient change. */
  endTransient(keep: boolean, ui?: Partial<UIState>) {
    const base = this.pendingBase;
    if (!base) {
      if (ui) this.updateUI(ui);
      return;
    }
    this.pendingBase = null;
    if (keep) {
      if (this.current.doc !== base) {
        this.past.push(base);
        if (this.past.length > HISTORY_LIMIT) this.past.shift();
        this.future = [];
      }
      if (ui) this.updateUI(ui);
    } else {
      this.set({ doc: base, ui: sanitizeUI(base, { ...this.current.ui, ...ui }) });
    }
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  undo() {
    this.endTransient(true);
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.current.doc);
    this.set({ doc: prev, ui: sanitizeUI(prev, { ...this.current.ui, editingId: null }) });
  }

  redo() {
    this.endTransient(true);
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.current.doc);
    this.set({ doc: next, ui: sanitizeUI(next, { ...this.current.ui, editingId: null }) });
  }

  /** Replaces the whole document (e.g. after opening a file) and clears history. */
  reset(doc: DocState, ui?: Partial<UIState>) {
    this.pendingBase = null;
    this.past = [];
    this.future = [];
    this.savedDoc = doc;
    this.set({
      doc,
      ui: sanitizeUI(doc, {
        ...this.current.ui,
        selection: null,
        editingId: null,
        selectedPageIds: [],
        currentPageId: doc.pages[0]?.id ?? null,
        ...ui,
      }),
    });
  }

  get dirty(): boolean {
    return this.current.doc !== this.savedDoc;
  }

  markSaved() {
    this.savedDoc = this.current.doc;
    // Notify so indicators of unsaved changes refresh.
    this.notify(this.current, this.current);
  }
}

/** Drops UI references to pages or annotations that no longer exist. */
function sanitizeUI(doc: DocState, ui: UIState): UIState {
  const pageIds = new Set(doc.pages.map((p) => p.id));
  let { selection, editingId, currentPageId, selectedPageIds } = ui;

  if (selection) {
    const page = doc.pages.find((p) => p.id === selection!.pageId);
    const ids = page ? selection.ids.filter((id) => page.annotations.some((a) => a.id === id)) : [];
    if (ids.length === 0) selection = null;
    else if (ids.length !== selection.ids.length) selection = { pageId: selection.pageId, ids };
  }
  if (editingId && !doc.pages.some((p) => p.annotations.some((a) => a.id === editingId))) editingId = null;
  if (currentPageId && !pageIds.has(currentPageId)) currentPageId = doc.pages[0]?.id ?? null;
  if (!currentPageId && doc.pages.length) currentPageId = doc.pages[0].id;
  if (selectedPageIds.some((id) => !pageIds.has(id))) selectedPageIds = selectedPageIds.filter((id) => pageIds.has(id));

  if (
    selection === ui.selection &&
    editingId === ui.editingId &&
    currentPageId === ui.currentPageId &&
    selectedPageIds === ui.selectedPageIds
  ) {
    return ui;
  }
  return { ...ui, selection, editingId, currentPageId, selectedPageIds };
}
