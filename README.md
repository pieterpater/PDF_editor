# PDF Editor

A PDF editor that runs entirely in the browser. Files never leave your machine:
pages are rendered with [pdf.js](https://mozilla.github.io/pdf.js/) and saved with
[pdf-lib](https://pdf-lib.js.org/).

## Features

**Pages**
- Open one or more PDFs; insert further PDFs or images as pages after the current page
- Thumbnail sidebar: drag to reorder, multi-select (Ctrl/Shift-click), rotate, duplicate, delete
- Insert blank pages (A4, Letter, …), extract selected pages to a new PDF
- Merge several documents into one

**Content**
- Text boxes: font (Helvetica, Times, Courier), size, colour, bold/italic, alignment, rotation
- **Edit existing text**: click a line of text in the PDF to replace it (the original is covered
  with a patch in the sampled background colour and new text is placed on the same baseline)
- Freehand pen, highlighter, rectangles, ellipses, lines and arrows
- Images (PNG/JPEG, pasted or picked) and signatures (drawn or typed, remembered between sessions)
- White-out (cover) and **redaction**: pages with redactions are flattened to images on save,
  so the hidden content is actually removed
- Select, move, resize, multi-select (marquee/Shift), copy/cut/paste, duplicate, arrange (front/back)
- Unlimited undo/redo

**Viewer**
- Zoom (Ctrl+scroll, fit width/page), pan (hand tool or hold Space), page navigation
- Light and dark themes (follows the system)
- Password-protected PDFs can be opened

Forms, bookmarks and metadata from the first opened document are kept when saving.

## Keyboard shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| V | Select | R | Rectangle |
| H | Hand (pan) | O | Ellipse |
| E | Edit existing text | L | Line |
| T | Text | A | Arrow |
| P | Pen | W | White-out |
| G | Highlighter | X | Redact |
| I | Insert image | S | Signature |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo | Ctrl+S | Save |
| Ctrl+C / X / V | Copy / cut / paste | Ctrl+D | Duplicate |
| Delete | Delete selection | Arrows | Nudge (Shift = 10 pt) |
| Ctrl + / Ctrl − / Ctrl 0 | Zoom in / out / 100 % | Esc | Deselect |

(Use Cmd instead of Ctrl on macOS. The full list is under *Keyboard shortcuts* in the app.)

## Development

Requires Node.js 20+.

```bash
npm install
npm run dev        # start the dev server
npm test           # run the unit tests (vitest)
npm run build      # type-check and build into dist/
npm run preview    # serve the production build
```

The build output in `dist/` is a static site and can be hosted anywhere (paths are relative).

## Windows desktop app

The same editor is packaged as a standalone Windows application with
[Electron](https://www.electronjs.org/). The desktop version adds:

- native **Save as** dialogs that suggest the original file's folder and name
- opening PDFs from Explorer: *Open with → PDF Editor*, drag onto the exe, or as the default PDF app
- a prompt before closing a window with unsaved changes

```bash
npm run desktop            # build and run the desktop app locally
npm run dist:win           # Windows installer + portable exe (on Windows, or Linux/macOS with Wine)
npm run dist:win:portable  # portable exe + zip only (no Wine needed on Linux/macOS)
```

Output goes to `release/`:

| File | What it is |
| --- | --- |
| `PDF-Editor-Setup-<version>.exe` | Installer (per-user, choose folder, Start menu entry, `.pdf` association) |
| `PDF-Editor-<version>-portable.exe` | Single exe that runs without installing |
| `PDF Editor-<version>-win.zip` | The unpacked app, zipped |

The **Windows build** GitHub Actions workflow builds the installer and portable
exe on every push and uploads them as a workflow artifact. Pushing a tag like
`v1.0.0` also attaches them to a GitHub release.

The executables aren't code-signed, so Windows SmartScreen may warn the first
time you run one (*More info → Run anyway*). To sign them, set the
`CSC_LINK` and `CSC_KEY_PASSWORD` environment variables for electron-builder.

### Project layout

```
src/
  model/   document model, geometry, text layout, image assets (no DOM)
  state/   store with undo/redo
  pdf/     pdf.js loading, export with pdf-lib, rasterisation
  ui/      viewer, interaction, sidebar, inspector, toolbar, dialogs
  app.ts   wires everything together
  desktop.ts  bridge to the desktop shell (no-op in the browser)
electron/  desktop shell: main process, preload, icon
tests/     unit and export tests
```

## Limitations

- **Edit existing text** covers the old text and writes new text on top. It doesn't change
  the original content stream, and the replacement uses one of the standard fonts.
- Added text uses the standard PDF fonts. Text with characters those fonts can't encode
  (e.g. Cyrillic or CJK) is saved as an image.
- White-out only hides content visually. Use **Redact** to remove it.
- Pages from password-protected PDFs are saved as images, because pdf-lib can't decrypt them.
