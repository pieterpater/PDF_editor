/** Application shell: wires the store, views and commands together. */
import { AssetRegistry, type LoadedAsset } from './model/assets';
import {
  PAGE_SIZES,
  addAnnotations,
  cloneAnnotation,
  createBlankPage,
  deletePages,
  duplicatePages,
  insertPages,
  removeAnnotations,
  restackAnnotations,
  rotatePages,
  updateAnnotations,
} from './model/document';
import { annotationBounds, displaySize, normalizeRotation, translateAnnotation, unionRects } from './model/geometry';
import { layoutTextAnnotation } from './model/text';
import type { Annotation, ImageAnnotation, PageModel } from './model/types';
import { exportPdf } from './pdf/export';
import { PasswordCancelledError, loadPdf } from './pdf/pdfjs';
import { createRasterizers } from './pdf/rasterize';
import { SourceRegistry } from './pdf/sources';
import { Store, type ToolId } from './state/store';
import { downloadBytes, h, isEditableTarget, modLabel, pickFiles, primaryKey } from './util/dom';
import { uid } from './util/id';
import type { EditorActions, EditorContext } from './ui/context';
import { confirmDialog, openDialog, promptPassword } from './ui/dialog';
import { Inspector } from './ui/inspector';
import { Interaction } from './ui/interaction';
import { RenderQueue } from './ui/render';
import { Sidebar } from './ui/sidebar';
import { openSignatureDialog } from './ui/signature-dialog';
import { TextEditor } from './ui/text-editor';
import { measureLine } from './ui/text-measure';
import { toast } from './ui/toast';
import { TOOLS, Toolbar } from './ui/toolbar';
import { Viewer } from './ui/viewer';
import { desktop, dirName, filePath, takePendingFiles } from './desktop';

const ACCEPT = '.pdf,application/pdf,image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif';

/** Marker put on the system clipboard when annotations are copied inside the editor. */
const CLIPBOARD_MARKER = '⁣pdf-editor-annotations';

export class App implements EditorActions {
  readonly store = new Store();
  readonly sources = new SourceRegistry();
  readonly assets = new AssetRegistry();
  private ctx: EditorContext;
  private viewer: Viewer;
  private sidebar: Sidebar;
  private textEditor: TextEditor;
  private interaction: Interaction;
  private busyEl: HTMLElement | null = null;
  private clipboard: Annotation[] = [];
  private clipboardPageId: string | null = null;
  /** Desktop only: folder of the current document, used as the default save location. */
  private documentDir: string | null = null;
  private pasteCount = 0;

  constructor(root: HTMLElement) {
    this.ctx = {
      store: this.store,
      sources: this.sources,
      assets: this.assets,
      renderQueue: new RenderQueue(2),
      actions: this,
    };
    this.viewer = new Viewer(this.ctx);
    this.textEditor = new TextEditor(this.ctx, this.viewer);
    this.interaction = new Interaction(this.ctx, this.viewer, this.textEditor);
    this.sidebar = new Sidebar(this.ctx);
    const toolbar = new Toolbar(this.ctx, {
      placeImage: () => void this.placeImages(),
      placeSignature: () => void this.placeSignature(),
    });
    const inspector = new Inspector(this.ctx);

    root.append(toolbar.el, h('div', { className: 'workspace' }, this.sidebar.el, this.viewer.el, inspector.el));

    this.installKeyboard();
    this.installClipboard();
    this.installDragAndDrop(root);
    window.addEventListener('beforeunload', (e) => {
      if (this.store.dirty && this.store.doc.pages.length) e.preventDefault();
    });
    this.store.subscribe((state, prev) => {
      if (state.ui.fileName !== prev.ui.fileName) document.title = state.ui.fileName ? `${state.ui.fileName} — PDF Editor` : 'PDF Editor';
    });
    if (desktop) {
      void takePendingFiles().then((files) => {
        if (files.length) void this.loadFiles(files, 'replace');
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Files

  async openFiles() {
    if (!(await this.confirmDiscard())) return;
    const files = await pickFiles(ACCEPT, true);
    if (files.length) await this.loadFiles(files, 'replace');
  }

  async insertFiles() {
    const files = await pickFiles(ACCEPT, true);
    if (files.length) await this.loadFiles(files, 'insert');
  }

  async newDocument() {
    if (!(await this.confirmDiscard())) return;
    const oldSources = this.sources.ids();
    const oldAssets = this.assets.ids();
    this.textEditor.commit();
    this.store.reset({ pages: [createBlankPage(PAGE_SIZES.a4.width, PAGE_SIZES.a4.height)] }, { fileName: 'Untitled.pdf', tool: 'select', fit: 'width' });
    this.documentDir = null;
    this.sources.remove(oldSources);
    this.assets.remove(oldAssets);
    this.viewer.applyFit('width');
  }

  private async confirmDiscard(): Promise<boolean> {
    if (!this.store.dirty || this.store.doc.pages.length === 0) return true;
    return confirmDialog('Discard changes?', 'Your current document has unsaved changes that will be lost.', 'Discard', true);
  }

  /** Loads PDFs and images either as a new document or inserted after the current page. */
  async loadFiles(files: File[], mode: 'replace' | 'insert', insertAt?: number) {
    const busy = this.busy(mode === 'replace' ? 'Opening…' : 'Adding pages…');
    const oldSources = this.sources.ids();
    const oldAssets = this.assets.ids();
    const pages: PageModel[] = [];
    let firstName: string | null = null;
    let firstPath: string | null = null;
    try {
      for (const file of files) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (isPdf(bytes)) {
            pages.push(...(await this.loadPdfBytes(file.name, bytes)));
            firstName ??= file.name;
            firstPath ??= filePath(file);
          } else if (file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.name)) {
            pages.push(await this.imagePage(file));
            firstName ??= file.name.replace(/\.[^.]+$/, '') + '.pdf';
            firstPath ??= filePath(file);
          } else {
            toast(`“${file.name}” is not a PDF or image file.`, 'warning');
          }
        } catch (err) {
          if (err instanceof PasswordCancelledError) continue;
          console.error(err);
          toast(`Could not open “${file.name}”: ${describeError(err)}`, 'error');
        }
      }
      if (pages.length === 0) return;

      if (mode === 'replace' || this.store.doc.pages.length === 0) {
        this.textEditor.commit();
        this.store.reset({ pages }, { fileName: firstName ?? 'document.pdf', tool: 'select', fit: 'width' });
        this.documentDir = firstPath ? dirName(firstPath) : null;
        this.sources.remove(oldSources);
        this.assets.remove(oldAssets);
        this.viewer.el.scrollTop = 0;
        this.viewer.applyFit('width');
      } else {
        const index = insertAt ?? this.indexAfterCurrent();
        this.store.commit((d) => insertPages(d, index, pages), {
          currentPageId: pages[0].id,
          selectedPageIds: pages.map((p) => p.id),
        });
        requestAnimationFrame(() => this.viewer.scrollToPage(pages[0].id));
        toast(`Added ${pages.length} page${pages.length === 1 ? '' : 's'}.`, 'success');
      }
    } finally {
      busy();
    }
  }

  private async loadPdfBytes(name: string, bytes: Uint8Array): Promise<PageModel[]> {
    const pdf = await loadPdf(bytes, (reason) => promptPassword(name, reason === 'incorrect'));
    const src = this.sources.add(name, bytes, pdf);
    return Promise.all(
      Array.from({ length: pdf.numPages }, async (_, i): Promise<PageModel> => {
        const page = await this.sources.page(src.id, i);
        const [x0, y0, x1, y1] = page.view;
        return {
          id: uid('p'),
          source: { docId: src.id, pageIndex: i },
          box: { x0, y0, width: x1 - x0, height: y1 - y0 },
          rotation: normalizeRotation(page.rotate),
          annotations: [],
        };
      }),
    );
  }

  /** A new page showing an image, sized to the image (at most A4's long side). */
  private async imagePage(file: Blob): Promise<PageModel> {
    const asset = await this.assets.addFile(file);
    const scale = Math.min(0.75, PAGE_SIZES.a4.height / Math.max(asset.width, asset.height));
    const width = Math.max(1, asset.width * scale);
    const height = Math.max(1, asset.height * scale);
    const page = createBlankPage(width, height);
    const image: ImageAnnotation = { id: uid('a'), type: 'image', x: 0, y: 0, w: width, h: height, assetId: asset.id, rotation: 0, opacity: 1 };
    return { ...page, annotations: [image] };
  }

  private indexAfterCurrent(): number {
    const { pages } = this.store.doc;
    const i = pages.findIndex((p) => p.id === this.store.ui.currentPageId);
    return i < 0 ? pages.length : i + 1;
  }

  private baseName(): string {
    return (this.store.ui.fileName ?? 'document.pdf').replace(/\.pdf$/i, '');
  }

  async save() {
    const { pages } = this.store.doc;
    if (pages.length === 0) return;
    this.finishEditing();
    const fileName = `${this.baseName()}.pdf`;
    const bytes = await this.exportPages(pages, 'Saving…');
    if (!bytes) return;
    const saved = await saveFile(bytes, fileName, this.documentDir);
    if (saved) {
      if (saved.path) {
        // On the desktop the document now lives where it was saved.
        this.documentDir = dirName(saved.path);
        if (saved.name !== this.store.ui.fileName) this.store.updateUI({ fileName: saved.name });
      }
      this.store.markSaved();
      toast(saved.how === 'downloaded' ? `Downloaded “${saved.name}”.` : `Saved “${saved.name}”.`, 'success');
    }
  }

  async extractPages(pageIds: string[]) {
    const set = new Set(pageIds);
    const pages = this.store.doc.pages.filter((p) => set.has(p.id));
    if (pages.length === 0) return;
    this.finishEditing();
    const bytes = await this.exportPages(pages, 'Extracting pages…');
    if (!bytes) return;
    const name = `${this.baseName()} (${pages.length === 1 ? 'page' : 'pages'} ${pageRanges(this.store.doc.pages, set)}).pdf`;
    if (await saveFile(bytes, name, this.documentDir)) toast(`Saved ${pages.length} page${pages.length === 1 ? '' : 's'} as “${name}”.`, 'success');
  }

  private async exportPages(pages: PageModel[], label: string): Promise<Uint8Array | null> {
    const busy = this.busy(label);
    try {
      const result = await exportPdf({
        pages,
        getSourceBytes: (id) => this.sources.get(id).bytes,
        getAsset: (id) => this.assets.get(id),
        title: this.baseName(),
        ...createRasterizers(this.sources),
      });
      for (const w of result.warnings) toast(w, 'warning');
      return result.bytes;
    } catch (err) {
      console.error(err);
      toast(`Could not create the PDF: ${describeError(err)}`, 'error');
      return null;
    } finally {
      busy();
    }
  }

  // ---------------------------------------------------------------------------
  // Pages

  addBlankPage() {
    const { pages } = this.store.doc;
    const current = pages.find((p) => p.id === this.store.ui.currentPageId);
    const size = current ? displaySize(current) : PAGE_SIZES.a4;
    const page = createBlankPage(size.width, size.height);
    const index = this.indexAfterCurrent();
    this.store.commit((d) => insertPages(d, index, [page]), { currentPageId: page.id, selectedPageIds: [page.id] });
    requestAnimationFrame(() => this.viewer.scrollToPage(page.id));
  }

  rotatePages(pageIds: string[], delta: number) {
    if (pageIds.length === 0) return;
    this.finishEditing();
    this.store.commit((d) => rotatePages(d, pageIds, delta));
  }

  deletePages(pageIds: string[]) {
    if (pageIds.length === 0) return;
    if (pageIds.length >= this.store.doc.pages.length) {
      toast('A document needs at least one page.', 'warning');
      return;
    }
    this.finishEditing();
    const pages = this.store.doc.pages;
    const firstIndex = pages.findIndex((p) => pageIds.includes(p.id));
    const remaining = pages.filter((p) => !pageIds.includes(p.id));
    const next = remaining[Math.min(firstIndex, remaining.length - 1)];
    this.store.commit((d) => deletePages(d, pageIds), { selectedPageIds: [], currentPageId: next?.id ?? null });
    toast(`Deleted ${pageIds.length} page${pageIds.length === 1 ? '' : 's'}. Press ${modLabel}+Z to undo.`);
  }

  duplicatePages(pageIds: string[]) {
    if (pageIds.length === 0) return;
    this.finishEditing();
    const { doc, newIds } = duplicatePages(this.store.doc, pageIds);
    this.store.commit(() => doc, { selectedPageIds: newIds, currentPageId: newIds[0] });
  }

  // ---------------------------------------------------------------------------
  // Annotations

  private selectedAnnotations(): { page: PageModel; anns: Annotation[] } | null {
    const sel = this.store.ui.selection;
    if (!sel) return null;
    const page = this.store.doc.pages.find((p) => p.id === sel.pageId);
    if (!page) return null;
    const anns = page.annotations.filter((a) => sel.ids.includes(a.id));
    return anns.length ? { page, anns } : null;
  }

  deleteSelection() {
    const sel = this.store.ui.selection;
    if (!sel) return;
    this.textEditor.commit();
    this.store.commit((d) => removeAnnotations(d, sel.pageId, sel.ids), { selection: null });
  }

  duplicateSelection() {
    const s = this.selectedAnnotations();
    if (!s) return;
    this.textEditor.commit();
    const copies = s.anns.map((a) => translateAnnotation(cloneAnnotation(a), 10, 10));
    this.store.commit((d) => addAnnotations(d, s.page.id, copies), { selection: { pageId: s.page.id, ids: copies.map((a) => a.id) } });
  }

  restackSelection(where: 'front' | 'back') {
    const sel = this.store.ui.selection;
    if (sel) this.store.commit((d) => restackAnnotations(d, sel.pageId, sel.ids, where));
  }

  private nudgeSelection(dx: number, dy: number) {
    const sel = this.store.ui.selection;
    if (!sel) return;
    this.store.commit((d) => updateAnnotations(d, sel.pageId, sel.ids, (a) => translateAnnotation(a, dx, dy)));
  }

  private selectAll() {
    const id = this.store.ui.currentPageId;
    const page = this.store.doc.pages.find((p) => p.id === id);
    if (!page || page.annotations.length === 0) return;
    this.store.updateUI({ tool: 'select', selection: { pageId: page.id, ids: page.annotations.map((a) => a.id) } });
  }

  private toggleTextStyle(prop: 'bold' | 'italic') {
    const s = this.selectedAnnotations();
    if (!s || !s.anns.every((a) => a.type === 'text')) return;
    const value = !s.anns.every((a) => a.type === 'text' && a[prop]);
    const update = (d: typeof this.store.doc) =>
      updateAnnotations(d, s.page.id, s.anns.map((a) => a.id), (a) => (a.type === 'text' ? layoutTextAnnotation({ ...a, [prop]: value }, measureLine) : a));
    if (this.store.inTransient) this.store.transient(update);
    else this.store.commit(update);
  }

  /** Adds images to the current page, centred in the visible area, and selects them. */
  private addImageAnnotations(assets: LoadedAsset[], opts: { maxFraction?: number; maxWidth?: number; at?: { pageId: string; x: number; y: number } } = {}) {
    const view = opts.at ? this.viewer.view(opts.at.pageId) : this.viewer.currentView();
    if (!view || assets.length === 0) return;
    const { width: W, height: H } = view.size;
    const center = opts.at ?? this.viewer.visibleCenter(view);
    const frac = opts.maxFraction ?? 0.5;
    const anns: ImageAnnotation[] = assets.map((asset, i) => {
      const natural = { w: asset.width * 0.75, h: asset.height * 0.75 };
      const scale = Math.min(1, (W * frac) / natural.w, (H * frac) / natural.h, (opts.maxWidth ?? Infinity) / natural.w);
      const w = natural.w * scale;
      const hgt = natural.h * scale;
      const offset = i * 16;
      return {
        id: uid('a'),
        type: 'image',
        x: Math.max(0, Math.min(W - w, center.x - w / 2 + offset)),
        y: Math.max(0, Math.min(H - hgt, center.y - hgt / 2 + offset)),
        w,
        h: hgt,
        assetId: asset.id,
        rotation: 0,
        opacity: 1,
      };
    });
    this.finishEditing();
    this.store.commit((d) => addAnnotations(d, view.page.id, anns), {
      tool: 'select',
      selection: { pageId: view.page.id, ids: anns.map((a) => a.id) },
    });
  }

  async placeImages(files?: File[]) {
    if (this.store.doc.pages.length === 0) return;
    const picked = files ?? (await pickFiles('image/*', true));
    const assets: LoadedAsset[] = [];
    for (const file of picked) {
      try {
        assets.push(await this.assets.addFile(file));
      } catch (err) {
        toast(`Could not add “${(file as File).name ?? 'image'}”: ${describeError(err)}`, 'error');
      }
    }
    this.addImageAnnotations(assets);
  }

  async placeSignature() {
    if (this.store.doc.pages.length === 0) return;
    this.finishEditing();
    const blob = await openSignatureDialog();
    if (!blob) return;
    const asset = await this.assets.addFile(blob);
    this.addImageAnnotations([asset], { maxFraction: 0.4, maxWidth: 180 });
  }

  // ---------------------------------------------------------------------------
  // View

  setTool(tool: ToolId) {
    if (this.store.doc.pages.length === 0) return;
    this.finishEditing();
    this.store.updateUI((ui) => ({ tool, selection: tool === 'select' ? ui.selection : null }));
  }

  setZoom(zoom: number) {
    this.viewer.zoomTo(zoom);
  }

  zoomBy(factor: number) {
    this.viewer.zoomTo(this.store.ui.zoom * factor);
  }

  fit(mode: 'width' | 'page') {
    this.viewer.applyFit(mode);
  }

  scrollToPage(pageId: string) {
    this.viewer.scrollToPage(pageId);
  }

  undo() {
    this.interaction.cancel();
    this.textEditor.commit();
    this.store.undo();
  }

  redo() {
    this.interaction.cancel();
    this.textEditor.commit();
    this.store.redo();
  }

  private finishEditing() {
    this.interaction.cancel();
    this.textEditor.commit();
  }

  showShortcuts() {
    const rows: [string, string][] = [
      [`${modLabel}+O`, 'Open PDF'],
      [`${modLabel}+S`, 'Save / download'],
      [`${modLabel}+Z`, 'Undo'],
      [`${modLabel}+Shift+Z`, 'Redo'],
      [`${modLabel}+C / X / V`, 'Copy, cut, paste (also pastes images and text)'],
      [`${modLabel}+D`, 'Duplicate selection'],
      [`${modLabel}+A`, 'Select everything on the page'],
      ['Delete', 'Delete selection'],
      ['Arrow keys', 'Nudge selection (Shift: 10 pt)'],
      ['Enter', 'Edit selected text'],
      [`${modLabel}+B / I`, 'Bold / italic text'],
      ['Esc', 'Finish editing, clear selection, back to Select'],
      [`${modLabel}+ + / −`, 'Zoom in / out'],
      [`${modLabel}+0`, 'Zoom to 100%'],
      ['Space + drag', 'Pan'],
      ['Shift while drawing', 'Square / circle / 45° lines'],
      ...TOOLS.filter((t): t is Exclude<(typeof TOOLS)[number], 'sep'> => t !== 'sep').map((t): [string, string] => [t.key, t.label]),
      ['I', 'Insert image'],
      ['S', 'Add signature'],
    ];
    openDialog({
      title: 'Keyboard shortcuts',
      className: 'dialog-wide',
      body: h(
        'div',
        { className: 'shortcuts' },
        rows.map(([k, label]) => h('div', { className: 'shortcut' }, h('kbd', {}, k), h('span', {}, label))),
      ),
      actions: [{ label: 'Close', value: null, primary: true }],
      dismissValue: null,
    });
  }

  // ---------------------------------------------------------------------------
  // Input

  private installKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || document.querySelector('.dialog-backdrop')) return;
      const mod = primaryKey(e);
      const key = e.key.toLowerCase();
      const hasDoc = this.store.doc.pages.length > 0;

      // Shortcuts that also work while typing in a field.
      if (mod && key === 's') {
        e.preventDefault();
        void this.save();
        return;
      }
      if (mod && key === 'o') {
        e.preventDefault();
        void this.openFiles();
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (!hasDoc) return;

      if (mod) {
        if (key === 'z') {
          e.preventDefault();
          if (e.shiftKey) this.redo();
          else this.undo();
        } else if (key === 'y') {
          e.preventDefault();
          this.redo();
        } else if (key === 'd') {
          e.preventDefault();
          this.duplicateSelection();
        } else if (key === 'a') {
          e.preventDefault();
          this.selectAll();
        } else if (key === 'b' || key === 'i') {
          e.preventDefault();
          this.toggleTextStyle(key === 'b' ? 'bold' : 'italic');
        } else if (key === '=' || key === '+') {
          e.preventDefault();
          this.zoomBy(1.2);
        } else if (key === '-') {
          e.preventDefault();
          this.zoomBy(1 / 1.2);
        } else if (key === '0') {
          e.preventDefault();
          this.setZoom(1);
        }
        return;
      }
      if (e.altKey) return;

      const sel = this.store.ui.selection;
      switch (e.key) {
        case 'Escape':
          if (this.interaction.busy) this.interaction.cancel();
          else if (sel) this.store.updateUI({ selection: null });
          else if (this.store.ui.tool !== 'select') this.setTool('select');
          else if (this.store.ui.selectedPageIds.length) this.store.updateUI({ selectedPageIds: [] });
          return;
        case 'Delete':
        case 'Backspace':
          if (sel) {
            e.preventDefault();
            this.deleteSelection();
          }
          return;
        case 'Enter': {
          const s = this.selectedAnnotations();
          if (s && s.anns.length === 1 && s.anns[0].type === 'text') {
            e.preventDefault();
            this.textEditor.start(s.page.id, s.anns[0].id, { selectAll: true });
          }
          return;
        }
        case 'ArrowLeft':
        case 'ArrowRight':
        case 'ArrowUp':
        case 'ArrowDown': {
          if (!sel) return;
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          this.nudgeSelection(dx, dy);
          return;
        }
        case '?':
          this.showShortcuts();
          return;
      }
      if (e.shiftKey || e.key.length !== 1) return;
      const tool = TOOLS.find((t) => t !== 'sep' && t.key.toLowerCase() === key);
      if (tool && tool !== 'sep') {
        e.preventDefault();
        this.setTool(tool.id);
      } else if (key === 'i') {
        e.preventDefault();
        void this.placeImages();
      } else if (key === 's') {
        e.preventDefault();
        void this.placeSignature();
      }
    });
  }

  private installClipboard() {
    const copy = (e: ClipboardEvent, cut: boolean) => {
      if (isEditableTarget(e.target) || document.querySelector('.dialog-backdrop')) return;
      const s = this.selectedAnnotations();
      if (!s) return;
      e.preventDefault();
      this.clipboard = s.anns;
      this.clipboardPageId = s.page.id;
      this.pasteCount = 0;
      e.clipboardData?.setData('text/plain', CLIPBOARD_MARKER);
      if (cut) this.deleteSelection();
    };
    document.addEventListener('copy', (e) => copy(e, false));
    document.addEventListener('cut', (e) => copy(e, true));
    document.addEventListener('paste', (e) => {
      if (isEditableTarget(e.target) || document.querySelector('.dialog-backdrop') || this.store.doc.pages.length === 0) return;
      const data = e.clipboardData;
      const images = [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (images.length) {
        e.preventDefault();
        void this.placeImages(images);
        return;
      }
      const text = data?.getData('text/plain') ?? '';
      if (text === CLIPBOARD_MARKER && this.clipboard.length) {
        e.preventDefault();
        this.pasteAnnotations();
      } else if (text.trim()) {
        e.preventDefault();
        this.pasteText(text.trim());
      }
    });
  }

  private pasteAnnotations() {
    const view = this.viewer.currentView();
    if (!view) return;
    this.pasteCount++;
    const bounds = unionRects(this.clipboard.map(annotationBounds))!;
    const center = this.viewer.visibleCenter(view);
    // Paste slightly offset when staying on the same page; otherwise centre it in view.
    const sameSpot = this.clipboardPageId === view.page.id;
    const dx = sameSpot ? 10 * this.pasteCount : center.x - (bounds.x + bounds.w / 2);
    const dy = sameSpot ? 10 * this.pasteCount : center.y - (bounds.y + bounds.h / 2);
    const copies = this.clipboard.map((a) => translateAnnotation(cloneAnnotation(a), dx, dy));
    this.finishEditing();
    this.store.commit((d) => addAnnotations(d, view.page.id, copies), {
      tool: 'select',
      selection: { pageId: view.page.id, ids: copies.map((a) => a.id) },
    });
  }

  private pasteText(text: string) {
    const view = this.viewer.currentView();
    if (!view) return;
    const st = this.store.ui.styles.text;
    const center = this.viewer.visibleCenter(view);
    const ann = layoutTextAnnotation(
      { id: uid('a'), type: 'text', x: 0, y: 0, w: 0, h: 0, text, ...st, rotation: 0 },
      measureLine,
    );
    const placed = { ...ann, x: Math.max(0, center.x - ann.w / 2), y: Math.max(0, center.y - ann.h / 2) };
    this.finishEditing();
    this.store.commit((d) => addAnnotations(d, view.page.id, [placed]), {
      tool: 'select',
      selection: { pageId: view.page.id, ids: [placed.id] },
    });
  }

  private installDragAndDrop(root: HTMLElement) {
    const overlay = h('div', { className: 'drop-overlay' }, h('div', {}, 'Drop PDF or image files'));
    root.append(overlay);
    let depth = 0;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      depth++;
      overlay.classList.add('show');
    });
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.classList.remove('show');
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      overlay.classList.remove('show');
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      void this.handleDrop(files, e);
    });
  }

  private async handleDrop(files: File[], e: DragEvent) {
    if (this.store.doc.pages.length === 0) {
      await this.loadFiles(files, 'replace');
      return;
    }
    const onlyImages = files.every((f) => f.type.startsWith('image/'));
    // Images dropped onto a page are placed there; anything else adds pages.
    const pt = this.viewer.pointFromEvent({ clientX: e.clientX, clientY: e.clientY });
    if (onlyImages && pt) {
      const assets: LoadedAsset[] = [];
      for (const f of files) {
        try {
          assets.push(await this.assets.addFile(f));
        } catch (err) {
          toast(`Could not add “${f.name}”: ${describeError(err)}`, 'error');
        }
      }
      this.addImageAnnotations(assets, { at: { pageId: pt.view.page.id, x: pt.x, y: pt.y } });
      return;
    }
    await this.loadFiles(files, 'insert');
  }

  /** Shows a blocking progress overlay; returns a function that hides it. */
  private busy(label: string): () => void {
    this.busyEl?.remove();
    const el = h('div', { className: 'busy' }, h('div', { className: 'busy-card' }, h('span', { className: 'spinner' }), label));
    // Only show for operations that take a noticeable time.
    const timer = window.setTimeout(() => document.body.append(el), 150);
    this.busyEl = el;
    return () => {
      window.clearTimeout(timer);
      el.remove();
      if (this.busyEl === el) this.busyEl = null;
    };
  }
}

function isPdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'InvalidPDFException') return 'the file is not a valid PDF.';
    return err.message || err.name;
  }
  return String(err);
}

/** "1-3, 5" style description of which pages are in `set`. */
function pageRanges(pages: PageModel[], set: Set<string>): string {
  const nums = pages.map((p, i) => (set.has(p.id) ? i + 1 : 0)).filter(Boolean);
  const parts: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    parts.push(i === j ? String(nums[i]) : `${nums[i]}-${nums[j]}`);
    i = j;
  }
  return parts.join(', ');
}

/**
 * Saves with the File System Access API where available (a real "Save as"
 * dialog), falling back to a download. Returns null if the user cancelled.
 */
async function saveFile(
  bytes: Uint8Array,
  fileName: string,
  defaultDir: string | null,
): Promise<{ how: 'saved' | 'downloaded'; name: string; path?: string } | null> {
  if (desktop) {
    try {
      const result = await desktop.saveDialog(bytes, fileName, defaultDir);
      return result && { how: 'saved', ...result };
    } catch (err) {
      console.error(err);
      toast(`Could not save the file: ${describeError(err)}`, 'error');
      return null;
    }
  }
  const picker = (window as unknown as { showSaveFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (picker && window.self === window.top) {
    try {
      const handle = await picker({
        suggestedName: fileName,
        types: [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(bytes as unknown as ArrayBuffer);
      await writable.close();
      return { how: 'saved', name: handle.name };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      // Fall through to a regular download (e.g. permissions or sandboxing).
    }
  }
  await downloadBytes(bytes, fileName);
  return { how: 'downloaded', name: fileName };
}
