/**
 * Integration with the desktop (Electron) shell. In a normal browser
 * `window.desktop` is undefined and every helper here is a no-op.
 */

interface DesktopFile {
  name: string;
  path: string;
  data: Uint8Array;
}

interface DesktopBridge {
  platform: string;
  takePendingFiles(): Promise<DesktopFile[]>;
  saveDialog(bytes: Uint8Array, suggestedName: string, defaultDir?: string | null): Promise<{ name: string; path: string } | null>;
  pathForFile(file: File): string;
}

export const desktop: DesktopBridge | undefined = (window as unknown as { desktop?: DesktopBridge }).desktop;

const knownPaths = new WeakMap<File, string>();

/** Full path of a file on disk, when running on the desktop and it is known. */
export function filePath(file: File): string | null {
  if (!desktop) return null;
  return knownPaths.get(file) ?? (desktop.pathForFile(file) || null);
}

export function dirName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i > 0 ? p.slice(0, i) : p;
}

/** Files the shell was asked to open with this window (command line, "Open with"). */
export async function takePendingFiles(): Promise<File[]> {
  if (!desktop) return [];
  const files = await desktop.takePendingFiles();
  return files.map((f) => {
    const type = /\.pdf$/i.test(f.name) ? 'application/pdf' : /\.png$/i.test(f.name) ? 'image/png' : 'image/jpeg';
    const file = new File([f.data as Uint8Array<ArrayBuffer>], f.name, { type });
    knownPaths.set(file, f.path);
    return file;
  });
}
