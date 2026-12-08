/** Browser implementations of the exporter's rasterisation hooks. */
import { canvasToBlob } from '../model/assets';
import { displaySize } from '../model/geometry';
import { BASELINE_RATIO, LINE_HEIGHT, cssFont, textContentBox, textLines } from '../model/text';
import type { PageModel, Rect, TextAnnotation } from '../model/types';
import { renderPdfPage } from '../ui/render';
import type { RasterImage } from './export';
import type { SourceRegistry } from './sources';

/** About 180 dpi: sharp enough for print-quality text, reasonable file size. */
const PAGE_SCALE = 2.5;

async function encode(canvas: HTMLCanvasElement, mime: RasterImage['mime'], quality?: number): Promise<RasterImage> {
  const blob = await canvasToBlob(canvas, mime, quality);
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime };
}

export function createRasterizers(sources: SourceRegistry) {
  return {
    async rasterizePage(page: PageModel, redactions: Rect[]): Promise<RasterImage> {
      const { width, height } = displaySize(page);
      const scale = Math.min(PAGE_SCALE, 6000 / Math.max(width, height));
      let canvas: HTMLCanvasElement;
      if (page.source) {
        const pdfPage = await sources.page(page.source.docId, page.source.pageIndex);
        canvas = await renderPdfPage(pdfPage, page.rotation, scale).promise;
      } else {
        canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const c = canvas.getContext('2d')!;
        c.fillStyle = '#fff';
        c.fillRect(0, 0, canvas.width, canvas.height);
      }
      const ctx = canvas.getContext('2d')!;
      const sx = canvas.width / width;
      const sy = canvas.height / height;
      ctx.fillStyle = '#000';
      for (const r of redactions) {
        const x = Math.floor(r.x * sx);
        const y = Math.floor(r.y * sy);
        ctx.fillRect(x, y, Math.ceil((r.x + r.w) * sx) - x + 1, Math.ceil((r.y + r.h) * sy) - y + 1);
      }
      const image = await encode(canvas, 'image/jpeg', 0.92);
      canvas.width = 0;
      canvas.height = 0;
      return image;
    },

    async rasterizeText(a: TextAnnotation): Promise<RasterImage> {
      const { width, height } = textContentBox(a);
      const scale = 4;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(width * scale));
      canvas.height = Math.max(1, Math.ceil(height * scale));
      const ctx = canvas.getContext('2d')!;
      ctx.scale(scale, scale);
      ctx.font = cssFont(a);
      ctx.fillStyle = a.color;
      ctx.textBaseline = 'alphabetic';
      const lineHeight = a.fontSize * LINE_HEIGHT;
      const baseline = a.fontSize * BASELINE_RATIO[a.fontFamily];
      textLines(a.text).forEach((line, i) => ctx.fillText(line.replace(/\t/g, '    '), 0, i * lineHeight + baseline));
      return encode(canvas, 'image/png');
    },
  };
}
