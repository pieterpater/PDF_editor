import { GlobalWorkerOptions, PasswordResponses, getDocument, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Absolute URL of the pdf.js runtime assets (see the `pdfjs-assets` Vite plugin). */
const assetBase = new URL(`${import.meta.env.BASE_URL}pdfjs/`, document.baseURI).href;

export type PasswordPrompt = (reason: 'required' | 'incorrect') => Promise<string | null>;

export class PasswordCancelledError extends Error {
  constructor() {
    super('Password entry was cancelled');
    this.name = 'PasswordCancelledError';
  }
}

/** Opens a PDF with pdf.js. The bytes are copied, so the caller keeps ownership of `bytes`. */
export function loadPdf(bytes: Uint8Array, askPassword: PasswordPrompt): Promise<PDFDocumentProxy> {
  const task = getDocument({
    data: bytes.slice(),
    cMapUrl: `${assetBase}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assetBase}standard_fonts/`,
    wasmUrl: `${assetBase}wasm/`,
    iccUrl: `${assetBase}iccs/`,
  });
  let cancelled = false;
  task.onPassword = (update: (password: string) => void, reason: number) => {
    askPassword(reason === PasswordResponses.INCORRECT_PASSWORD ? 'incorrect' : 'required').then((password) => {
      if (password === null) {
        cancelled = true;
        void task.destroy();
      } else {
        update(password);
      }
    });
  };
  return task.promise.catch((err: unknown) => {
    throw cancelled ? new PasswordCancelledError() : err;
  });
}
