/**
 * Builds the output PDF from the document model using pdf-lib.
 *
 * Strategy: the first source PDF used by the document becomes the base of the
 * output, so document-level structure (metadata, form fields, outlines, named
 * destinations...) survives. Its pages are reused in place; pages from other
 * PDFs, and repeated uses of the same page, are copied in. Annotations are then
 * drawn into the page content streams as regular vector content.
 *
 * Pages containing redactions — and pages whose source pdf-lib cannot parse
 * (e.g. encrypted files) — are replaced with a rasterised image of the page, so
 * redacted content is really removed rather than just covered.
 */
import {
  BlendMode,
  EncryptedPDFError,
  LineCapStyle,
  LineJoinStyle,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFPage,
  PDFRef,
  PDFStream,
  StandardFonts,
  concatTransformationMatrix,
  degrees,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setLineJoin,
  type Color,
  type PDFFont,
  type PDFImage,
} from 'pdf-lib';
import {
  arrowPath,
  contentToDisplayMatrix,
  applyMatrix,
  displaySize,
  displayToUserMatrix,
  inkPath,
  linePath,
} from '../model/geometry';
import { BASELINE_RATIO, LINE_HEIGHT, textContentBox, textLines } from '../model/text';
import type { Annotation, FontFamily, ImageAsset, PageModel, Rect, TextAnnotation } from '../model/types';

export interface RasterImage {
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
}

export interface ExportInput {
  pages: PageModel[];
  /** Bytes of a loaded source PDF. */
  getSourceBytes(docId: string): Uint8Array;
  getAsset(assetId: string): ImageAsset | undefined;
  /**
   * Renders the page as displayed (rotation applied, without annotations) with
   * the given rectangles painted solid black. Needed for redactions and for
   * sources pdf-lib cannot parse.
   */
  rasterizePage?(page: PageModel, redactions: Rect[]): Promise<RasterImage>;
  /** Renders a text annotation to an image, for text the standard fonts cannot encode. */
  rasterizeText?(annotation: TextAnnotation): Promise<RasterImage>;
  /** Fallback title when the output has none. */
  title?: string;
}

export interface ExportResult {
  bytes: Uint8Array;
  warnings: string[];
}

type PagePlan =
  | { kind: 'reuse'; index: number }
  | { kind: 'copy'; docId: string; index: number }
  | { kind: 'blank' }
  | { kind: 'raster' };

const STANDARD_FONTS: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  // [regular, bold, italic, bold-italic]
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export function hexToRgb(hex: string): Color {
  let h = hex.replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = Number.parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return rgb(0, 0, 0);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export async function exportPdf(input: ExportInput): Promise<ExportResult> {
  const warnings = new Set<string>();
  const { pages } = input;

  // 1. Load every source that has pages which are not going to be rasterised.
  const loaded = new Map<string, PDFDocument>();
  const unparsable = new Set<string>();
  const needsRaster = (p: PageModel) =>
    p.annotations.some((a) => a.type === 'redact') || (p.source !== null && unparsable.has(p.source.docId));

  for (const page of pages) {
    if (!page.source || loaded.has(page.source.docId) || unparsable.has(page.source.docId)) continue;
    if (page.annotations.some((a) => a.type === 'redact')) continue;
    try {
      loaded.set(
        page.source.docId,
        await PDFDocument.load(input.getSourceBytes(page.source.docId), { updateMetadata: false }),
      );
    } catch (err) {
      unparsable.add(page.source.docId);
      warnings.add(
        isEncryptionError(err)
          ? 'Pages from a password-protected PDF were saved as images (their text can no longer be selected).'
          : 'A PDF could not be processed directly: its pages were saved as images.',
      );
    }
  }

  // 2. The first loaded source in page order becomes the output document.
  const baseId = pages.find((p) => p.source && loaded.has(p.source.docId) && !needsRaster(p))?.source?.docId;
  const out = baseId ? loaded.get(baseId)! : await PDFDocument.create();
  const basePages = baseId ? out.getPages() : [];
  for (const p of basePages) inlineInheritedAttributes(p);

  // 3. Decide where each output page comes from.
  const usedBase = new Set<number>();
  const plans: PagePlan[] = pages.map((page) => {
    if (needsRaster(page)) return { kind: 'raster' };
    if (!page.source) return { kind: 'blank' };
    const { docId, pageIndex } = page.source;
    if (docId === baseId && !usedBase.has(pageIndex)) {
      usedBase.add(pageIndex);
      return { kind: 'reuse', index: pageIndex };
    }
    return { kind: 'copy', docId, index: pageIndex };
  });

  // 4. Copy pages, one batch per source so shared resources (fonts, images) are copied once.
  const copied = new Map<number, PDFPage>();
  const copyGroups = new Map<string, number[]>();
  plans.forEach((plan, i) => {
    if (plan.kind !== 'copy') return;
    const list = copyGroups.get(plan.docId) ?? [];
    list.push(i);
    copyGroups.set(plan.docId, list);
  });
  for (const [docId, planIndices] of copyGroups) {
    const src = loaded.get(docId)!;
    const result = await out.copyPages(
      src,
      planIndices.map((i) => (plans[i] as { index: number }).index),
    );
    planIndices.forEach((planIndex, k) => copied.set(planIndex, result[k]));
  }

  const finalPages: PDFPage[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const plan = plans[i];
    let pdfPage: PDFPage;
    switch (plan.kind) {
      case 'reuse':
        pdfPage = basePages[plan.index];
        break;
      case 'copy':
        pdfPage = copied.get(i)!;
        break;
      case 'blank':
        pdfPage = PDFPage.create(out);
        pdfPage.setMediaBox(page.box.x0, page.box.y0, page.box.width, page.box.height);
        break;
      case 'raster': {
        if (!input.rasterizePage) throw new Error('Rasterisation is required to export this document.');
        const { width, height } = displaySize(page);
        const redactions = page.annotations.filter((a) => a.type === 'redact') as Rect[];
        const raster = await input.rasterizePage(page, redactions);
        const image = raster.mime === 'image/png' ? await out.embedPng(raster.bytes) : await out.embedJpg(raster.bytes);
        pdfPage = PDFPage.create(out);
        pdfPage.setMediaBox(0, 0, width, height);
        pdfPage.drawImage(image, { x: 0, y: 0, width, height });
        break;
      }
    }
    finalPages.push(pdfPage);
  }

  // 5. Rebuild the page tree in the new order.
  for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  finalPages.forEach((p, i) => out.insertPage(i, p));

  // 6. Make sure removed pages don't leak their content through stale references.
  const removedRefs = new Set<PDFRef>();
  basePages.forEach((p, i) => {
    if (!usedBase.has(i)) removedRefs.add(p.ref);
  });
  if (removedRefs.size > 0) scrubRemovedPages(out, removedRefs);

  // 7. Draw annotations.
  const painter = new AnnotationPainter(out, input, warnings);
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pdfPage = finalPages[i];
    if (plans[i].kind === 'raster') {
      const { width, height } = displaySize(page);
      await painter.paint(pdfPage, { box: { x0: 0, y0: 0, width, height }, rotation: 0 }, page.annotations);
    } else {
      pdfPage.setRotation(degrees(page.rotation));
      await painter.paint(pdfPage, page, page.annotations);
    }
  }

  // 8. Metadata and output.
  if (!out.getTitle() && input.title) out.setTitle(input.title);
  out.setModificationDate(new Date());
  out.setProducer('PDF Editor (pdf-lib)');
  await out.flush();
  removeUnreachableObjects(out);
  const bytes = await out.save({ useObjectStreams: true, updateFieldAppearances: false });
  return { bytes, warnings: [...warnings] };
}

// ---------------------------------------------------------------------------

class AnnotationPainter {
  private fonts = new Map<string, Promise<{ font: PDFFont; charset: Set<number> }>>();
  private images = new Map<string, Promise<PDFImage>>();

  constructor(
    private doc: PDFDocument,
    private input: ExportInput,
    private warnings: Set<string>,
  ) {}

  async paint(pdfPage: PDFPage, page: Pick<PageModel, 'box' | 'rotation'>, annotations: Annotation[]): Promise<void> {
    if (annotations.length === 0) return;
    const H = displaySize(page).height;
    pdfPage.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(...displayToUserMatrix(page)),
      setLineJoin(LineJoinStyle.Round),
    );
    for (const a of annotations) await this.paintOne(pdfPage, a, H);
    pdfPage.pushOperators(popGraphicsState());
  }

  /** Coordinates below are display space with y up: (x, H - y). */
  private async paintOne(pdfPage: PDFPage, a: Annotation, H: number): Promise<void> {
    const opacity = clamp01(a.opacity);
    switch (a.type) {
      case 'text':
        await this.paintText(pdfPage, a, H);
        return;
      case 'rect':
        if (!a.fill && !a.stroke) return;
        pdfPage.drawRectangle({
          x: a.x,
          y: H - a.y - a.h,
          width: a.w,
          height: a.h,
          color: a.fill ? hexToRgb(a.fill) : undefined,
          borderColor: a.stroke ? hexToRgb(a.stroke) : undefined,
          borderWidth: a.stroke ? a.strokeWidth : 0,
          opacity,
          borderOpacity: opacity,
        });
        return;
      case 'ellipse':
        if (!a.fill && !a.stroke) return;
        pdfPage.drawEllipse({
          x: a.x + a.w / 2,
          y: H - (a.y + a.h / 2),
          xScale: a.w / 2,
          yScale: a.h / 2,
          color: a.fill ? hexToRgb(a.fill) : undefined,
          borderColor: a.stroke ? hexToRgb(a.stroke) : undefined,
          borderWidth: a.stroke ? a.strokeWidth : 0,
          opacity,
          borderOpacity: opacity,
        });
        return;
      case 'line':
      case 'arrow':
      case 'ink': {
        const path =
          a.type === 'ink'
            ? inkPath(a.points)
            : a.type === 'arrow'
              ? arrowPath(a.x1, a.y1, a.x2, a.y2, a.strokeWidth)
              : linePath(a.x1, a.y1, a.x2, a.y2);
        if (!path) return;
        // drawSvgPath flips y around (x, y), so SVG paths in display space map directly.
        pdfPage.drawSvgPath(path, {
          x: 0,
          y: H,
          borderColor: hexToRgb(a.stroke),
          borderWidth: a.strokeWidth,
          borderLineCap: LineCapStyle.Round,
          borderOpacity: opacity,
        });
        return;
      }
      case 'highlight':
        pdfPage.drawRectangle({
          x: a.x,
          y: H - a.y - a.h,
          width: a.w,
          height: a.h,
          color: hexToRgb(a.color),
          opacity,
          blendMode: BlendMode.Multiply,
        });
        return;
      case 'whiteout':
        pdfPage.drawRectangle({ x: a.x, y: H - a.y - a.h, width: a.w, height: a.h, color: hexToRgb(a.color), opacity });
        return;
      case 'redact':
        pdfPage.drawRectangle({ x: a.x, y: H - a.y - a.h, width: a.w, height: a.h, color: rgb(0, 0, 0) });
        return;
      case 'image': {
        const asset = this.input.getAsset(a.assetId);
        if (!asset) return;
        const image = await this.image(asset);
        this.drawRotatedImage(pdfPage, image, a, a.rotation, opacity, H);
        return;
      }
    }
  }

  private drawRotatedImage(pdfPage: PDFPage, image: PDFImage, r: Rect, rotation: TextAnnotation['rotation'], opacity: number, H: number) {
    const sideways = rotation % 180 !== 0;
    const cw = sideways ? r.h : r.w;
    const ch = sideways ? r.w : r.h;
    // pdf-lib positions images by their bottom-left corner and rotates around it.
    const m = contentToDisplayMatrix(r, rotation, cw, ch);
    const origin = applyMatrix(m, 0, ch);
    pdfPage.drawImage(image, {
      x: origin.x,
      y: H - origin.y,
      width: cw,
      height: ch,
      rotate: degrees(-rotation),
      opacity,
    });
  }

  private async paintText(pdfPage: PDFPage, a: TextAnnotation, H: number) {
    const text = a.text.replace(/\t/g, '    ');
    if (!text.trim()) return;
    const { font, charset } = await this.font(a.fontFamily, a.bold, a.italic);
    const encodable = [...text].every((ch) => ch === '\n' || ch === '\r' || charset.has(ch.codePointAt(0)!));

    if (!encodable) {
      if (this.input.rasterizeText) {
        const raster = await this.input.rasterizeText(a);
        const image = raster.mime === 'image/png' ? await this.doc.embedPng(raster.bytes) : await this.doc.embedJpg(raster.bytes);
        this.drawRotatedImage(pdfPage, image, a, a.rotation, clamp01(a.opacity), H);
        this.warnings.add('Some text uses characters outside the standard PDF fonts and was saved as an image.');
        return;
      }
      this.warnings.add('Some characters are not supported by the standard PDF fonts and were replaced.');
    }

    const { width: cw, height: ch } = textContentBox(a);
    const m = contentToDisplayMatrix(a, a.rotation, cw, ch);
    const lineHeight = a.fontSize * LINE_HEIGHT;
    const baseline = a.fontSize * BASELINE_RATIO[a.fontFamily];
    const color = hexToRgb(a.color);
    textLines(text).forEach((line, i) => {
      const safe = encodable ? line : [...line].map((c) => (charset.has(c.codePointAt(0)!) ? c : '?')).join('');
      if (!safe) return;
      const origin = applyMatrix(m, 0, i * lineHeight + baseline);
      pdfPage.drawText(safe, {
        x: origin.x,
        y: H - origin.y,
        size: a.fontSize,
        font,
        color,
        opacity: clamp01(a.opacity),
        rotate: degrees(-a.rotation),
      });
    });
  }

  private font(family: FontFamily, bold: boolean, italic: boolean) {
    const name = STANDARD_FONTS[family][(bold ? 1 : 0) + (italic ? 2 : 0)];
    let entry = this.fonts.get(name);
    if (!entry) {
      entry = this.doc.embedFont(name).then((font) => ({ font, charset: new Set(font.getCharacterSet()) }));
      this.fonts.set(name, entry);
    }
    return entry;
  }

  private image(asset: ImageAsset): Promise<PDFImage> {
    let entry = this.images.get(asset.id);
    if (!entry) {
      entry = asset.mime === 'image/png' ? this.doc.embedPng(asset.bytes) : this.doc.embedJpg(asset.bytes);
      this.images.set(asset.id, entry);
    }
    return entry;
  }
}

/** pdf-lib's EncryptedPDFError does not survive `instanceof` checks, so also match its message. */
function isEncryptionError(err: unknown): boolean {
  return err instanceof EncryptedPDFError || (err instanceof Error && /is encrypted/i.test(err.message));
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
}

/**
 * Copies attributes a page inherits from its ancestors in the page tree onto
 * the page itself, so they survive the page being moved in the tree.
 */
function inlineInheritedAttributes(page: PDFPage) {
  const node = page.node;
  for (const key of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
    const name = PDFName.of(key);
    if (node.get(name)) continue;
    const inherited = node.getInheritableAttribute(name);
    if (inherited) node.set(name, inherited);
  }
}

/**
 * Empties pages that were deleted from the document and drops form fields
 * whose widgets lived on them, so their content is not carried along in the
 * output through outline or form references.
 */
function scrubRemovedPages(doc: PDFDocument, removed: Set<PDFRef>) {
  const ctx = doc.context;
  for (const ref of removed) {
    const dict = ctx.lookup(ref);
    if (!(dict instanceof PDFDict)) continue;
    for (const key of ['Contents', 'Annots', 'Resources', 'Thumb', 'B', 'StructParents', 'PieceInfo', 'Metadata']) {
      dict.delete(PDFName.of(key));
    }
  }

  const acroForm = doc.catalog.getAcroForm();
  if (!acroForm) return;
  const isOnRemovedPage = (d: PDFDict) => {
    const p = d.get(PDFName.of('P'));
    return p instanceof PDFRef && removed.has(p);
  };
  const prune = (kids: PDFArray) => {
    for (let i = kids.size() - 1; i >= 0; i--) {
      const kid = kids.lookup(i);
      if (!(kid instanceof PDFDict)) continue;
      const sub = kid.lookup(PDFName.of('Kids'));
      if (sub instanceof PDFArray) {
        prune(sub);
        if (sub.size() === 0) kids.remove(i);
      } else if (isOnRemovedPage(kid)) {
        kids.remove(i);
      }
    }
  };
  const fields = acroForm.dict.lookup(PDFName.of('Fields'));
  if (fields instanceof PDFArray) prune(fields);
}

/**
 * pdf-lib writes every object in its context, including ones that are no
 * longer referenced (e.g. deleted pages). Drop everything not reachable from
 * the trailer.
 */
export function removeUnreachableObjects(doc: PDFDocument) {
  const ctx = doc.context;
  const reachable = new Set<PDFRef>();
  const stack: unknown[] = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.Encrypt];
  while (stack.length) {
    const obj = stack.pop();
    if (!obj) continue;
    if (obj instanceof PDFRef) {
      if (reachable.has(obj)) continue;
      reachable.add(obj);
      stack.push(ctx.lookup(obj));
    } else if (obj instanceof PDFDict) {
      for (const [, value] of obj.entries()) stack.push(value);
    } else if (obj instanceof PDFArray) {
      for (const value of obj.asArray()) stack.push(value);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reachable.has(ref)) ctx.delete(ref);
  }
}
