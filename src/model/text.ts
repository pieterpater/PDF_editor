import type { FontFamily, TextAnnotation } from './types';

/** Line height as a multiple of the font size. */
export const LINE_HEIGHT = 1.2;

/**
 * Distance from the top of a line box to the text baseline, as a multiple of
 * the font size. Chosen to match how browsers lay out these font families
 * with a 1.2 line height, so editing in a <textarea> lines up closely with the
 * rendered result. The same values are used on screen and in the exported PDF.
 */
export const BASELINE_RATIO: Record<FontFamily, number> = {
  helvetica: 0.95,
  times: 0.94,
  courier: 0.87,
};

/**
 * CSS stacks for the three PDF base-14 families. Arial / Liberation / Nimbus are
 * metric-compatible with Helvetica, Times and Courier, so on-screen widths match
 * the widths of the standard fonts used in the exported PDF.
 */
export const CSS_FONT_FAMILY: Record<FontFamily, string> = {
  helvetica: 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif',
  times: '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif',
  courier: '"Courier New", Courier, "Liberation Mono", "Nimbus Mono PS", monospace',
};

export const FONT_LABELS: Record<FontFamily, string> = {
  helvetica: 'Sans (Helvetica)',
  times: 'Serif (Times)',
  courier: 'Mono (Courier)',
};

export type TextStyle = Pick<TextAnnotation, 'fontFamily' | 'fontSize' | 'bold' | 'italic'>;

export function cssFont(style: TextStyle, sizePx = style.fontSize): string {
  return `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${sizePx}px ${CSS_FONT_FAMILY[style.fontFamily]}`;
}

export function textLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** Measures the advance width of a single line, in points, at `style.fontSize`. */
export type LineMeasurer = (line: string, style: TextStyle) => number;

/** Size of the unrotated text block. */
export function textContentSize(text: string, style: TextStyle, measure: LineMeasurer): { width: number; height: number } {
  const lines = textLines(text);
  let width = 0;
  for (const line of lines) width = Math.max(width, measure(line, style));
  return {
    width: Math.max(width, style.fontSize * 0.3),
    height: lines.length * style.fontSize * LINE_HEIGHT,
  };
}

/** Recomputes the display-space box of a text annotation, keeping its top-left corner. */
export function layoutTextAnnotation(a: TextAnnotation, measure: LineMeasurer): TextAnnotation {
  const { width, height } = textContentSize(a.text, a, measure);
  const sideways = a.rotation % 180 !== 0;
  return { ...a, w: sideways ? height : width, h: sideways ? width : height };
}

/** Size of the text block before its own rotation is applied. */
export function textContentBox(a: Pick<TextAnnotation, 'w' | 'h' | 'rotation'>): { width: number; height: number } {
  return a.rotation % 180 === 0 ? { width: a.w, height: a.h } : { width: a.h, height: a.w };
}
