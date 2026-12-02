<p align="center">
  <img src="assets/logo.svg" width="128" height="128" alt="PDF Reviewer for AGY" />
</p>

<h1 align="center">📄 PDF Reviewer for Antigravity</h1>

<p align="center">
  <b>Native <code>.pdf</code> file viewer, MCP App, and automated LaTeX review loop for Antigravity.</b><br>
  Click any <code>.pdf</code> file in the Antigravity App file tree to open it natively with host theme styling, attach selections as prompt context pills, map annotations to companion <code>.tex</code> / SyncTeX lines, and trigger one-click LaTeX patching.
</p>

<p align="center">
  <a href="https://github.com/axiomfab/pdf-reviewer"><b>Repository</b>: github.com/axiomfab/pdf-reviewer</a>
</p>

---

> [!IMPORTANT]
> **Client Version Requirement:** Native `.pdf` file viewer tabs and interactive `ui://` MCP App surfaces require **Antigravity App `>= 2.34.0`** (`SEP-1865` + `com.google.antigravity/ui`). On **Antigravity CLI (`agy`)**, **Antigravity IDE**, and earlier clients, the plugin gracefully runs its annotation suite as standard plain-text MCP tools.

---

## 🚀 Features

### 🖥️ 1. Native `.pdf` File Entrypoint & Side-Panel (`aux_pane`) MCP App
Built on `@modelcontextprotocol/ext-apps` (`ui://pdf-reviewer/viewer.html`, MIME `text/html;profile=mcp-app`):

* **Zero-Friction `.pdf` File Tabs (`view_pdf_file`)**: Clicking any `.pdf` file in the Antigravity App file tree streams binary PDF bytes directly through `antigravity-file://` without routing raw bytes through LLM context.
* **Single-File CSP-Safe PDF.js Bundle**: Bundled via Vite + `vite-plugin-singlefile` with an inlined `blob:` Web Worker (and automatic in-memory fake-worker fallback) to run cleanly under `default-src 'none'`.
* **Native Host Theme Adaptation**: Automatically inherits Antigravity light, dark, and high-contrast CSS tokens (`--color-background-*`, `--color-text-*`, `--color-border-*`, `--font-sans`).
* **10 MiB Size-Guard & Chunked `aux_pane` Fallback (`open_pdf_reviewer`)**: For image-heavy preprints exceeding the 10 MiB `antigravity-file://` host read cap, PDF Reviewer automatically streams bounded 512 KiB chunks from the local MCP server (`read_pdf_chunk`) and supports side-by-side viewing in the Auxiliary Side Panel with live `pdflatex` / `typst watch` hot-reload and `git worktree` switching.

### 🔗 2. Companion `.tex`, SyncTeX & `.annotations.json` Resolution
Because `antigravity-file://` passes an opaque URI to the sandboxed iframe:

* **Cryptographic Workspace Matching (`resolve_workspace_pdf`)**: Computes a fast client-side SHA-256 digest (with filename and PDF `/Title` metadata fallbacks) to resolve the underlying workspace/worktree `.pdf` path on disk.
* **LaTeX & SyncTeX Line Mapping**: Automatically discovers companion `.tex` files (following `\input` / `\include`) and `.synctex.gz` coordinate maps to link PDF selections and annotations to exact `.tex` source line numbers (`📄 main.tex:L42`).
* **Dual Persistence (`save_annotations`)**: Eagerly persists review items both as native ISO 32000 PDF annotations (`/Highlight`, `/Underline`, `/StrikeOut`, `/Text`, `/Square`) and in a companion `<stem>.annotations.json` sidecar file alongside your document (plus optional `antigravity-file://` binary write-back).

### 🤖 3. Tighter Agent Loop for Automated LaTeX Patching
* **Selection Context Pills (`updateModelContext`)**: Highlighting text or snipping a diagram attaches `{ file, page, bbox, selectedText, texSource }` as a context pill on your next chat turn.
* **One-Click Batch Patching (`app.sendMessage`)**: Clicking **"Apply Review to LaTeX"** dispatches all open review annotations and their resolved `.tex` line mappings into the active session so Antigravity edits your LaTeX source and marks comments `"resolved"`.
* **Full Agent Annotation CRUD**: Agents can read, add, modify, relocate across pages, delete, and clear ISO 32000 PDF annotations directly via MCP tools.

---

## 📦 Installation

### Quick Install (Antigravity CLI — Recommended)
```bash
# Install directly from GitHub
agy plugin install https://github.com/axiomfab/pdf-reviewer

# Or install from a local checkout after building
npm install && npm run build
agy plugin validate --strict .
agy plugin install .
```

### Manual Development Setup
```bash
git clone https://github.com/axiomfab/pdf-reviewer.git ~/.gemini/config/plugins/pdf-reviewer
cd ~/.gemini/config/plugins/pdf-reviewer
npm install
npm run build
```

> *Migration Note: Legacy `sidecars/panel/sidecar.json` daemon configuration has been deprecated and replaced by the standard `stdio` MCP server (`mcp_config.json`) + `ui://pdf-reviewer/viewer.html` MCP App resource.*

---

## 🛠️ MCP Surfaces & Tool Suite

| Tool / Resource | Visibility / Surface | Description |
| :--- | :--- | :--- |
| **`ui://pdf-reviewer/viewer.html`** | `ui://` Resource | Bundled single-file MCP App (`text/html;profile=mcp-app`) |
| **`view_pdf_file`** | `file` entrypoint (`.pdf`) | Host-invoked native `.pdf` file tab viewer (`antigravity-file://`) |
| **`open_pdf_reviewer`** | `aux_pane` (`model`, `app`) | Opens PDF Reviewer in the side panel with workspace/worktree picker & >10 MiB chunked streaming |
| **`mcp_pdf_annotations_list`** | `model`, `app` | List ISO 32000 annotations & markups, optionally filtered by `page` and `type` |
| **`mcp_pdf_annotations_add`** | `model`, `app` | Embed a highlight, underline, strikethrough, sticky note, or area box into a PDF |
| **`mcp_pdf_annotations_modify`** | `model`, `app` | Update comment text, markup style, replacement, geometry, page, or `status` |
| **`mcp_pdf_annotations_delete`** | `model`, `app` | Remove a specific annotation or markup by ID |
| **`mcp_pdf_annotations_clear`** | `model`, `app` | Clear all annotations (or only a specific `type`) from a PDF |
| **`resolve_workspace_pdf`** | `app` only | Resolve SHA-256 / filename / title to workspace `.pdf`, `.tex`, `.synctex.gz`, and `.annotations.json` |
| **`save_annotations`** | `app` only | Persist annotations to `.annotations.json` and ISO 32000 PDF objects |
| **`read_pdf_chunk`** | `app` only | Stream bounded `<= 512 KiB` binary ranges for `aux_pane` and `>10 MiB` PDFs |
| **`list_workspace_pdfs`** | `app` only | Discover PDFs across the workspace and linked `git worktree` checkouts |

### Terminal CLI Fallback
```bash
node sidecars/panel/pdf_annotations.mjs list <path-to-pdf>
node sidecars/panel/pdf_annotations.mjs modify <path-to-pdf> <commentId> --status=resolved
node sidecars/panel/pdf_annotations.mjs delete <path-to-pdf> <commentId>
node sidecars/panel/pdf_annotations.mjs clear <path-to-pdf>
```

---

## 🧪 Validation & Testing

```bash
# Build single-file MCP App bundle
npm run build

# Run unit & MCP App integration tests
npm test

# Validate plugin manifest & MCP configuration strictly
agy plugin validate --strict .
```

---

## 📄 License

MIT © [axiomfab](https://github.com/axiomfab)
