import type { AssetRegistry } from '../model/assets';
import type { SourceRegistry } from '../pdf/sources';
import type { FitMode, Store, ToolId } from '../state/store';
import type { RenderQueue } from './render';

/** Commands the UI components can trigger; implemented by the App. */
export interface EditorActions {
  openFiles(): void;
  insertFiles(): void;
  newDocument(): void;
  save(): void;
  extractPages(pageIds: string[]): void;
  addBlankPage(): void;
  rotatePages(pageIds: string[], delta: number): void;
  deletePages(pageIds: string[]): void;
  duplicatePages(pageIds: string[]): void;
  deleteSelection(): void;
  duplicateSelection(): void;
  restackSelection(where: 'front' | 'back'): void;
  setTool(tool: ToolId): void;
  setZoom(zoom: number): void;
  zoomBy(factor: number): void;
  fit(mode: Exclude<FitMode, null>): void;
  scrollToPage(pageId: string): void;
  undo(): void;
  redo(): void;
  showShortcuts(): void;
}

export interface EditorContext {
  store: Store;
  sources: SourceRegistry;
  assets: AssetRegistry;
  renderQueue: RenderQueue;
  actions: EditorActions;
}
