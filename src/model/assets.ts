import { uid } from '../util/id';
import type { ImageAsset } from './types';

export interface LoadedAsset extends ImageAsset {
  /** Object URL for on-screen rendering. */
  url: string;
}

/** Images used by image annotations. Never removed during a session, so undo can bring them back. */
export class AssetRegistry {
  private assets = new Map<string, LoadedAsset>();

  get(id: string): LoadedAsset | undefined {
    return this.assets.get(id);
  }

  add(bytes: Uint8Array, mime: ImageAsset['mime'], width: number, height: number): LoadedAsset {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    const asset: LoadedAsset = { id: uid('img'), bytes, mime, width, height, url };
    this.assets.set(asset.id, asset);
    return asset;
  }

  /**
   * Imports an image file. PNG and upright JPEG files are embedded as-is; any
   * other format (or a JPEG with an EXIF rotation, which PDF viewers would
   * ignore) is re-encoded through a canvas.
   */
  async addFile(file: Blob): Promise<LoadedAsset> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniffImageType(bytes) ?? file.type;
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
      throw new Error('This image format is not supported by your browser.');
    });
    try {
      if (type === 'image/png') return this.add(bytes, 'image/png', bitmap.width, bitmap.height);
      if (type === 'image/jpeg' && jpegOrientation(bytes) <= 1) {
        return this.add(bytes, 'image/jpeg', bitmap.width, bitmap.height);
      }
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const mime = type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const blob = await canvasToBlob(canvas, mime, 0.92);
      return this.add(new Uint8Array(await blob.arrayBuffer()), mime, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  }

  ids(): string[] {
    return [...this.assets.keys()];
  }

  remove(ids: Iterable<string>) {
    for (const id of ids) {
      const asset = this.assets.get(id);
      if (!asset) continue;
      URL.revokeObjectURL(asset.url);
      this.assets.delete(id);
    }
  }

  clear() {
    for (const asset of this.assets.values()) URL.revokeObjectURL(asset.url);
    this.assets.clear();
  }
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode image'))), type, quality),
  );
}

export function sniffImageType(bytes: Uint8Array): ImageAsset['mime'] | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Reads the EXIF orientation tag of a JPEG (1 = upright; 0 if absent). */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 0;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset);
    const size = view.getUint16(offset + 2);
    if (marker === 0xffe1 && offset + 10 <= view.byteLength && view.getUint32(offset + 4) === 0x45786966 /* "Exif" */) {
      const tiff = offset + 10;
      if (tiff + 8 > view.byteLength) return 0;
      const little = view.getUint16(tiff) === 0x4949;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      if (ifd + 2 > view.byteLength) return 0;
      const entries = view.getUint16(ifd, little);
      for (let i = 0; i < entries; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 10 > view.byteLength) return 0;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 0;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break; // start of scan: no more metadata
    offset += 2 + size;
  }
  return 0;
}
