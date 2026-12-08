// Exposes a minimal bridge to the renderer (typed in src/desktop.ts).
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  /** Files passed on the command line / via "Open with" for this window. */
  takePendingFiles: () => ipcRenderer.invoke('desktop:take-pending-files'),
  /** Shows a native "Save as" dialog and writes the bytes; resolves to null if cancelled. */
  saveDialog: (bytes, suggestedName, defaultDir) =>
    ipcRenderer.invoke('desktop:save-dialog', { bytes, suggestedName, defaultDir }),
  /** The full path of a File picked or dropped by the user ('' if unknown). */
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
