/**
 * Document model.
 *
 * The editable document is a list of pages. Each page either references a page
 * of a loaded source PDF or is blank, and carries the annotations the user
 * added on top of it.
 *
 * Coordinates: annotations live in *display space* — PDF points, origin at the
 * top-left corner of the page as it is currently displayed (i.e. after the page
 * rotation is applied), y growing downwards. When a page is rotated the
 * annotations are transformed along with it (see `rotatePageAnnotations`).
 */

export type Rotation = 0 | 90 | 180 | 270;

export type FontFamily = 'helvetica' | 'times' | 'courier';

/** The visible page area in unrotated PDF user space (the page's crop box). */
export interface PageBox {
  x0: number;
  y0: number;
  width: number;
  height: number;
}

export interface PageSource {
  docId: string;
  pageIndex: number;
}

export interface PageModel {
  id: string;
  /** `null` for a blank page created in the editor. */
  source: PageSource | null;
  box: PageBox;
  /** Total clockwise rotation (the PDF's own /Rotate plus any user rotation). */
  rotation: Rotation;
  annotations: Annotation[];
}

export interface DocState {
  pages: PageModel[];
}

interface AnnotationBase {
  id: string;
  /** 0..1 */
  opacity: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextAnnotation extends AnnotationBase, Rect {
  type: 'text';
  text: string;
  fontFamily: FontFamily;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  color: string;
  /** Clockwise rotation of the text inside its (display-space) bounding box. */
  rotation: Rotation;
}

export interface ShapeAnnotation extends AnnotationBase, Rect {
  type: 'rect' | 'ellipse';
  stroke: string | null;
  fill: string | null;
  strokeWidth: number;
}

export interface LineAnnotation extends AnnotationBase {
  type: 'line' | 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
}

export interface InkAnnotation extends AnnotationBase {
  type: 'ink';
  /** Flat list of x,y pairs. */
  points: number[];
  stroke: string;
  strokeWidth: number;
}

/** Translucent marker rectangle, blended with "multiply" so text stays readable. */
export interface HighlightAnnotation extends AnnotationBase, Rect {
  type: 'highlight';
  color: string;
}

/** Opaque cover-up rectangle. Hides content visually; the content stays in the file. */
export interface WhiteoutAnnotation extends AnnotationBase, Rect {
  type: 'whiteout';
  color: string;
}

/**
 * Secure redaction. Pages containing redactions are rasterised on export so
 * the covered text and graphics are actually removed from the file.
 */
export interface RedactAnnotation extends AnnotationBase, Rect {
  type: 'redact';
}

export interface ImageAnnotation extends AnnotationBase, Rect {
  type: 'image';
  assetId: string;
  rotation: Rotation;
}

export type Annotation =
  | TextAnnotation
  | ShapeAnnotation
  | LineAnnotation
  | InkAnnotation
  | HighlightAnnotation
  | WhiteoutAnnotation
  | RedactAnnotation
  | ImageAnnotation;

export type AnnotationType = Annotation['type'];

export type RectAnnotation = Extract<Annotation, Rect>;

export function isRectAnnotation(a: Annotation): a is RectAnnotation {
  return a.type !== 'line' && a.type !== 'arrow' && a.type !== 'ink';
}

/** An embedded raster image (PNG or JPEG bytes) referenced by image annotations. */
export interface ImageAsset {
  id: string;
  bytes: Uint8Array;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
}
