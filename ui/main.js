import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { ensurePdfJsReady } from './pdfjs_runtime.js';
import {
  loadPdfFromAntigravityFile,
  streamWorkspacePdfChunks,
  unwrapToolResult,
} from './file_loader.js';
import {
  formatBatchLatexPatchPrompt,
  formatSelectionContextMarkdown,
  openWorkspaceFileInAuxPane,
  writeAnnotatedPdfToHostResource,
} from './agent_bridge.js';

const MARKUP_TYPES = new Set(['highlight', 'underline', 'strikethrough', 'strike']);
const TEXT_SPAN_TYPES = new Set(['text', 'highlight', 'underline', 'strikethrough', 'strike']);
const BRANCH_ICON_SVG =
  '<svg class="wt-branch-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>';

class RenderCoordinator {
  constructor() {
    this.currentGeneration = 0;
    this.activeTasks = [];
  }
  startNew() {
    const gen = ++this.currentGeneration;
    for (const task of this.activeTasks) {
      try {
        if (task && typeof task.cancel === 'function') task.cancel();
      } catch {}
    }
    this.activeTasks = [];
    return gen;
  }
  isActive(gen) {
    return gen === this.currentGeneration;
  }
  addTask(task) {
    if (task) this.activeTasks.push(task);
  }
}

const renderCoordinator = new RenderCoordinator();

const state = {
  connected: false,
  surface: 'unknown', // 'file' | 'aux_pane'
  fileHandle: null, // { name, resourceUri }
  currentTarget: null, // resolved workspace pdfPath or null
  currentFileName: null,
  currentSha256: null,
  lastMtime: null,
  primaryTexPath: null,
  companionTexFiles: [],
  availablePdfs: [],
  loadedComments: [],
  undoStack: [],
  redoStack: [],
  currentMode: 'text',
  pendingComment: null,
  showAllBoxes: false,
  pickerOpen: false,
  isFitWidth: true,
  currentScale: 1.0,
  currentPdfDoc: null,
  loadGeneration: 0,
  handledFileUri: null,
};

// DOM References
const pdfPicker = document.getElementById('pdf-picker');
const pdfPickerTrigger = document.getElementById('pdf-picker-trigger');
const pdfPickerFilename = document.getElementById('pdf-picker-filename');
const pdfPickerWtBadge = document.getElementById('pdf-picker-wt-badge');
const pdfPickerWtText = document.getElementById('pdf-picker-wt-text');
const pdfPickerMenu = document.getElementById('pdf-picker-menu');
const texCompanionChip = document.getElementById('tex-companion-chip');
const texCompanionLabel = document.getElementById('tex-companion-label');

const modeTextBtn = document.getElementById('mode-text-btn');
const modeHighlightBtn = document.getElementById('mode-highlight-btn');
const modeUnderlineBtn = document.getElementById('mode-underline-btn');
const modeStrikeBtn = document.getElementById('mode-strike-btn');
const modeNoteBtn = document.getElementById('mode-note-btn');
const modeAreaBtn = document.getElementById('mode-area-btn');

const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');
const zoomInBtn = document.getElementById('zoom-in-btn');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomLevelText = document.getElementById('zoom-level');
const commentsToggleBtn = document.getElementById('comments-toggle-btn');
const commentsCount = document.getElementById('comments-count');
const applyLatexBtn = document.getElementById('apply-latex-btn');
const saveHostBtn = document.getElementById('save-host-btn');
const refreshBtn = document.getElementById('refresh-btn');

const statusBanner = document.getElementById('status-banner');
const statusBannerText = document.getElementById('status-banner-text');
const statusBannerAction = document.getElementById('status-banner-action');
const statusBannerDismiss = document.getElementById('status-banner-dismiss');

const contextPillBar = document.getElementById('context-pill-bar');
const contextPillSummary = document.getElementById('context-pill-summary');
const contextPillClear = document.getElementById('context-pill-clear');

const viewerContainer = document.getElementById('viewer-container');
const pagesContainer = document.getElementById('pages-container');
const emptyState = document.getElementById('empty-state');
const emptyStateTitle = document.getElementById('empty-state-title');
const emptyStateDesc = document.getElementById('empty-state-desc');

const commentPopup = document.getElementById('comment-popup');
const popupTitle = document.getElementById('popup-title');
const popupCloseBtn = document.getElementById('popup-close-btn');
const popupPreview = document.getElementById('popup-preview');
const popupReplacementGroup = document.getElementById('popup-replacement-group');
const popupReplacementInput = document.getElementById('popup-replacement-input');
const popupInput = document.getElementById('popup-input');
const popupPageBadge = document.getElementById('popup-page-badge');
const popupAttachBtn = document.getElementById('popup-attach-btn');
const popupSubmitBtn = document.getElementById('popup-submit-btn');

const app = new App(
  { name: 'PDF Reviewer', version: '2.0.0' },
  {},
  { autoResize: true, allowUnsafeEval: false }
);

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showBanner(message, actionLabel = null, onAction = null) {
  if (!statusBanner || !statusBannerText) return;
  statusBannerText.textContent = message;
  statusBanner.classList.remove('hidden');
  if (statusBannerAction) {
    if (actionLabel && typeof onAction === 'function') {
      statusBannerAction.textContent = actionLabel;
      statusBannerAction.onclick = onAction;
      statusBannerAction.classList.remove('hidden');
    } else {
      statusBannerAction.classList.add('hidden');
      statusBannerAction.onclick = null;
    }
  }
}

function hideBanner() {
  if (statusBanner) statusBanner.classList.add('hidden');
}

if (statusBannerDismiss) {
  statusBannerDismiss.addEventListener('click', hideBanner);
}

function applyHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    try { applyHostFonts(ctx.styles.css.fonts); } catch {}
  }
  syncCapabilityGatedControls();
}

function syncCapabilityGatedControls() {
  const caps = state.connected ? app.getHostCapabilities() : null;
  const ctx = state.connected ? app.getHostContext() : null;

  const canMessage = Boolean(caps?.message);
  const canUpdateContext = Boolean(caps?.updateModelContext);
  const canWriteHostResource = Boolean(
    state.fileHandle?.resourceUri && ctx?.['com.google.antigravity/resources']?.write
  );

  if (applyLatexBtn) {
    applyLatexBtn.classList.toggle('hidden', !canMessage);
    const openCount = state.loadedComments.filter((c) => (c.status || 'open') !== 'resolved').length;
    applyLatexBtn.disabled = openCount === 0;
    const labelSpan = applyLatexBtn.querySelector('span');
    if (labelSpan) {
      labelSpan.textContent = openCount > 0 ? `Apply Review to LaTeX (${openCount})` : 'Apply Review to LaTeX';
    }
  }

  if (popupAttachBtn) {
    popupAttachBtn.classList.toggle('hidden', !canUpdateContext);
  }

  if (saveHostBtn) {
    saveHostBtn.classList.toggle('hidden', !canWriteHostResource);
  }
}

function updateCompanionTexChip() {
  if (!texCompanionChip || !texCompanionLabel) return;
  const primary = state.companionTexFiles?.[0] || null;
  if (!primary) {
    texCompanionChip.classList.add('hidden');
    return;
  }
  texCompanionLabel.textContent = primary.relPath || primary.path.split(/[\\/]/).pop();
  texCompanionChip.title = `Open ${primary.relPath || primary.path} in side pane`;
  texCompanionChip.classList.remove('hidden');
}

if (texCompanionChip) {
  texCompanionChip.addEventListener('click', async () => {
    const primary = state.companionTexFiles?.[0];
    if (!primary?.path) return;
    const opened = await openWorkspaceFileInAuxPane(app, primary.path);
    if (!opened) {
      showBanner(`Companion LaTeX file: ${primary.relPath || primary.path}`);
    }
  });
}

// Selection Context Pill Management (updateModelContext)
async function attachSelectionPill({ page, bbox, selectedText, texLocation = null }) {
  if (!state.connected || !app.getHostCapabilities()?.updateModelContext) return;
  try {
    const markdown = formatSelectionContextMarkdown({
      fileName: state.currentFileName || 'document.pdf',
      pdfPath: state.currentTarget,
      page,
      bbox,
      selectedText,
      texLocation,
    });
    await app.updateModelContext({
      content: [{ type: 'text', text: markdown }],
    });
    if (contextPillBar && contextPillSummary) {
      const snippet = selectedText
        ? `"${selectedText.slice(0, 56)}${selectedText.length > 56 ? '…' : ''}"`
        : `Region (${Math.round((bbox?.wRatio || 0) * 100)}% × ${Math.round((bbox?.hRatio || 0) * 100)}%)`;
      const texPart = texLocation ? ` · ${texLocation.relTexFile || 'LaTeX'}:L${texLocation.lineStart}` : '';
      contextPillSummary.textContent = `Page ${page}${texPart} — ${snippet}`;
      contextPillBar.classList.remove('hidden');
    }
  } catch (err) {
    console.warn('updateModelContext failed:', err);
  }
}

async function clearSelectionPill() {
  if (contextPillBar) contextPillBar.classList.add('hidden');
  if (!state.connected || !app.getHostCapabilities()?.updateModelContext) return;
  try {
    await app.updateModelContext({ content: [] });
  } catch {}
}

if (contextPillClear) {
  contextPillClear.addEventListener('click', clearSelectionPill);
}

// Batch LaTeX Patching Trigger (app.sendMessage)
if (applyLatexBtn) {
  applyLatexBtn.addEventListener('click', async () => {
    if (!state.connected || !app.getHostCapabilities()?.message) return;
    const openCount = state.loadedComments.filter((c) => (c.status || 'open') !== 'resolved').length;
    if (openCount === 0) return;
    applyLatexBtn.disabled = true;
    try {
      const prompt = formatBatchLatexPatchPrompt({
        pdfPath: state.currentTarget,
        fileName: state.currentFileName || 'document.pdf',
        companionTexFiles: state.companionTexFiles,
        annotations: state.loadedComments,
      });
      const res = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: prompt }],
      });
      if (res?.isError) {
        showBanner('Antigravity declined the message dispatch.');
      } else {
        showBanner(`Sent ${openCount} review item${openCount === 1 ? '' : 's'} to Antigravity for automated LaTeX patching.`);
      }
    } catch (err) {
      showBanner(`Failed to send batch LaTeX review: ${err.message}`);
    } finally {
      syncCapabilityGatedControls();
    }
  });
}

if (saveHostBtn) {
  saveHostBtn.addEventListener('click', async () => {
    if (!state.fileHandle?.resourceUri || !state.currentTarget) return;
    try {
      const saved = unwrapToolResult(
        await app.callServerTool({
          name: 'save_annotations',
          arguments: {
            pdfPath: state.currentTarget,
            sha256: state.currentSha256,
            operation: 'sync',
            annotations: state.loadedComments,
            returnPdfBase64: true,
          },
        })
      );
      if (saved?.pdfBase64) {
        const ok = await writeAnnotatedPdfToHostResource(app, state.fileHandle.resourceUri, saved.pdfBase64);
        showBanner(ok ? 'Saved annotated PDF bytes via antigravity-file://.' : 'Annotations saved to workspace files.');
      }
    } catch (err) {
      showBanner(`Save failed: ${err.message}`);
    }
  });
}

// Picker Helpers & Accessibility
function splitDisplayPath(pdf) {
  const raw = String(pdf?.displayPath || pdf?.relPath || pdf?.name || '').replace(/\\/g, '/');
  const slashIdx = raw.lastIndexOf('/');
  if (slashIdx === -1) return { dir: '', name: raw };
  return { dir: raw.slice(0, slashIdx + 1), name: raw.slice(slashIdx + 1) };
}

function formatShortWorktreeLabel(worktree) {
  if (!worktree || typeof worktree !== 'string') return '';
  return worktree.replace(/^(feat|feature|fix|chore|docs|refactor)\//i, '');
}

function buildPickerTriggerLabel(pdf) {
  if (!pdf) return 'No PDFs detected in workspace';
  const { dir, name } = splitDisplayPath(pdf);
  const fullPath = `${dir}${name}`;
  return pdf.worktree ? `${fullPath}, git worktree ${pdf.worktree}` : fullPath;
}

function buildPickerOptionLabel(pdf, sizeKb) {
  const { dir, name } = splitDisplayPath(pdf);
  const fullPath = `${dir}${name}`;
  const sizePart = sizeKb || `${Math.max(1, Math.round((pdf?.size || 0) / 1024))} KB`;
  return pdf?.worktree
    ? `${fullPath}, git worktree ${pdf.worktree}, ${sizePart}`
    : `${fullPath}, ${sizePart}`;
}

function getPickerOptions() {
  return pdfPickerMenu ? Array.from(pdfPickerMenu.querySelectorAll('.pdf-picker-option')) : [];
}

function focusPickerOption(index) {
  const options = getPickerOptions();
  if (!options.length) return;
  const wrapped = ((index % options.length) + options.length) % options.length;
  options[wrapped].focus();
}

function setPickerOpen(open, { returnFocus = false, focusTarget = null } = {}) {
  state.pickerOpen = Boolean(open);
  if (pdfPickerMenu) pdfPickerMenu.classList.toggle('hidden', !state.pickerOpen);
  if (pdfPickerTrigger) pdfPickerTrigger.setAttribute('aria-expanded', state.pickerOpen ? 'true' : 'false');
  if (state.pickerOpen && focusTarget) {
    const options = getPickerOptions();
    if (options.length) {
      if (focusTarget === 'first') options[0].focus();
      else if (focusTarget === 'last') options[options.length - 1].focus();
      else if (focusTarget === 'selected') {
        const selectedIdx = options.findIndex((opt) => opt.getAttribute('aria-selected') === 'true');
        options[selectedIdx >= 0 ? selectedIdx : 0].focus();
      }
    }
  } else if (!state.pickerOpen && returnFocus && pdfPickerTrigger) {
    pdfPickerTrigger.focus();
  }
}

function updatePickerTrigger(pdf) {
  if (!pdfPickerFilename || !pdfPickerWtBadge || !pdfPickerWtText) return;
  if (!pdf) {
    pdfPickerFilename.textContent = state.currentFileName || 'No PDFs found';
    pdfPickerWtBadge.classList.add('hidden');
    pdfPickerWtBadge.title = '';
    if (pdfPickerTrigger) {
      const fallbackLabel = state.currentFileName || buildPickerTriggerLabel(null);
      pdfPickerTrigger.title = fallbackLabel;
      pdfPickerTrigger.setAttribute('aria-label', fallbackLabel);
    }
    return;
  }
  const { dir, name } = splitDisplayPath(pdf);
  pdfPickerFilename.textContent = name;
  if (pdf.worktree) {
    pdfPickerWtBadge.classList.remove('hidden');
    pdfPickerWtText.textContent = formatShortWorktreeLabel(pdf.worktree);
    pdfPickerWtBadge.title = `Git worktree: ${pdf.worktree}`;
    if (pdfPickerTrigger) {
      pdfPickerTrigger.title = `${dir}${name} · worktree: ${pdf.worktree}`;
      pdfPickerTrigger.setAttribute('aria-label', buildPickerTriggerLabel(pdf));
    }
  } else {
    pdfPickerWtBadge.classList.add('hidden');
    pdfPickerWtText.textContent = '';
    pdfPickerWtBadge.title = '';
    if (pdfPickerTrigger) {
      pdfPickerTrigger.title = `${dir}${name}`;
      pdfPickerTrigger.setAttribute('aria-label', buildPickerTriggerLabel(pdf));
    }
  }
}

function renderPickerMenu() {
  if (!pdfPickerMenu) return;
  if (!state.availablePdfs.length) {
    pdfPickerMenu.innerHTML = '<div class="pdf-picker-empty">No workspace PDFs detected</div>';
    return;
  }
  pdfPickerMenu.innerHTML = '';
  state.availablePdfs.forEach((pdf) => {
    const isSelected = pdf.path === state.currentTarget;
    const { dir, name } = splitDisplayPath(pdf);
    const sizeKb = `${Math.max(1, Math.round((pdf.size || 0) / 1024))} KB`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `pdf-picker-option${isSelected ? ' selected' : ''}`;
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    btn.setAttribute('aria-label', buildPickerOptionLabel(pdf, sizeKb));
    btn.title = pdf.worktree ? `${dir}${name} (${pdf.worktree})` : `${dir}${name}`;
    const badgeHtml = pdf.worktree
      ? `<span class="wt-badge" title="Git worktree: ${escapeHtml(pdf.worktree)}">${BRANCH_ICON_SVG}<span class="sr-only">git worktree </span><span class="wt-badge-text">${escapeHtml(pdf.worktree)}</span></span>`
      : '';
    btn.innerHTML = `
      <span class="pdf-option-left">
        <span class="pdf-option-dot"></span>
        <span class="pdf-option-path">${dir ? `<span class="pdf-option-dir">${escapeHtml(dir)}</span>` : ''}<span class="pdf-option-name">${escapeHtml(name)}</span></span>
        ${badgeHtml}
      </span>
      <span class="pdf-option-size">${escapeHtml(sizeKb)}</span>
    `;
    btn.addEventListener('click', async () => {
      setPickerOpen(false, { returnFocus: true });
      if (pdf.path === state.currentTarget) return;
      state.fileHandle = null;
      await openWorkspacePdfByPath(pdf.path);
    });
    pdfPickerMenu.appendChild(btn);
  });
}

// Annotation Persistence & Undo/Redo History
function updateHistoryButtons() {
  if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = state.redoStack.length === 0;
}

async function persistMutation(operation, extraArgs = {}) {
  const res = unwrapToolResult(
    await app.callServerTool({
      name: 'save_annotations',
      arguments: {
        pdfPath: state.currentTarget,
        sha256: state.currentSha256,
        fileName: state.currentFileName,
        operation,
        ...extraArgs,
      },
    })
  );
  if (res) {
    if (res.mtime) state.lastMtime = res.mtime;
    if (res.sha256) state.currentSha256 = res.sha256;
    if (Array.isArray(res.annotations)) {
      state.loadedComments = res.annotations;
    }
    updateCommentsToggleA11y();
    syncCapabilityGatedControls();
    renderCommentMarkersOnPages();
  }
  return res;
}

async function addCommentWithHistory(annotationPayload, recordHistory = true) {
  const res = await persistMutation('add', { annotation: annotationPayload });
  if (res?.comment && recordHistory) {
    state.undoStack.push({ action: 'add', comment: { ...res.comment } });
    state.redoStack.length = 0;
    updateHistoryButtons();
  }
  return res?.comment || null;
}

async function modifyCommentWithHistory(commentId, updates, previousSnapshot = null, recordHistory = true) {
  const before = previousSnapshot || state.loadedComments.find((c) => c.id === commentId) || null;
  const res = await persistMutation('modify', { commentId, updates });
  if (res?.comment && before && recordHistory) {
    state.undoStack.push({
      action: 'modify',
      id: commentId,
      before: { ...before },
      after: { ...res.comment },
    });
    state.redoStack.length = 0;
    updateHistoryButtons();
  }
  return res?.comment || null;
}

async function deleteCommentWithHistory(commentId, recordHistory = true) {
  const res = await persistMutation('delete', { commentId });
  if (res?.deleted && recordHistory) {
    state.undoStack.push({ action: 'delete', comment: { ...res.deleted } });
    state.redoStack.length = 0;
    updateHistoryButtons();
  }
}

async function handleUndo() {
  if (!state.undoStack.length) return;
  const op = state.undoStack.pop();
  if (op.action === 'add') {
    await persistMutation('delete', { commentId: op.comment.id });
    state.redoStack.push(op);
  } else if (op.action === 'delete') {
    await persistMutation('add', { annotation: op.comment });
    state.redoStack.push(op);
  } else if (op.action === 'modify') {
    await persistMutation('modify', {
      commentId: op.id,
      updates: {
        comment: op.before.comment === '' ? null : op.before.comment,
        type: op.before.type,
        replacement: op.before.replacement ?? null,
        status: op.before.status || 'open',
      },
    });
    state.redoStack.push(op);
  }
  updateHistoryButtons();
}

async function handleRedo() {
  if (!state.redoStack.length) return;
  const op = state.redoStack.pop();
  if (op.action === 'add') {
    await persistMutation('add', { annotation: op.comment });
    state.undoStack.push(op);
  } else if (op.action === 'delete') {
    await persistMutation('delete', { commentId: op.comment.id });
    state.undoStack.push(op);
  } else if (op.action === 'modify') {
    await persistMutation('modify', {
      commentId: op.id,
      updates: {
        comment: op.after.comment === '' ? null : op.after.comment,
        type: op.after.type,
        replacement: op.after.replacement ?? null,
        status: op.after.status || 'open',
      },
    });
    state.undoStack.push(op);
  }
  updateHistoryButtons();
}

if (undoBtn) undoBtn.addEventListener('click', handleUndo);
if (redoBtn) redoBtn.addEventListener('click', handleRedo);

// PDF.js Rendering Pipeline
function showEmptyState(titleText, descText) {
  if (emptyStateTitle && titleText) emptyStateTitle.textContent = titleText;
  if (emptyStateDesc && descText) emptyStateDesc.textContent = descText;
  if (emptyState) emptyState.style.display = 'flex';
  if (pagesContainer) {
    pagesContainer.style.display = 'none';
    pagesContainer.innerHTML = '';
  }
}

async function renderPdfBytes(bytes, initialPage = null) {
  const { pdfjsLib } = await ensurePdfJsReady();
  // Pass a copy so PDF.js worker transfer doesn't detach caller's Uint8Array
  const dataCopy = bytes.slice();
  const pdfDoc = await pdfjsLib.getDocument({ data: dataCopy }).promise;
  state.currentPdfDoc = pdfDoc;
  if (emptyState) emptyState.style.display = 'none';
  if (pagesContainer) pagesContainer.style.display = 'flex';
  await renderAllPages();
  if (initialPage && initialPage >= 1 && initialPage <= pdfDoc.numPages) {
    const pageEl = pagesContainer.querySelector(`.page-wrapper[data-page-num="${initialPage}"]`);
    if (pageEl) pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  return pdfDoc;
}

async function extractPdfTitle(pdfDoc) {
  try {
    const meta = await pdfDoc.getMetadata();
    return meta?.info?.Title || null;
  } catch {
    return null;
  }
}

async function renderAllPages() {
  if (!state.currentPdfDoc) return;
  const { pdfjsLib } = await ensurePdfJsReady();
  const thisGen = renderCoordinator.startNew();

  const rawWidth = viewerContainer.clientWidth;
  const containerWidth = rawWidth > 100
    ? rawWidth - 44
    : (window.innerWidth ? Math.max(window.innerWidth - 60, 250) : 400);

  pagesContainer.innerHTML = '';
  const numPages = state.currentPdfDoc.numPages;

  const pageWrappers = [];
  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const wrapper = document.createElement('div');
    wrapper.className = 'page-wrapper';
    wrapper.dataset.pageNum = String(pageNum);
    pagesContainer.appendChild(wrapper);
    pageWrappers.push(wrapper);
  }

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    if (!renderCoordinator.isActive(thisGen)) return;
    const page = await state.currentPdfDoc.getPage(pageNum);
    if (!renderCoordinator.isActive(thisGen)) return;

    const unscaled = page.getViewport({ scale: 1.0 });
    const scale = state.isFitWidth
      ? Math.min(Math.max(containerWidth / unscaled.width, 0.4), 2.5)
      : state.currentScale;
    const viewport = page.getViewport({ scale });

    const wrapper = pageWrappers[pageNum - 1];
    if (!wrapper) return;
    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;

    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-page-canvas';
    canvas.height = viewport.height;
    canvas.width = viewport.width;

    const annotationMode = pdfjsLib?.AnnotationMode?.DISABLE ?? 0;
    const renderTask = page.render({
      canvasContext: canvas.getContext('2d'),
      viewport,
      annotationMode,
    });
    renderCoordinator.addTask(renderTask);

    try {
      await renderTask.promise;
    } catch (err) {
      if (err?.name === 'RenderingCancelledException') return;
      throw err;
    }
    if (!renderCoordinator.isActive(thisGen)) return;

    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'textLayer';
    textLayerDiv.style.width = `${viewport.width}px`;
    textLayerDiv.style.height = `${viewport.height}px`;
    textLayerDiv.style.setProperty('--scale-factor', `${viewport.scale}`);

    const textContentSource = await page.getTextContent();
    if (!renderCoordinator.isActive(thisGen)) return;

    await pdfjsLib.renderTextLayer({
      textContentSource,
      container: textLayerDiv,
      viewport,
      textDivs: [],
    }).promise;
    if (!renderCoordinator.isActive(thisGen)) return;

    const overlay = document.createElement('div');
    overlay.className = 'selection-overlay';
    attachAreaSelectionHandlers(overlay, canvas, pageNum);

    wrapper.innerHTML = '';
    wrapper.appendChild(canvas);
    wrapper.appendChild(textLayerDiv);
    wrapper.appendChild(overlay);
  }

  if (!renderCoordinator.isActive(thisGen)) return;
  if (zoomLevelText) {
    zoomLevelText.textContent = state.isFitWidth ? 'Fit' : `${Math.round(state.currentScale * 100)}%`;
  }
  renderCommentMarkersOnPages();
}

// Entrypoint Load Flows (file vs aux_pane)
function applyResolvedWorkspaceMetadata(resolved) {
  if (!resolved) return;
  if (Array.isArray(resolved.workspacePdfs)) {
    state.availablePdfs = resolved.workspacePdfs;
  }
  if (resolved.matched) {
    state.currentTarget = resolved.pdfPath;
    state.currentFileName = resolved.fileName || state.currentFileName;
    state.lastMtime = resolved.mtime || null;
    state.currentSha256 = resolved.sha256 || state.currentSha256;
    state.primaryTexPath = resolved.primaryTexPath || null;
    state.companionTexFiles = Array.isArray(resolved.companionTexFiles) ? resolved.companionTexFiles : [];
    const matchedEntry = state.availablePdfs.find((p) => p.path === resolved.pdfPath) || {
      path: resolved.pdfPath,
      name: resolved.fileName,
      displayPath: resolved.displayPath,
      relPath: resolved.relPath,
      worktree: resolved.worktree,
      size: resolved.size,
    };
    updatePickerTrigger(matchedEntry);
  } else {
    state.currentTarget = null;
    state.primaryTexPath = null;
    state.companionTexFiles = [];
    updatePickerTrigger(null);
  }
  state.loadedComments = Array.isArray(resolved.annotations) ? resolved.annotations : [];
  updateCompanionTexChip();
  renderPickerMenu();
  updateCommentsToggleA11y();
  syncCapabilityGatedControls();
  renderCommentMarkersOnPages();
}

async function handleFileEntrypointLoad(fileHandle) {
  if (!fileHandle?.resourceUri) return;
  if (state.handledFileUri === fileHandle.resourceUri) return;
  state.handledFileUri = fileHandle.resourceUri;

  const myGen = ++state.loadGeneration;
  state.surface = 'file';
  state.fileHandle = fileHandle;
  state.currentFileName = fileHandle.name || 'document.pdf';
  if (pdfPickerFilename) pdfPickerFilename.textContent = state.currentFileName;

  try {
    const loaded = await loadPdfFromAntigravityFile(app, fileHandle, {
      onProgress: ({ loaded: done, total }) => {
        if (total > 0 && pdfPickerFilename) {
          pdfPickerFilename.textContent = `${state.currentFileName} (${Math.round((done / total) * 100)}%)`;
        }
      },
    });
    if (myGen !== state.loadGeneration) return;

    state.currentSha256 = loaded.sha256;
    if (loaded.source === 'chunked-fallback') {
      showBanner('File exceeded 10 MiB antigravity-file:// limit — loaded via local MCP chunked streaming.');
    } else {
      hideBanner();
    }

    const pdfDoc = await renderPdfBytes(loaded.bytes);
    if (myGen !== state.loadGeneration) return;

    if (loaded.resolvedWorkspace) {
      applyResolvedWorkspaceMetadata(loaded.resolvedWorkspace);
    } else {
      const pdfTitle = await extractPdfTitle(pdfDoc);
      const resolved = unwrapToolResult(
        await app.callServerTool({
          name: 'resolve_workspace_pdf',
          arguments: {
            sha256: loaded.sha256,
            fileName: fileHandle.name || undefined,
            title: pdfTitle || undefined,
            byteLength: loaded.bytes.byteLength,
          },
        })
      );
      if (myGen !== state.loadGeneration) return;
      applyResolvedWorkspaceMetadata(resolved);
    }
  } catch (err) {
    if (myGen !== state.loadGeneration) return;
    showEmptyState('Unable to Load PDF', err.message || 'Failed to stream PDF bytes.');
    if (err.code === 'OVERSIZED_PDF_FALLBACK_REQUIRED') {
      showBanner(err.message);
    }
  }
}

async function openWorkspacePdfByPath(pdfPath, initialPage = null) {
  if (!pdfPath) return;
  const myGen = ++state.loadGeneration;
  try {
    const resolved = unwrapToolResult(
      await app.callServerTool({
        name: 'resolve_workspace_pdf',
        arguments: { pdfPath },
      })
    );
    if (myGen !== state.loadGeneration) return;
    if (!resolved?.matched) {
      showEmptyState('PDF Not Found', `Could not locate ${pdfPath} in the active workspace.`);
      return;
    }
    state.currentFileName = resolved.fileName;
    const streamed = await streamWorkspacePdfChunks(app, resolved.pdfPath, {
      onProgress: ({ loaded, total }) => {
        if (total > 2 * 1024 * 1024 && pdfPickerFilename) {
          pdfPickerFilename.textContent = `${resolved.fileName} (${Math.round((loaded / total) * 100)}%)`;
        }
      },
    });
    if (myGen !== state.loadGeneration) return;
    state.currentSha256 = streamed.sha256;
    await renderPdfBytes(streamed.bytes, initialPage);
    if (myGen !== state.loadGeneration) return;
    applyResolvedWorkspaceMetadata(resolved);
  } catch (err) {
    if (myGen !== state.loadGeneration) return;
    showEmptyState('Error Loading Workspace PDF', err.message);
  }
}

async function refreshWorkspacePdfList(initialTarget = null, initialPage = null) {
  try {
    if (initialTarget?.matched && initialTarget.pdfPath) {
      await openWorkspacePdfByPath(initialTarget.pdfPath, initialPage);
      return;
    }
    const listing = unwrapToolResult(
      await app.callServerTool({
        name: 'list_workspace_pdfs',
        arguments: {},
      })
    );
    const pdfs = listing?.pdfs || [];
    state.availablePdfs = pdfs;
    if (!pdfs.length) {
      state.currentTarget = null;
      updatePickerTrigger(null);
      renderPickerMenu();
      showEmptyState(
        'No PDF Detected',
        'Compile a PDF in your workspace (e.g. via pdflatex, latexmk, or typst) or click any .pdf file in the file tree.'
      );
      return;
    }
    await openWorkspacePdfByPath(pdfs[0].path, initialPage);
  } catch (err) {
    showEmptyState('Workspace Scan Failed', err.message);
  }
}

// Selection, Markups & Popovers
function extractSelectionPayload(selection, pageWrapper) {
  const selectedText = selection?.toString?.().trim() || '';
  if (!selectedText || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const pageRect = pageWrapper.getBoundingClientRect();
  if (!pageRect || pageRect.width <= 0 || pageRect.height <= 0) return null;
  const rawRects = Array.from(range.getClientRects()).filter((r) => r && r.width > 1 && r.height > 1);
  if (!rawRects.length) return null;
  const textRects = rawRects
    .map((r) => ({
      xRatio: Math.max(0, Math.min(1, (r.left - pageRect.left) / pageRect.width)),
      yRatio: Math.max(0, Math.min(1, (r.top - pageRect.top) / pageRect.height)),
      wRatio: Math.max(0, Math.min(1, r.width / pageRect.width)),
      hRatio: Math.max(0, Math.min(1, r.height / pageRect.height)),
    }))
    .filter((r) => r.wRatio > 0 && r.hRatio > 0);
  if (!textRects.length) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of textRects) {
    minX = Math.min(minX, r.xRatio);
    minY = Math.min(minY, r.yRatio);
    maxX = Math.max(maxX, r.xRatio + r.wRatio);
    maxY = Math.max(maxY, r.yRatio + r.hRatio);
  }
  const unionRect = { xRatio: minX, yRatio: minY, wRatio: maxX - minX, hRatio: maxY - minY };
  const pageNum = Number.parseInt(pageWrapper.dataset?.pageNum, 10) || 1;
  return { pageNum, selectedText, textRects, bbox: unionRect };
}

function findTextRectsInLayer(pageWrapper, selectedText) {
  if (!pageWrapper || !selectedText || typeof selectedText !== 'string') return null;
  const needle = selectedText.replace(/\s+/g, ' ').trim();
  if (!needle) return null;
  const textLayer = pageWrapper.querySelector('.textLayer');
  if (!textLayer) return null;
  const spans = Array.from(textLayer.querySelectorAll('span'));
  if (!spans.length) return null;

  let fullText = '';
  const segments = [];
  for (const span of spans) {
    const node = span.firstChild;
    const txt = node && node.nodeType === 3 ? node.nodeValue : span.textContent;
    if (!txt) continue;
    const start = fullText.length;
    fullText += txt;
    segments.push({ node: node || span, start, end: fullText.length });
  }

  const normalizedChars = [];
  const indexMap = [];
  let lastWasSpace = true;
  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i];
    if (/\s/.test(ch)) {
      if (!lastWasSpace) {
        normalizedChars.push(' ');
        indexMap.push(i);
        lastWasSpace = true;
      }
    } else {
      normalizedChars.push(ch);
      indexMap.push(i);
      lastWasSpace = false;
    }
  }
  const normalizedText = normalizedChars.join('').trimEnd();
  const matchIdx = normalizedText.indexOf(needle);
  if (matchIdx === -1) return null;

  const rawStart = indexMap[matchIdx];
  const rawEnd = indexMap[matchIdx + needle.length - 1] + 1;
  const startSeg = segments.find((s) => rawStart >= s.start && rawStart < s.end);
  const endSeg = segments.find((s) => rawEnd > s.start && rawEnd <= s.end);
  if (!startSeg || !endSeg) return null;

  const startLen = startSeg.node.nodeValue ? startSeg.node.nodeValue.length : startSeg.node.textContent.length;
  const endLen = endSeg.node.nodeValue ? endSeg.node.nodeValue.length : endSeg.node.textContent.length;
  const range = document.createRange();
  range.setStart(startSeg.node, Math.max(0, Math.min(startLen, rawStart - startSeg.start)));
  range.setEnd(endSeg.node, Math.max(0, Math.min(endLen, rawEnd - endSeg.start)));
  const pageRect = pageWrapper.getBoundingClientRect();
  if (!pageRect || pageRect.width <= 0 || pageRect.height <= 0) return null;

  const rects = Array.from(range.getClientRects())
    .filter((r) => r && r.width > 1 && r.height > 1)
    .map((r) => ({
      xRatio: Math.max(0, Math.min(1, (r.left - pageRect.left) / pageRect.width)),
      yRatio: Math.max(0, Math.min(1, (r.top - pageRect.top) / pageRect.height)),
      wRatio: Math.max(0, Math.min(1, r.width / pageRect.width)),
      hRatio: Math.max(0, Math.min(1, r.height / pageRect.height)),
    }))
    .filter((r) => r.wRatio > 0 && r.hRatio > 0);
  return rects.length > 0 ? rects : null;
}

function attachAreaSelectionHandlers(overlay, canvas, pageNum) {
  let isDrawing = false, startX = 0, startY = 0, marquee = null;
  overlay.addEventListener('mousedown', (e) => {
    if (state.currentMode === 'note') {
      const rect = overlay.getBoundingClientRect();
      const xRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const yRatio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      openCommentPopup({
        type: 'note',
        page: pageNum,
        rect: { xRatio, yRatio, wRatio: 0.04, hRatio: 0.03 },
        x: e.clientX,
        y: e.clientY,
      });
      return;
    }
    if (state.currentMode !== 'area') return;
    isDrawing = true;
    const rect = overlay.getBoundingClientRect();
    startX = e.clientX - rect.left;
    startY = e.clientY - rect.top;
    marquee = document.createElement('div');
    marquee.className = 'marquee-box';
    overlay.appendChild(marquee);
  });
  overlay.addEventListener('mousemove', (e) => {
    if (!isDrawing || !marquee) return;
    const curX = e.clientX - overlay.getBoundingClientRect().left;
    const curY = e.clientY - overlay.getBoundingClientRect().top;
    marquee.style.left = `${Math.min(startX, curX)}px`;
    marquee.style.top = `${Math.min(startY, curY)}px`;
    marquee.style.width = `${Math.abs(curX - startX)}px`;
    marquee.style.height = `${Math.abs(curY - startY)}px`;
  });
  overlay.addEventListener('mouseup', async (e) => {
    if (!isDrawing || !marquee) return;
    isDrawing = false;
    const curX = e.clientX - overlay.getBoundingClientRect().left;
    const curY = e.clientY - overlay.getBoundingClientRect().top;
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);
    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    marquee.remove();
    marquee = null;
    if (width > 15 && height > 15) {
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = width;
      cropCanvas.height = height;
      cropCanvas.getContext('2d').drawImage(canvas, left, top, width, height, 0, 0, width, height);
      const bbox = {
        xRatio: left / overlay.clientWidth,
        yRatio: top / overlay.clientHeight,
        wRatio: width / overlay.clientWidth,
        hRatio: height / overlay.clientHeight,
      };
      await attachSelectionPill({ page: pageNum, bbox, selectedText: null });
      openCommentPopup({
        type: 'area',
        page: pageNum,
        imageB64: cropCanvas.toDataURL('image/png'),
        rect: bbox,
        x: e.clientX,
        y: e.clientY,
      });
    }
  });
}

document.addEventListener('mouseup', async (e) => {
  if (e.target?.closest?.('#comment-popup, .pin-tooltip, .pdf-comment-pin, header')) return;
  if (!TEXT_SPAN_TYPES.has(state.currentMode)) return;
  const selection = window.getSelection ? window.getSelection() : null;
  if (!selection || !selection.rangeCount || !selection.toString().trim()) return;
  const range = selection.getRangeAt(0);
  const anchorEl = range.commonAncestorContainer?.nodeType === 1
    ? range.commonAncestorContainer
    : range.commonAncestorContainer?.parentElement;
  const pageWrapper = e.target?.closest?.('.page-wrapper') || anchorEl?.closest?.('.page-wrapper');
  if (!pageWrapper) return;

  const extracted = extractSelectionPayload(selection, pageWrapper);
  if (!extracted) return;

  // Attach selection context pill on highlight/selection
  await attachSelectionPill({
    page: extracted.pageNum,
    bbox: extracted.bbox,
    selectedText: extracted.selectedText,
  });

  if (MARKUP_TYPES.has(state.currentMode)) {
    selection.removeAllRanges();
    const normalizedType = state.currentMode === 'strike' ? 'strikethrough' : state.currentMode;
    await addCommentWithHistory({
      page: extracted.pageNum,
      type: normalizedType,
      comment: '',
      selectedText: extracted.selectedText,
      textRects: extracted.textRects,
      rect: extracted.bbox,
    });
    return;
  }

  const clientRects = Array.from(range.getClientRects());
  const lastRect = clientRects[clientRects.length - 1];
  openCommentPopup({
    type: 'text',
    page: extracted.pageNum,
    selectedText: extracted.selectedText,
    textRects: extracted.textRects,
    rect: extracted.bbox,
    x: e.clientX || (lastRect ? lastRect.right : 120),
    y: e.clientY || (lastRect ? lastRect.bottom : 120),
  });
});

function openCommentPopup(info) {
  state.pendingComment = info;
  if (info.type === 'strike' || info.type === 'strikethrough') {
    popupTitle.textContent = 'Add Strikethrough Annotation';
    popupReplacementGroup.style.display = 'block';
    popupReplacementInput.value = '';
    popupPreview.innerHTML = `Strike: <span class="strike-text">"${escapeHtml(info.selectedText || '')}"</span>`;
  } else if (info.type === 'underline') {
    popupTitle.textContent = 'Add Underline Annotation';
    popupReplacementGroup.style.display = 'none';
    popupPreview.textContent = `"${info.selectedText || ''}"`;
  } else if (info.type === 'highlight') {
    popupTitle.textContent = 'Add Highlight Annotation';
    popupReplacementGroup.style.display = 'none';
    popupPreview.textContent = `"${info.selectedText || ''}"`;
  } else if (info.type === 'note') {
    popupTitle.textContent = 'Add Sticky Note';
    popupReplacementGroup.style.display = 'none';
    popupPreview.textContent = `Drop sticky note on page ${info.page}`;
  } else if (info.type === 'area') {
    popupTitle.textContent = 'Add Visual Snip Comment';
    popupReplacementGroup.style.display = 'none';
    popupPreview.innerHTML = `<img src="${info.imageB64}" alt="Snip Preview" />`;
  } else {
    popupTitle.textContent = 'Add Text Highlight Comment';
    popupReplacementGroup.style.display = 'none';
    popupPreview.textContent = `"${info.selectedText || ''}"`;
  }
  popupPageBadge.textContent = `Page ${info.page}`;
  popupInput.value = '';
  popupInput.placeholder = MARKUP_TYPES.has(info.type)
    ? 'Optional note for markup...'
    : 'Type instruction for Antigravity...';
  commentPopup.style.display = 'flex';
  const pad = 12;
  commentPopup.style.left = `${Math.min(window.innerWidth - 310 - pad, Math.max(pad, (info.x || 120) + 10))}px`;
  commentPopup.style.top = `${Math.min(window.innerHeight - 250 - pad, Math.max(pad, (info.y || 120) + 10))}px`;
  popupInput.focus();
}

popupCloseBtn.addEventListener('click', () => {
  commentPopup.style.display = 'none';
  state.pendingComment = null;
  window.getSelection?.()?.removeAllRanges();
});

if (popupAttachBtn) {
  popupAttachBtn.addEventListener('click', async () => {
    const info = state.pendingComment;
    if (!info) return;
    await attachSelectionPill({
      page: info.page,
      bbox: info.rect || info.textRects?.[0] || { xRatio: 0, yRatio: 0, wRatio: 1, hRatio: 0.1 },
      selectedText: info.selectedText || null,
    });
    commentPopup.style.display = 'none';
    state.pendingComment = null;
    window.getSelection?.()?.removeAllRanges();
  });
}

popupSubmitBtn.addEventListener('click', async () => {
  const commentText = popupInput.value.trim();
  const info = state.pendingComment;
  if (!info) return;
  if (!commentText && !MARKUP_TYPES.has(info.type)) return;
  popupSubmitBtn.disabled = true;
  popupSubmitBtn.textContent = 'Saving...';
  try {
    const isStrike = info.type === 'strike' || info.type === 'strikethrough';
    const created = await addCommentWithHistory({
      page: info.page,
      type: info.type || 'text',
      comment: commentText,
      selectedText: info.selectedText || null,
      textRects: info.textRects || null,
      rect: info.rect || null,
      imageB64: info.imageB64 || null,
      replacement: isStrike ? (popupReplacementInput.value.trim() || null) : null,
    });
    if (created?.texLocation) {
      await attachSelectionPill({
        page: created.page,
        bbox: created.rect || created.textRects?.[0],
        selectedText: created.selectedText,
        texLocation: created.texLocation,
      });
    }
    commentPopup.style.display = 'none';
    state.pendingComment = null;
    window.getSelection?.()?.removeAllRanges();
  } catch (err) {
    showBanner(`Failed to save annotation: ${err.message}`);
  } finally {
    popupSubmitBtn.disabled = false;
    popupSubmitBtn.textContent = 'Save Annotation';
  }
});

function calculatePopoverPosition({ overlayWidth, overlayHeight, rects, boxWidth = 290, boxHeight = 135, padding = 12, viewportBounds = null }) {
  let topY = Infinity, bottomY = -Infinity;
  const lastRect = rects[rects.length - 1];
  for (const r of rects) {
    const rTop = r.yRatio * overlayHeight;
    const rBottom = (r.yRatio + r.hRatio) * overlayHeight;
    if (rTop < topY) topY = rTop;
    if (rBottom > bottomY) bottomY = rBottom;
  }
  const anchorX = ((lastRect.xRatio ?? 0) + (lastRect.wRatio ?? 0)) * overlayWidth;
  const GAP = 8;
  const viewTop = viewportBounds ? Math.max(padding, viewportBounds.top + padding) : padding;
  const viewBottom = viewportBounds ? Math.min(overlayHeight - padding, viewportBounds.bottom - padding) : overlayHeight - padding;
  const spaceAbove = topY - viewTop;
  const spaceBelow = viewBottom - bottomY;
  const neededHeight = boxHeight + GAP;

  let placement = 'below';
  let boxTop = bottomY + GAP;
  if (spaceBelow < neededHeight && spaceAbove >= neededHeight) {
    placement = 'above';
    boxTop = topY - GAP - boxHeight;
  } else if (spaceBelow < neededHeight && spaceAbove < neededHeight) {
    placement = spaceAbove > spaceBelow ? 'above' : 'below';
    boxTop = placement === 'above' ? topY - GAP - boxHeight : bottomY + GAP;
  }
  boxTop = Math.max(padding, Math.min(overlayHeight - boxHeight - padding, boxTop));
  const boxLeft = Math.max(padding, Math.min(overlayWidth - boxWidth - padding, anchorX - boxWidth / 2));
  const arrowX = Math.max(16, Math.min(boxWidth - 16, anchorX - boxLeft));
  return { placement, boxLeft, boxTop, arrowX };
}

function activatePopover(pin, tooltip) {
  const commentId = pin.dataset?.commentId || tooltip.dataset?.commentId;
  const isCurrentlyActive = tooltip.classList.contains('active');
  document.querySelectorAll('.pin-tooltip.active').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.pdf-comment-pin.pin-active').forEach((el) => el.classList.remove('pin-active'));
  document.querySelectorAll('.pin-parent-active').forEach((el) => el.classList.remove('pin-parent-active'));
  if (!isCurrentlyActive) {
    tooltip.classList.add('active', 'pin-visible');
    pin.classList.add('pin-active', 'pin-visible');
    if (commentId) {
      document.querySelectorAll(`.mark-${commentId}`).forEach((el) => el.classList.add('pin-parent-active', 'highlight'));
    }
  }
}

function createPopover({ comment, index, targetRects, overlay, isAi, isNote }) {
  const pin = document.createElement('div');
  if (isNote) {
    pin.className = `pdf-comment-pin pin-note ${isAi ? 'ai-pin' : ''}`;
    pin.innerHTML = `<span>#${index + 1}</span>`;
  } else {
    pin.className = `pdf-comment-anchor mark-pin-${comment.id}`;
  }
  pin.dataset.commentId = comment.id;

  const authorText = comment.author || (isAi ? 'Antigravity AI' : 'User');
  const authorLabel = isAi ? `🤖 ${escapeHtml(authorText)}` : `👤 ${escapeHtml(authorText)}`;
  const isTextSpan = TEXT_SPAN_TYPES.has(comment.type || 'text');
  const typeSwitcherHtml = isTextSpan
    ? `<div class="pin-type-switcher" title="Change markup style">
        <button class="pin-type-btn ${['highlight', 'text'].includes(comment.type) ? 'active' : ''}" data-type="highlight" title="Highlight">H</button>
        <button class="pin-type-btn ${comment.type === 'underline' ? 'active' : ''}" data-type="underline" title="Underline">U</button>
        <button class="pin-type-btn ${['strikethrough', 'strike'].includes(comment.type) ? 'active' : ''}" data-type="strikethrough" title="Strikethrough">S</button>
      </div>`
    : '';
  const hasComment = Boolean(comment.comment && comment.comment.trim());
  const commentHtml = hasComment
    ? escapeHtml(comment.comment)
    : '<span class="pin-comment-placeholder">Click to add note...</span>';
  const replacementHtml = comment.replacement
    ? `<div class="pin-replacement-row">→ <span class="replacement-text">${escapeHtml(comment.replacement)}</span></div>`
    : '';
  const texBadgeHtml = comment.texLocation
    ? `<button type="button" class="pin-tex-link" title="Open ${escapeHtml(comment.texLocation.relTexFile || comment.texLocation.texFile)} at line ${comment.texLocation.lineStart}">📄 ${escapeHtml(comment.texLocation.relTexFile || 'source.tex')}:L${comment.texLocation.lineStart}</button>`
    : '';

  const canUpdateContext = Boolean(state.connected && app.getHostCapabilities()?.updateModelContext);
  const attachBtnHtml = canUpdateContext
    ? '<button class="pin-tooltip-attach" title="Attach to chat prompt">📎</button>'
    : '';

  const tooltip = document.createElement('div');
  tooltip.className = 'pin-tooltip';
  tooltip.dataset.commentId = comment.id;
  tooltip.innerHTML = `
    <div class="pin-tooltip-header">
      <span class="pin-tooltip-author ${isAi ? 'ai-author' : 'user-author'}">${authorLabel}</span>
      <div class="pin-tooltip-header-actions">
        <span class="pin-tooltip-meta">P${comment.page} • ${(comment.type || 'text').toUpperCase()}</span>
        ${typeSwitcherHtml}
        ${attachBtnHtml}
        <button class="pin-tooltip-delete" title="Delete annotation">🗑️</button>
        <button class="pin-tooltip-close" title="Close">✕</button>
      </div>
    </div>
    <div class="pin-tooltip-body" title="Click to edit comment">
      ${replacementHtml}
      <div class="pin-comment-display"><span class="pin-comment-text">${commentHtml}</span><span class="pin-edit-icon" title="Edit">✏️</span></div>
    </div>
    ${texBadgeHtml}
    <div class="pin-edit-form" style="display: none;">
      <textarea class="pin-edit-textarea" rows="2" placeholder="Update comment...">${escapeHtml(comment.comment || '')}</textarea>
      <div class="pin-edit-actions"><button class="pin-save-btn" type="button">Save</button><button class="pin-cancel-btn" type="button">Cancel</button></div>
    </div>`;

  tooltip.addEventListener('click', (e) => e.stopPropagation());
  const updatePosition = () => {
    if (!overlay.clientWidth || !overlay.clientHeight) return;
    let viewportBounds = null;
    try {
      const viewerRect = viewerContainer.getBoundingClientRect();
      const overlayRect = overlay.getBoundingClientRect();
      const visibleTop = Math.max(0, viewerRect.top - overlayRect.top);
      const visibleBottom = Math.min(overlay.clientHeight, viewerRect.bottom - overlayRect.top);
      if (visibleBottom > visibleTop) viewportBounds = { top: visibleTop, bottom: visibleBottom };
    } catch {}
    const pos = calculatePopoverPosition({
      overlayWidth: overlay.clientWidth,
      overlayHeight: overlay.clientHeight,
      rects: targetRects,
      viewportBounds,
    });
    tooltip.style.left = `${pos.boxLeft}px`;
    tooltip.style.top = `${pos.boxTop}px`;
    tooltip.style.setProperty('--arrow-x', `${pos.arrowX}px`);
    tooltip.classList.toggle('tooltip-below', pos.placement === 'below');
    tooltip.classList.toggle('tooltip-above', pos.placement === 'above');
    tooltip.classList.toggle('tooltip-left', pos.boxLeft <= 16);
    tooltip.classList.toggle('tooltip-right', pos.boxLeft >= overlay.clientWidth - 290 - 16);
  };
  tooltip._updatePosition = updatePosition;
  updatePosition();

  tooltip.querySelectorAll('.pin-type-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nextType = btn.dataset.type;
      if (!nextType || nextType === comment.type) return;
      await modifyCommentWithHistory(comment.id, { type: nextType }, { ...comment });
    });
  });

  const texLinkBtn = tooltip.querySelector('.pin-tex-link');
  if (texLinkBtn && comment.texLocation?.texFile) {
    texLinkBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await openWorkspaceFileInAuxPane(app, comment.texLocation.texFile);
    });
  }

  const attachBtn = tooltip.querySelector('.pin-tooltip-attach');
  if (attachBtn) {
    attachBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await attachSelectionPill({
        page: comment.page,
        bbox: comment.rect || targetRects[0],
        selectedText: comment.selectedText || comment.comment || null,
        texLocation: comment.texLocation || null,
      });
    });
  }

  const delBtn = tooltip.querySelector('.pin-tooltip-delete');
  if (delBtn) {
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteCommentWithHistory(comment.id);
    });
  }

  tooltip.querySelector('.pin-tooltip-close').addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.showAllBoxes) tooltip.classList.add('box-hidden');
    tooltip.classList.remove('active', 'pin-visible');
    pin.classList.remove('pin-active');
    document.querySelectorAll(`.mark-${comment.id}`).forEach((el) => el.classList.remove('pin-parent-active', 'highlight'));
    if (!pin.matches(':hover') && !isNote) pin.classList.remove('pin-visible');
  });

  const bodyEl = tooltip.querySelector('.pin-tooltip-body');
  const formEl = tooltip.querySelector('.pin-edit-form');
  const textarea = tooltip.querySelector('.pin-edit-textarea');
  const saveBtn = tooltip.querySelector('.pin-save-btn');
  const cancelBtn = tooltip.querySelector('.pin-cancel-btn');

  const enterEdit = () => {
    bodyEl.style.display = 'none';
    formEl.style.display = 'flex';
    textarea.value = comment.comment || '';
    textarea.focus();
    textarea.select();
  };
  const exitEdit = () => {
    formEl.style.display = 'none';
    bodyEl.style.display = 'block';
  };
  bodyEl.addEventListener('click', (e) => {
    e.stopPropagation();
    enterEdit();
  });
  cancelBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    exitEdit();
  });

  const saveEdit = async () => {
    const newText = textarea.value.trim();
    const isMarkup = MARKUP_TYPES.has(comment.type);
    if (!newText && !isMarkup) {
      exitEdit();
      return;
    }
    if (newText === (comment.comment || '')) {
      exitEdit();
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
    try {
      await modifyCommentWithHistory(comment.id, { comment: newText === '' ? null : newText }, { ...comment });
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
      exitEdit();
    }
  };
  saveBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    saveEdit();
  });
  textarea.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      exitEdit();
    }
  });

  let hideTimer = null;
  const showPin = () => {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    updatePosition();
    tooltip.classList.add('pin-visible');
    if (isNote) pin.classList.add('pin-visible');
    document.querySelectorAll(`.mark-${comment.id}`).forEach((el) => el.classList.add('highlight'));
  };
  const hidePin = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!pin.matches(':hover') && !tooltip.matches(':hover') && !tooltip.classList.contains('active')) {
        const anyMark = Array.from(document.querySelectorAll(`.mark-${comment.id}`)).some((el) => el.matches(':hover'));
        if (!anyMark) {
          tooltip.classList.remove('pin-visible');
          if (isNote && !pin.classList.contains('pin-active')) pin.classList.remove('pin-visible');
          document.querySelectorAll(`.mark-${comment.id}`).forEach((el) => el.classList.remove('highlight'));
        }
      }
    }, 120);
  };
  const activate = () => {
    updatePosition();
    activatePopover(pin, tooltip);
  };

  pin.addEventListener('mouseenter', showPin);
  pin.addEventListener('mouseleave', hidePin);
  tooltip.addEventListener('mouseenter', showPin);
  tooltip.addEventListener('mouseleave', hidePin);
  pin.addEventListener('click', (e) => {
    e.stopPropagation();
    activate();
  });

  return { pin, tooltip, showPin, hidePin, activate };
}

function formatCommentsToggleLabel(count, isShowing) {
  const n = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
  const noun = n === 1 ? 'comment' : 'comments';
  return isShowing ? `Hide all ${n} ${noun}` : `Show all ${n} ${noun}`;
}

function updateCommentsToggleA11y() {
  const count = state.loadedComments.length;
  const isShowing = Boolean(state.showAllBoxes);
  if (commentsCount) commentsCount.textContent = String(count);
  if (commentsToggleBtn) {
    commentsToggleBtn.classList.toggle('active', isShowing);
    commentsToggleBtn.setAttribute('aria-pressed', isShowing ? 'true' : 'false');
    commentsToggleBtn.setAttribute('aria-label', formatCommentsToggleLabel(count, isShowing));
    commentsToggleBtn.title = isShowing ? 'Hide comment boxes (show on hover)' : 'Display all comment boxes on page';
  }
}

function renderCommentMarkersOnPages() {
  document
    .querySelectorAll(
      '.pdf-comment-box, .pdf-comment-pin, .pdf-comment-anchor, .pin-tooltip, .pdf-text-highlight, .pdf-text-strike, .pdf-text-underline, .pdf-comment-note'
    )
    .forEach((el) => el.remove());

  state.loadedComments.forEach((c, idx) => {
    const pageWrapper = document.querySelector(`.page-wrapper[data-page-num="${c.page}"]`);
    if (!pageWrapper) return;
    const overlay = pageWrapper.querySelector('.selection-overlay');
    if (!overlay || !overlay.clientWidth || !overlay.clientHeight) return;

    const isAi = Boolean(c.author && /ai|llm|assistant|agent|antigravity/i.test(c.author));
    const isNote = c.type === 'note';
    const isTextSpan = TEXT_SPAN_TYPES.has(c.type || 'text');

    if (c.type === 'area' && c.rect) {
      const box = document.createElement('div');
      box.className = `pdf-comment-box mark-${c.id}`;
      box.style.left = `${c.rect.xRatio * overlay.clientWidth}px`;
      box.style.top = `${c.rect.yRatio * overlay.clientHeight}px`;
      box.style.width = `${c.rect.wRatio * overlay.clientWidth}px`;
      box.style.height = `${c.rect.hRatio * overlay.clientHeight}px`;
      const { pin, tooltip, showPin, hidePin, activate } = createPopover({
        comment: c,
        index: idx,
        targetRects: [c.rect],
        overlay,
        isAi,
        isNote: false,
      });
      pin.classList.add(`mark-pin-${c.id}`);
      pin.style.left = `${c.rect.xRatio * overlay.clientWidth}px`;
      pin.style.top = `${c.rect.yRatio * overlay.clientHeight}px`;
      box.addEventListener('mouseenter', showPin);
      box.addEventListener('mouseleave', hidePin);
      box.addEventListener('click', (e) => {
        e.stopPropagation();
        activate();
      });
      overlay.appendChild(box);
      overlay.appendChild(pin);
      overlay.appendChild(tooltip);
    } else if (isNote || (!isTextSpan && c.rect && !c.textRects?.length)) {
      const rawX = (c.rect?.xRatio ?? 0.88) * overlay.clientWidth;
      const rawY = (c.rect?.yRatio ?? 0.08) * overlay.clientHeight;
      const x = Math.max(22, Math.min(overlay.clientWidth - 35, rawX));
      const y = Math.max(14, Math.min(overlay.clientHeight - 16, rawY));
      const noteRect = {
        xRatio: Math.max(0, (x - 12) / overlay.clientWidth),
        yRatio: Math.max(0, (y - 12) / overlay.clientHeight),
        wRatio: 24 / overlay.clientWidth,
        hRatio: 24 / overlay.clientHeight,
      };
      const { pin, tooltip } = createPopover({
        comment: c,
        index: idx,
        targetRects: [noteRect],
        overlay,
        isAi,
        isNote: true,
      });
      pin.classList.add(`mark-${c.id}`, `mark-pin-${c.id}`);
      pin.style.left = `${x}px`;
      pin.style.top = `${y}px`;
      overlay.appendChild(pin);
      overlay.appendChild(tooltip);
    } else {
      const resolvedTextRects = c.textRects?.length
        ? c.textRects
        : (c.rect ? [c.rect] : findTextRectsInLayer(pageWrapper, c.selectedText));
      if (resolvedTextRects?.length) {
        const markClass =
          c.type === 'strike' || c.type === 'strikethrough'
            ? 'pdf-text-strike'
            : (c.type === 'underline' ? 'pdf-text-underline' : 'pdf-text-highlight');
        const { pin, tooltip, showPin, hidePin, activate } = createPopover({
          comment: c,
          index: idx,
          targetRects: resolvedTextRects,
          overlay,
          isAi,
          isNote: false,
        });
        pin.classList.add(`mark-pin-${c.id}`);
        const lastRect = resolvedTextRects[resolvedTextRects.length - 1];
        pin.style.left = `${(lastRect.xRatio + lastRect.wRatio) * overlay.clientWidth}px`;
        pin.style.top = `${lastRect.yRatio * overlay.clientHeight}px`;
        resolvedTextRects.forEach((r) => {
          const mark = document.createElement('div');
          mark.className = `${markClass} mark-${c.id}`;
          mark.style.left = `${r.xRatio * overlay.clientWidth}px`;
          mark.style.top = `${r.yRatio * overlay.clientHeight}px`;
          mark.style.width = `${r.wRatio * overlay.clientWidth}px`;
          mark.style.height = `${r.hRatio * overlay.clientHeight}px`;
          mark.addEventListener('mouseenter', showPin);
          mark.addEventListener('mouseleave', hidePin);
          mark.addEventListener('click', (e) => {
            e.stopPropagation();
            activate();
          });
          overlay.appendChild(mark);
        });
        overlay.appendChild(pin);
        overlay.appendChild(tooltip);
      } else if (c.comment || c.selectedText) {
        const rawX = 0.88 * overlay.clientWidth;
        const rawY = Math.min(0.9, 0.08 + idx * 0.04) * overlay.clientHeight;
        const x = Math.max(22, Math.min(overlay.clientWidth - 35, rawX));
        const y = Math.max(14, Math.min(overlay.clientHeight - 16, rawY));
        const fallbackRect = {
          xRatio: Math.max(0, (x - 12) / overlay.clientWidth),
          yRatio: Math.max(0, (y - 12) / overlay.clientHeight),
          wRatio: 24 / overlay.clientWidth,
          hRatio: 24 / overlay.clientHeight,
        };
        const { pin, tooltip } = createPopover({
          comment: c,
          index: idx,
          targetRects: [fallbackRect],
          overlay,
          isAi,
          isNote: true,
        });
        pin.classList.add(`mark-${c.id}`, `mark-pin-${c.id}`);
        pin.style.left = `${x}px`;
        pin.style.top = `${y}px`;
        overlay.appendChild(pin);
        overlay.appendChild(tooltip);
      }
    }
  });
  if (state.showAllBoxes) document.body.classList.add('show-all-comments');
}

// Toolbar Mode, Zoom, Picker & Keyboard Bindings
function setMode(mode) {
  const normalizedMode = mode === 'strike' ? 'strikethrough' : mode;
  state.currentMode = normalizedMode;
  const activeBtnId = normalizedMode === 'strikethrough' ? 'mode-strike-btn' : `mode-${normalizedMode}-btn`;
  [modeTextBtn, modeHighlightBtn, modeUnderlineBtn, modeStrikeBtn, modeNoteBtn, modeAreaBtn].forEach((btn) => {
    if (btn) {
      const isActive = btn.id === activeBtnId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  });
  viewerContainer.classList.toggle('snip-mode', normalizedMode === 'area');
  viewerContainer.classList.toggle('note-mode', normalizedMode === 'note');
}

if (modeTextBtn) modeTextBtn.addEventListener('click', () => setMode('text'));
if (modeHighlightBtn) modeHighlightBtn.addEventListener('click', () => setMode('highlight'));
if (modeUnderlineBtn) modeUnderlineBtn.addEventListener('click', () => setMode('underline'));
if (modeStrikeBtn) modeStrikeBtn.addEventListener('click', () => setMode('strikethrough'));
if (modeNoteBtn) modeNoteBtn.addEventListener('click', () => setMode('note'));
if (modeAreaBtn) modeAreaBtn.addEventListener('click', () => setMode('area'));

if (commentsToggleBtn) {
  commentsToggleBtn.addEventListener('click', () => {
    state.showAllBoxes = !state.showAllBoxes;
    document.body.classList.toggle('show-all-comments', state.showAllBoxes);
    if (state.showAllBoxes) {
      document.querySelectorAll('.pin-tooltip.box-hidden').forEach((el) => el.classList.remove('box-hidden'));
      document.querySelectorAll('.pin-tooltip').forEach((el) => {
        if (typeof el._updatePosition === 'function') el._updatePosition();
      });
    }
    updateCommentsToggleA11y();
  });
}

if (zoomInBtn) {
  zoomInBtn.addEventListener('click', async () => {
    state.isFitWidth = false;
    state.currentScale = Math.min(state.currentScale + 0.15, 3.0);
    await renderAllPages();
  });
}

if (zoomOutBtn) {
  zoomOutBtn.addEventListener('click', async () => {
    state.isFitWidth = false;
    state.currentScale = Math.max(state.currentScale - 0.15, 0.4);
    await renderAllPages();
  });
}

if (refreshBtn) {
  refreshBtn.addEventListener('click', async () => {
    if (state.fileHandle?.resourceUri && !state.currentTarget) {
      state.handledFileUri = null;
      await handleFileEntrypointLoad(state.fileHandle);
    } else if (state.currentTarget) {
      await openWorkspacePdfByPath(state.currentTarget);
    } else {
      await refreshWorkspacePdfList();
    }
  });
}

if (pdfPickerTrigger) {
  pdfPickerTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    setPickerOpen(!state.pickerOpen);
  });
  pdfPickerTrigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!state.pickerOpen) setPickerOpen(true, { focusTarget: 'selected' });
      else focusPickerOption(0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!state.pickerOpen) setPickerOpen(true, { focusTarget: 'last' });
      else focusPickerOption(getPickerOptions().length - 1);
    } else if (e.key === 'Home' && state.pickerOpen) {
      e.preventDefault();
      focusPickerOption(0);
    } else if (e.key === 'End' && state.pickerOpen) {
      e.preventDefault();
      focusPickerOption(getPickerOptions().length - 1);
    } else if (e.key === 'Escape' && state.pickerOpen) {
      e.preventDefault();
      setPickerOpen(false, { returnFocus: true });
    }
  });
}

if (pdfPickerMenu) {
  pdfPickerMenu.addEventListener('keydown', (e) => {
    if (!state.pickerOpen) return;
    const options = getPickerOptions();
    if (!options.length && e.key !== 'Escape') return;
    const currentIdx = options.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusPickerOption(currentIdx === -1 ? 0 : currentIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusPickerOption(currentIdx === -1 ? options.length - 1 : currentIdx - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusPickerOption(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusPickerOption(options.length - 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setPickerOpen(false, { returnFocus: true });
    } else if (e.key === 'Tab') {
      setPickerOpen(false);
    }
  });
}

document.addEventListener('click', (e) => {
  if (state.pickerOpen && pdfPicker && !pdfPicker.contains(e.target)) {
    setPickerOpen(false);
  }
  if (state.showAllBoxes) return;
  if (
    !e.target.closest(
      '.pdf-comment-pin, .pdf-comment-anchor, .pdf-text-highlight, .pdf-text-underline, .pdf-comment-box, .pdf-text-strike, .pin-tooltip'
    )
  ) {
    document.querySelectorAll('.pin-tooltip.active, .pin-tooltip.pin-visible').forEach((el) => {
      if (!el.matches(':hover')) el.classList.remove('active', 'pin-visible');
    });
    document.querySelectorAll('.pdf-comment-pin.pin-active').forEach((el) => el.classList.remove('pin-active'));
    document.querySelectorAll('.pin-parent-active').forEach((el) => el.classList.remove('pin-parent-active'));
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.pickerOpen) {
    e.preventDefault();
    setPickerOpen(false, { returnFocus: true });
    return;
  }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) handleRedo();
    else handleUndo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    handleRedo();
  }
});

let resizeTimer = null;
window.addEventListener('resize', () => {
  if (!state.isFitWidth || !state.currentPdfDoc) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderAllPages, 100);
});

// Live Hot-Reload Polling for Workspace PDFs (pdflatex / typst watch)
async function pollWorkspacePdfHotReload() {
  if (!state.connected || !state.currentTarget) return;
  try {
    const resolved = unwrapToolResult(
      await app.callServerTool({
        name: 'resolve_workspace_pdf',
        arguments: { pdfPath: state.currentTarget },
      })
    );
    if (resolved?.matched && resolved.mtime && state.lastMtime && resolved.mtime > state.lastMtime) {
      state.lastMtime = resolved.mtime;
      await openWorkspacePdfByPath(state.currentTarget);
    }
  } catch {}
}

// Register MCP App lifecycle listeners BEFORE calling app.connect()
app.addEventListener('hostcontextchanged', (ctx) => {
  applyHostContext(ctx);
});

app.addEventListener('toolinput', (params) => {
  const args = params?.arguments || {};
  if (args.file && typeof args.file === 'object' && args.file.resourceUri) {
    handleFileEntrypointLoad(args.file);
  }
});

app.addEventListener('toolresult', (result) => {
  if (result?.isError) {
    const msg = result.content?.[0]?.text || 'Tool invocation failed';
    showEmptyState('Error', msg);
    return;
  }
  const sc = result?.structuredContent || null;
  if (sc?.surface === 'file' && sc.file?.resourceUri) {
    handleFileEntrypointLoad(sc.file);
    return;
  }
  if (sc?.surface === 'aux_pane') {
    state.surface = 'aux_pane';
    if (Array.isArray(sc.workspacePdfs)) {
      state.availablePdfs = sc.workspacePdfs;
    }
    refreshWorkspacePdfList(sc.target || null, sc.initialPage || null);
  }
});

// Connect to Antigravity MCP App Host
(async () => {
  try {
    await app.connect();
    state.connected = true;
    applyHostContext(app.getHostContext());
    setInterval(pollWorkspacePdfHotReload, 2500);
  } catch (err) {
    console.warn('MCP App host handshake unavailable (standalone preview):', err);
  }
})();
