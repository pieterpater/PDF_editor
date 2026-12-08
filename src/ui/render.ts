import type { PDFPageProxy } from 'pdfjs-dist';
import type { Rotation } from '../model/types';

/** Browsers refuse (or silently fail) to draw canvases much larger than this. */
const MAX_CANVAS_PIXELS = 16_000_000;

export interface PageRender {
  canvas: HTMLCanvasElement;
  promise: Promise<HTMLCanvasElement>;
  cancel(): void;
}

/** Renders a PDF page into a fresh canvas at `scale` device pixels per point. */
export function renderPdfPage(page: PDFPageProxy, rotation: Rotation, scale: number): PageRender {
  let viewport = page.getViewport({ scale, rotation });
  const area = viewport.width * viewport.height;
  if (area > MAX_CANVAS_PIXELS) viewport = page.getViewport({ scale: scale * Math.sqrt(MAX_CANVAS_PIXELS / area), rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const task = page.render({ canvas, viewport });
  return {
    canvas,
    promise: task.promise.then(() => canvas),
    cancel: () => task.cancel(),
  };
}

export function isRenderCancelled(err: unknown): boolean {
  return err instanceof Error && err.name === 'RenderingCancelledException';
}

interface Job {
  owner: object;
  run: () => Promise<void>;
}

/** Limits how many pages render at once; visible pages enqueue themselves as needed. */
export class RenderQueue {
  private queue: Job[] = [];
  private active = new Set<object>();

  constructor(private concurrency = 2) {}

  enqueue(owner: object, run: () => Promise<void>) {
    const existing = this.queue.find((j) => j.owner === owner);
    if (existing) existing.run = run;
    else this.queue.push({ owner, run });
    this.pump();
  }

  /** Moves the owner's pending job to the front of the queue. */
  prioritize(owner: object) {
    const i = this.queue.findIndex((j) => j.owner === owner);
    if (i > 0) this.queue.unshift(...this.queue.splice(i, 1));
  }

  cancel(owner: object) {
    this.queue = this.queue.filter((j) => j.owner !== owner);
  }

  private pump() {
    while (this.active.size < this.concurrency) {
      const index = this.queue.findIndex((j) => !this.active.has(j.owner));
      if (index < 0) return;
      const [job] = this.queue.splice(index, 1);
      this.active.add(job.owner);
      job
        .run()
        .catch((err) => {
          if (!isRenderCancelled(err)) console.error('Page render failed', err);
        })
        .finally(() => {
          this.active.delete(job.owner);
          this.pump();
        });
    }
  }
}
