// Electron main process for the desktop build of PDF Editor.
//
// The built web app (dist/) is served from a privileged `app://` scheme so
// that pdf.js's module worker, wasm and font assets load exactly as they do
// over HTTP. The renderer is sandboxed; the preload script exposes a small
// `window.desktop` bridge for the native save dialog and for files opened
// from the command line or Explorer ("Open with", file association).
'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, '..', 'dist');
const SCHEME = 'app';
const ORIGIN = `${SCHEME}://pdf-editor`;
const OPENABLE = /\.(pdf|png|jpe?g)$/i;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

/** Files waiting to be picked up by a window, keyed by webContents id. */
const pending = new Map();

function filesFromArgv(argv, cwd) {
  // Skip the executable (and, when unpackaged, the app path) and any switches.
  const args = argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-'));
  return args.filter((a) => OPENABLE.test(a)).map((a) => path.resolve(cwd, a));
}

async function readFiles(paths) {
  const out = [];
  for (const p of paths) {
    try {
      const stat = await fs.stat(p);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      out.push({ name: path.basename(p), path: p, data: await fs.readFile(p) });
    } catch {
      // Ignore files that vanished or can't be read.
    }
  }
  return out;
}

function createWindow(initialFiles = []) {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#f1f3f6',
    title: 'PDF Editor',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const id = win.webContents.id;
  if (initialFiles.length) pending.set(id, initialFiles);
  win.on('closed', () => pending.delete(id));
  win.once('ready-to-show', () => win.show());

  // Keep the app on its own origin; open real links in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(ORIGIN)) e.preventDefault();
  });

  // The renderer cancels unload while there are unsaved changes; ask the user.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Discard changes', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes',
      message: 'This document has unsaved changes.',
      detail: 'If you close it now, your changes will be lost.',
    });
    if (choice === 0) e.preventDefault(); // allow the unload
  });

  void win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

function serveDist() {
  protocol.handle(SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!file.startsWith(DIST + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      return await net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function registerIpc() {
  ipcMain.handle('desktop:take-pending-files', async (e) => {
    const paths = pending.get(e.sender.id) ?? [];
    pending.delete(e.sender.id);
    return readFiles(paths);
  });

  ipcMain.handle('desktop:save-dialog', async (e, { bytes, suggestedName, defaultDir }) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const name = path.basename(String(suggestedName || 'document.pdf'));
    const dir = typeof defaultDir === 'string' && path.isAbsolute(defaultDir) ? defaultDir : app.getPath('documents');
    const result = await dialog.showSaveDialog(win, {
      defaultPath: path.join(dir, name),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) return null;
    let target = result.filePath;
    if (!/\.pdf$/i.test(target)) target += '.pdf';
    // Write to a temporary file first so a failed save never truncates the original.
    const tmp = `${target}.${process.pid}.tmp`;
    await fs.writeFile(tmp, Buffer.from(bytes));
    await fs.rename(tmp, target);
    return { name: path.basename(target), path: target };
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Opening a file while the app runs ("Open with", double-click) gets its own window.
  app.on('second-instance', (_e, argv, cwd) => {
    const files = filesFromArgv(argv, cwd);
    if (files.length) createWindow(files);
    else {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) {
        if (win.isMinimized()) win.restore();
        win.focus();
      } else createWindow();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    serveDist();
    registerIpc();
    createWindow(filesFromArgv(process.argv, process.cwd()));
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
