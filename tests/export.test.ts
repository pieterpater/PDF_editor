import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { createBlankPage } from '../src/model/document';
import { BASELINE_RATIO } from '../src/model/text';
import type { Annotation, PageModel, Rotation, TextAnnotation } from '../src/model/types';
import { exportPdf, type ExportInput } from '../src/pdf/export';

const require = createRequire(import.meta.url);
// pdf.js requires a trailing '/' (not '\\'), also on Windows.
const standardFontDataUrl = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts').replaceAll('\\', '/') + '/';

/** A source PDF whose pages each say "Page <label>". */
async function makeSource(labels: string[], opts: { rotation?: number; mediaBox?: [number, number, number, number] } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of labels) {
    const page = doc.addPage([300, 200]);
    if (opts.mediaBox) page.setMediaBox(...opts.mediaBox);
    const [x0, y0] = opts.mediaBox ?? [0, 0];
    page.drawText(`Page ${label}`, { x: x0 + 20, y: y0 + 100, size: 14, font });
    if (opts.rotation) page.setRotation(degrees(opts.rotation));
  }
  return doc.save();
}

function sourcePages(docId: string, count: number, opts: { rotation?: Rotation; box?: PageModel['box'] } = {}): PageModel[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${docId}-${i}`,
    source: { docId, pageIndex: i },
    box: opts.box ?? { x0: 0, y0: 0, width: 300, height: 200 },
    rotation: opts.rotation ?? 0,
    annotations: [],
  }));
}

async function run(pages: PageModel[], sources: Record<string, Uint8Array>, extra: Partial<ExportInput> = {}) {
  return exportPdf({
    pages,
    getSourceBytes: (id) => sources[id],
    getAsset: () => undefined,
    ...extra,
  });
}

interface PageText {
  str: string;
  /** Text matrix in the page's display space (pdf.js viewport, y down). */
  m: number[];
}

async function readText(bytes: Uint8Array): Promise<{ texts: PageText[][]; rotations: number[] }> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl, verbosity: 0 }).promise;
  const texts: PageText[][] = [];
  const rotations: number[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    rotations.push(page.rotate);
    texts.push(
      content.items
        .filter((it) => 'str' in it && it.str.trim())
        .map((it) => {
          const item = it as { str: string; transform: number[] };
          return { str: item.str, m: pdfjs.Util.transform(viewport.transform, item.transform) as number[] };
        }),
    );
  }
  await doc.loadingTask.destroy();
  return { texts, rotations };
}

function textAnnotation(x: number, y: number, text: string, fontSize = 12): TextAnnotation {
  return {
    id: `t-${text}`,
    type: 'text',
    x,
    y,
    w: text.length * fontSize * 0.5,
    h: fontSize * 1.2,
    text,
    fontFamily: 'helvetica',
    fontSize,
    bold: false,
    italic: false,
    color: '#ff0000',
    rotation: 0,
    opacity: 1,
  };
}

/** All decoded stream contents of a PDF, for checking what the file still contains. */
async function streamContents(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  let all = '';
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      try {
        all += Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1');
      } catch {
        // Images and other streams that cannot be decoded here.
      }
    }
  }
  return all;
}

const hex = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();

describe('exportPdf', () => {
  it('reorders, deletes, duplicates and inserts pages', async () => {
    const src = await makeSource(['A', 'B', 'C']);
    const [a, , c] = sourcePages('s', 3);
    const blank = createBlankPage(300, 200);
    const pages = [c, a, blank, { ...a, id: 'a-copy' }];
    const result = await run(pages, { s: src });
    const { texts } = await readText(result.bytes);
    expect(texts.map((t) => t.map((i) => i.str).join(' '))).toEqual(['Page C', 'Page A', '', 'Page A']);
    expect(result.warnings).toEqual([]);
  });

  it('does not keep the content of deleted pages in the file', async () => {
    const src = await makeSource(['Keep', 'Secret']);
    const [keep] = sourcePages('s', 2);
    const result = await run([keep], { s: src });
    const contents = await streamContents(result.bytes);
    expect(contents).toContain(hex('Page Keep'));
    expect(contents).not.toContain(hex('Page Secret'));
  });

  it('merges pages from several documents', async () => {
    const one = await makeSource(['1']);
    const two = await makeSource(['2', '3']);
    const pages = [...sourcePages('two', 2), ...sourcePages('one', 1)];
    const { texts } = await readText((await run(pages, { one, two })).bytes);
    expect(texts.map((t) => t[0]?.str)).toEqual(['Page 2', 'Page 3', 'Page 1']);
  });

  for (const rotation of [0, 90, 180, 270] as Rotation[]) {
    it(`places text where it was shown on a page rotated ${rotation}°`, async () => {
      // The source page carries its own /Rotate, as many scanned PDFs do.
      const src = await makeSource(['X'], { rotation });
      const [page] = sourcePages('s', 1, { rotation });
      const ann = textAnnotation(40, 60, 'Hello');
      const result = await run([{ ...page, annotations: [ann] }], { s: src });
      const { texts, rotations } = await readText(result.bytes);
      expect(rotations[0]).toBe(rotation);
      const hello = texts[0].find((t) => t.str === 'Hello');
      expect(hello).toBeDefined();
      // Upright, left-to-right on screen at the annotation's baseline.
      expect(hello!.m[0]).toBeCloseTo(12, 1);
      expect(hello!.m[1]).toBeCloseTo(0, 1);
      expect(hello!.m[4]).toBeCloseTo(40, 1);
      expect(hello!.m[5]).toBeCloseTo(60 + 12 * BASELINE_RATIO.helvetica, 1);
    });
  }

  it('applies user rotation on top of the page rotation', async () => {
    const src = await makeSource(['X'], { rotation: 90 });
    const [page] = sourcePages('s', 1, { rotation: 180 });
    const result = await run([page], { s: src });
    expect((await readText(result.bytes)).rotations).toEqual([180]);
  });

  it('handles page boxes that do not start at the origin', async () => {
    const src = await makeSource(['X'], { mediaBox: [50, 70, 300, 200] });
    const [page] = sourcePages('s', 1, { box: { x0: 50, y0: 70, width: 300, height: 200 } });
    const result = await run([{ ...page, annotations: [textAnnotation(10, 20, 'Offset')] }], { s: src });
    const t = (await readText(result.bytes)).texts[0].find((i) => i.str === 'Offset')!;
    expect(t.m[4]).toBeCloseTo(10, 1);
    expect(t.m[5]).toBeCloseTo(20 + 12 * BASELINE_RATIO.helvetica, 1);
  });

  it('draws shapes, lines and ink as vector content', async () => {
    const src = await makeSource(['X']);
    const [page] = sourcePages('s', 1);
    const annotations: Annotation[] = [
      { id: 'r', type: 'rect', x: 10, y: 10, w: 50, h: 30, stroke: '#0000ff', fill: '#00ff00', strokeWidth: 2, opacity: 0.5 },
      { id: 'e', type: 'ellipse', x: 100, y: 10, w: 50, h: 30, stroke: '#0000ff', fill: null, strokeWidth: 2, opacity: 1 },
      { id: 'l', type: 'arrow', x1: 10, y1: 100, x2: 80, y2: 150, stroke: '#ff0000', strokeWidth: 3, opacity: 1 },
      { id: 'i', type: 'ink', points: [200, 100, 210, 110, 220, 105, 230, 120], stroke: '#000000', strokeWidth: 2, opacity: 1 },
      { id: 'h', type: 'highlight', x: 10, y: 160, w: 100, h: 20, color: '#ffff00', opacity: 0.4 },
      { id: 'w', type: 'whiteout', x: 200, y: 160, w: 60, h: 20, color: '#ffffff', opacity: 1 },
    ];
    const result = await run([{ ...page, annotations }], { s: src });
    const doc = await PDFDocument.load(result.bytes);
    expect(doc.getPageCount()).toBe(1);
    const contents = await streamContents(result.bytes);
    // Fill + stroke of the rectangle, curves for the ellipse/ink, and the multiply blend for the highlight.
    expect(contents).toMatch(/\bB\b/);
    expect(contents).toMatch(/\bc\b/);
    const gsDicts = doc.getPages()[0].node.Resources()!.lookup(PDFName.of('ExtGState'));
    expect(String(gsDicts)).toContain('/Multiply');
  });

  it('replaces characters outside the standard fonts and warns', async () => {
    const src = await makeSource(['X']);
    const [page] = sourcePages('s', 1);
    const result = await run([{ ...page, annotations: [textAnnotation(10, 10, 'Привет')] }], { s: src });
    expect(result.warnings.join(' ')).toMatch(/not supported/);
  });

  it('rasterises text with unsupported characters when a rasteriser is provided', async () => {
    const src = await makeSource(['X']);
    const [page] = sourcePages('s', 1);
    const png = await tinyPng();
    let calls = 0;
    const result = await run([{ ...page, annotations: [textAnnotation(10, 10, '你好')] }], { s: src }, {
      rasterizeText: async () => {
        calls++;
        return { bytes: png, mime: 'image/png' };
      },
    });
    expect(calls).toBe(1);
    expect(result.warnings.join(' ')).toMatch(/saved as an image/);
  });

  it('rasterises redacted pages so the covered text is gone', async () => {
    const src = await makeSource(['Public', 'Confidential']);
    const [p1, p2] = sourcePages('s', 2);
    const png = await tinyPng();
    const redacted = { ...p2, annotations: [{ id: 'x', type: 'redact', x: 0, y: 0, w: 300, h: 200, opacity: 1 } as Annotation] };
    let rasterised: string[] = [];
    const result = await run([p1, redacted], { s: src }, {
      rasterizePage: async (page) => {
        rasterised.push(page.id);
        return { bytes: png, mime: 'image/png' };
      },
    });
    expect(rasterised).toEqual([p2.id]);
    const { texts } = await readText(result.bytes);
    expect(texts[0].map((t) => t.str)).toEqual(['Page Public']);
    expect(texts[1]).toEqual([]);
    expect(await streamContents(result.bytes)).not.toContain(hex('Page Confidential'));
    rasterised = [];
  });

  it('keeps form fields and drops the ones on deleted pages', async () => {
    const doc = await PDFDocument.create();
    const form = doc.getForm();
    for (const name of ['first', 'second']) {
      const page = doc.addPage([300, 200]);
      const field = form.createTextField(name);
      field.setText(`value ${name}`);
      field.addToPage(page, { x: 20, y: 20, width: 150, height: 24 });
    }
    const src = await doc.save();
    const [p1] = sourcePages('s', 2);
    const result = await run([p1], { s: src });
    const out = await PDFDocument.load(result.bytes);
    const names = out.getForm().getFields().map((f) => f.getName());
    expect(names).toEqual(['first']);
    expect(out.getForm().getTextField('first').getText()).toBe('value first');
  });

  it('creates a document from blank pages only', async () => {
    const page = { ...createBlankPage(200, 100), annotations: [textAnnotation(10, 10, 'Blank')] };
    const result = await run([page], {}, { title: 'My doc' });
    const out = await PDFDocument.load(result.bytes);
    expect(out.getPageCount()).toBe(1);
    expect(out.getTitle()).toBe('My doc');
    const { texts } = await readText(result.bytes);
    expect(texts[0][0].str).toBe('Blank');
  });
});

/** A 1x1 PNG made with pdf-lib-free code: the smallest valid image. */
async function tinyPng(): Promise<Uint8Array> {
  return Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
}

describe('exportPdf with protected sources', () => {
  it('falls back to page images for encrypted PDFs', async () => {
    // pdf-lib cannot write encryption, so mark a document as encrypted by hand.
    const doc = await PDFDocument.create();
    doc.addPage([200, 100]);
    doc.context.trailerInfo.Encrypt = doc.context.obj({ Filter: 'Standard', V: 2, R: 3 });
    const src = await doc.save();
    const png = await tinyPng();
    const result = await run(sourcePages('s', 1, { box: { x0: 0, y0: 0, width: 200, height: 100 } }), { s: src }, {
      rasterizePage: async () => ({ bytes: png, mime: 'image/png' }),
    });
    expect(result.warnings.join(' ')).toMatch(/password-protected/);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });
});
