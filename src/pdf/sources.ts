import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { uid } from '../util/id';

export interface SourceDoc {
  id: string;
  name: string;
  /** Original file bytes (kept for export). */
  bytes: Uint8Array;
  pdf: PDFDocumentProxy;
}

/** Loaded source PDFs. Sources are immutable and live for the whole editing session. */
export class SourceRegistry {
  private docs = new Map<string, SourceDoc>();
  private pages = new Map<string, Promise<PDFPageProxy>>();
  private text = new Map<string, Promise<TextContent>>();

  add(name: string, bytes: Uint8Array, pdf: PDFDocumentProxy): SourceDoc {
    const doc = { id: uid('d'), name, bytes, pdf };
    this.docs.set(doc.id, doc);
    return doc;
  }

  get(id: string): SourceDoc {
    const doc = this.docs.get(id);
    if (!doc) throw new Error(`Unknown source document ${id}`);
    return doc;
  }

  page(docId: string, pageIndex: number): Promise<PDFPageProxy> {
    const key = `${docId}:${pageIndex}`;
    let page = this.pages.get(key);
    if (!page) {
      page = this.get(docId).pdf.getPage(pageIndex + 1);
      this.pages.set(key, page);
      page.catch(() => this.pages.delete(key));
    }
    return page;
  }

  textContent(docId: string, pageIndex: number): Promise<TextContent> {
    const key = `${docId}:${pageIndex}`;
    let text = this.text.get(key);
    if (!text) {
      text = this.page(docId, pageIndex).then((p) => p.getTextContent());
      this.text.set(key, text);
      text.catch(() => this.text.delete(key));
    }
    return text;
  }

  ids(): string[] {
    return [...this.docs.keys()];
  }

  /** Releases the given documents. */
  remove(ids: Iterable<string>) {
    for (const id of ids) {
      const doc = this.docs.get(id);
      if (!doc) continue;
      void doc.pdf.loadingTask.destroy();
      this.docs.delete(id);
      for (const key of [...this.pages.keys()]) if (key.startsWith(`${id}:`)) this.pages.delete(key);
      for (const key of [...this.text.keys()]) if (key.startsWith(`${id}:`)) this.text.delete(key);
    }
  }

  /** Releases all documents. */
  clear() {
    for (const doc of this.docs.values()) void doc.pdf.loadingTask.destroy();
    this.docs.clear();
    this.pages.clear();
    this.text.clear();
  }
}
