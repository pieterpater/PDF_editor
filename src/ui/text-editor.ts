/** In-place editing of text annotations with a positioned <textarea>. */
import { removeAnnotations, updateAnnotations } from '../model/document';
import { BASELINE_RATIO, LINE_HEIGHT, cssFont, layoutTextAnnotation, textContentBox } from '../model/text';
import type { TextAnnotation } from '../model/types';
import { h } from '../util/dom';
import type { EditorContext } from './context';
import { cssBaselineRatio, measureLine } from './text-measure';
import type { Viewer } from './viewer';

interface Session {
  pageId: string;
  id: string;
  /** Annotation created for this edit (discarded again if left empty). */
  isNew: boolean;
  /** Other changes were made alongside (e.g. the cover-up of "Edit text"); keep them even if the text is emptied. */
  keepSiblings: boolean;
  /** Original text of an "Edit text" conversion: committing it unchanged undoes the conversion. */
  revertIfUnchanged: string | null;
  textarea: HTMLTextAreaElement;
  unsubscribe: () => void;
}

export class TextEditor {
  private session: Session | null = null;

  constructor(
    private ctx: EditorContext,
    private viewer: Viewer,
  ) {}

  get active(): boolean {
    return this.session !== null;
  }

  /**
   * Starts editing a text annotation that already exists in the document.
   * Changes made since the last history step (such as adding the annotation)
   * and the typing are recorded together as one undo step.
   */
  start(
    pageId: string,
    id: string,
    opts: { isNew?: boolean; keepSiblings?: boolean; selectAll?: boolean; revertIfUnchanged?: string } = {},
  ) {
    this.commit();
    const { store } = this.ctx;
    const ann = this.annotation(pageId, id);
    const view = this.viewer.view(pageId);
    if (!ann || !view) return;

    if (!store.inTransient) store.transient((d) => d);
    store.updateUI({ editingId: id, selection: { pageId, ids: [id] } });

    const textarea = h('textarea', {
      className: 'text-editor',
      spellcheck: 'true',
      autocomplete: 'off',
      'aria-label': 'Text',
      wrap: 'off',
    });
    textarea.value = ann.text;
    view.el.append(textarea);

    const session: Session = {
      pageId,
      id,
      isNew: !!opts.isNew,
      keepSiblings: !!opts.keepSiblings,
      revertIfUnchanged: opts.revertIfUnchanged ?? null,
      textarea,
      unsubscribe: store.subscribe((state, prev) => {
        if (state.doc !== prev.doc || state.ui.zoom !== prev.ui.zoom) this.position();
        if (state.ui.editingId !== id && this.session === session) this.commit();
      }),
    };
    this.session = session;

    textarea.addEventListener('input', () => {
      store.transient((d) =>
        updateAnnotations(d, pageId, [id], (a) => (a.type === 'text' ? layoutTextAnnotation({ ...a, text: textarea.value }, measureLine) : a)),
      );
    });
    textarea.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        this.commit();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'b' || e.key === 'i')) {
        e.preventDefault();
        const prop = e.key === 'b' ? 'bold' : 'italic';
        store.transient((d) =>
          updateAnnotations(d, pageId, [id], (a) => (a.type === 'text' ? layoutTextAnnotation({ ...a, [prop]: !a[prop] }, measureLine) : a)),
        );
      } else if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        // Let the global "save" shortcut run after finishing the edit.
        this.commit();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: e.ctrlKey, metaKey: e.metaKey }));
        e.preventDefault();
      }
    });
    textarea.addEventListener('blur', () => {
      if (this.session === session) this.commit();
    });
    textarea.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.position();
    this.viewer.revealRect(pageId, ann.x, ann.y, ann.w, ann.h);
    textarea.focus({ preventScroll: true });
    if (opts.selectAll) textarea.select();
    else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  private annotation(pageId: string, id: string): TextAnnotation | undefined {
    const page = this.ctx.store.doc.pages.find((p) => p.id === pageId);
    const ann = page?.annotations.find((a) => a.id === id);
    return ann?.type === 'text' ? ann : undefined;
  }

  /** Places the textarea exactly over the text it edits. */
  private position() {
    const session = this.session;
    if (!session) return;
    const ann = this.annotation(session.pageId, session.id);
    const view = this.viewer.view(session.pageId);
    if (!ann || !view) return;
    if (session.textarea.parentElement !== view.el) view.el.append(session.textarea);
    const z = view.zoom;
    const { width, height } = textContentBox(ann);
    // Shift so the browser's baseline lands where the renderer draws it.
    const offset = (BASELINE_RATIO[ann.fontFamily] - cssBaselineRatio(ann)) * ann.fontSize;
    const cx = ann.x + ann.w / 2;
    const cy = ann.y + ann.h / 2;
    const st = session.textarea.style;
    st.left = `${(cx - width / 2) * z}px`;
    st.top = `${(cy - height / 2 + offset) * z}px`;
    st.width = `${(width + ann.fontSize) * z}px`;
    st.height = `${height * z}px`;
    st.font = cssFont(ann, ann.fontSize * z);
    st.lineHeight = String(LINE_HEIGHT);
    st.color = ann.color;
    st.opacity = String(ann.opacity);
    st.transformOrigin = `${(width / 2) * z}px ${(height / 2 - offset) * z}px`;
    st.transform = ann.rotation ? `rotate(${ann.rotation}deg)` : '';
  }

  /** Finishes editing; an empty text box is removed. */
  commit() {
    const session = this.session;
    if (!session) return;
    this.session = null;
    session.unsubscribe();
    session.textarea.remove();

    const { store } = this.ctx;
    const ann = this.annotation(session.pageId, session.id);
    const empty = !ann || ann.text.trim() === '';
    if (ann && session.revertIfUnchanged !== null && ann.text === session.revertIfUnchanged) {
      store.endTransient(false, { editingId: null, selection: null });
    } else if (empty) {
      const base = store.transientBase;
      const createdInThisEdit = base && !base.pages.some((p) => p.annotations.some((a) => a.id === session.id));
      if (session.isNew && createdInThisEdit && !session.keepSiblings) {
        store.endTransient(false, { editingId: null, selection: null });
      } else {
        store.transient((d) => removeAnnotations(d, session.pageId, [session.id]));
        store.endTransient(true, { editingId: null, selection: null });
      }
    } else {
      store.endTransient(true, { editingId: null, selection: { pageId: session.pageId, ids: [session.id] } });
    }
  }
}
