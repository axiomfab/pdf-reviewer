import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import {
  addPdfComment,
  clearPdfComments,
  deletePdfComment,
  listPdfComments,
  modifyPdfComment,
} from '../sidecars/panel/pdf_annotations.mjs';
import {
  findGitWorktrees,
  findWorkspacePdfs,
  isPathInsideWorkspace,
  resolveTargetPdf,
  resolveWorkspaceRoot,
} from '../sidecars/panel/main.mjs';

export const MAX_HOST_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB antigravity-file:// cap
export const DEFAULT_CHUNK_BYTES = 512 * 1024; // 512 KiB raw (~683 KiB base64 < 1 MiB CallToolResult cap)
export const MAX_CHUNK_BYTES = 768 * 1024; // 768 KiB raw (~1.0 MiB base64 ceiling)

const SHA256_RE = /^[a-f0-9]{64}$/i;
const IGNORED_TEX_DIRS = new Set(['node_modules', '.git', '.vscode', '.idea']);

/**
 * Computes a lowercase hex SHA-256 digest for a Buffer or Uint8Array.
 * @param {Buffer | Uint8Array} bytes
 * @returns {string}
 */
export function computeBufferSha256(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('CRITICAL: bytes must be a Buffer or Uint8Array');
  }
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Computes a lowercase hex SHA-256 digest for a file on disk.
 * @param {string} filePath
 * @returns {string}
 */
export function computeFileSha256(filePath) {
  if (!filePath || typeof filePath !== 'string' || !existsSync(filePath)) {
    throw new Error(`CRITICAL: Cannot hash non-existent file: ${filePath}`);
  }
  return computeBufferSha256(readFileSync(filePath));
}

/**
 * Returns the companion `.annotations.json` path alongside a workspace PDF,
 * or inside PLUGIN_DATA / OS temp storage when only an external SHA-256 is known.
 * @param {string | null} pdfPath
 * @param {string | null} [sha256=null]
 * @returns {string | null}
 */
export function getAnnotationsSidecarPath(pdfPath, sha256 = null) {
  if (pdfPath && typeof pdfPath === 'string') {
    const resolved = resolve(pdfPath);
    const stem = resolved.replace(/\.pdf$/i, '');
    return `${stem}.annotations.json`;
  }
  if (sha256 && typeof sha256 === 'string' && SHA256_RE.test(sha256.trim())) {
    const baseDir = process.env.PLUGIN_DATA
      ? resolve(process.env.PLUGIN_DATA, 'annotations')
      : join(tmpdir(), 'pdf-reviewer-annotations');
    mkdirSync(baseDir, { recursive: true });
    return join(baseDir, `${sha256.trim().toLowerCase()}.annotations.json`);
  }
  return null;
}

/**
 * Reads saved annotations from a `.annotations.json` sidecar file if present.
 * @param {string | null} annotationsPath
 * @returns {Array<Record<string, unknown>>}
 */
export function readSidecarAnnotations(annotationsPath) {
  if (!annotationsPath || !existsSync(annotationsPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(annotationsPath, 'utf8'));
    if (Array.isArray(raw)) return raw;
    if (raw && Array.isArray(raw.annotations)) return raw.annotations;
  } catch {}
  return [];
}

/**
 * Writes structured annotations and companion metadata to `.annotations.json`.
 * @param {string} annotationsPath
 * @param {Record<string, unknown>} payload
 * @returns {void}
 */
export function writeSidecarAnnotations(annotationsPath, payload) {
  if (!annotationsPath || typeof annotationsPath !== 'string') {
    throw new Error('CRITICAL: annotationsPath must be a non-empty string');
  }
  mkdirSync(dirname(annotationsPath), { recursive: true });
  const record = {
    version: 1,
    pdfPath: payload.pdfPath || null,
    sha256: payload.sha256 || null,
    companionTexFiles: Array.isArray(payload.companionTexFiles) ? payload.companionTexFiles : [],
    synctexPath: payload.synctexPath || null,
    updatedAt: new Date().toISOString(),
    annotations: Array.isArray(payload.annotations) ? payload.annotations : [],
  };
  writeFileSync(annotationsPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
}

/**
 * Strips common inline LaTeX formatting commands so PDF selectedText matches `.tex` source lines.
 * @param {string} line
 * @returns {string}
 */
export function stripLatexFormatting(line) {
  if (!line || typeof line !== 'string') return '';
  return line
    .replace(/(^|[^\\])%.*$/, '$1')
    .replace(/\\(?:textbf|textit|emph|texttt|textsc|underline|textrm|textsf|mathrm|mathbf)\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:cite|citep|citet|ref|eqref|autoref|cref|label)\{[^{}]*\}/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/[~{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses a `.synctex` or `.synctex.gz` file to extract input `.tex` files and page coordinate records.
 * @param {string} synctexPath
 * @returns {{inputs: Map<number, string>, pages: Map<number, Array<{tag: number, line: number, xPt: number, yPt: number}>>} | null}
 */
export function parseSynctexFile(synctexPath) {
  if (!synctexPath || !existsSync(synctexPath)) return null;
  try {
    const rawBuf = readFileSync(synctexPath);
    const text = synctexPath.toLowerCase().endsWith('.gz')
      ? gunzipSync(rawBuf).toString('utf8')
      : rawBuf.toString('utf8');

    const baseDir = dirname(synctexPath);
    const inputs = new Map();
    const pages = new Map();
    let unit = 1;
    let magnification = 1000;
    let currentPage = null;

    for (const rawLine of text.split(/\r?\n/)) {
      if (rawLine.startsWith('Input:')) {
        const firstColon = rawLine.indexOf(':', 6);
        if (firstColon !== -1) {
          const tag = Number.parseInt(rawLine.slice(6, firstColon), 10);
          const rawInputPath = rawLine.slice(firstColon + 1).trim();
          if (Number.isInteger(tag) && rawInputPath) {
            const absInput = isAbsolute(rawInputPath) ? resolve(rawInputPath) : resolve(baseDir, rawInputPath);
            inputs.set(tag, absInput);
          }
        }
        continue;
      }
      if (rawLine.startsWith('Unit:')) {
        const parsed = Number.parseFloat(rawLine.slice(5).trim());
        if (Number.isFinite(parsed) && parsed > 0) unit = parsed;
        continue;
      }
      if (rawLine.startsWith('Magnification:')) {
        const parsed = Number.parseFloat(rawLine.slice(14).trim());
        if (Number.isFinite(parsed) && parsed > 0) magnification = parsed;
        continue;
      }
      if (rawLine.startsWith('{')) {
        const pNum = Number.parseInt(rawLine.slice(1), 10);
        if (Number.isInteger(pNum) && pNum > 0) {
          currentPage = pNum;
          if (!pages.has(currentPage)) pages.set(currentPage, []);
        }
        continue;
      }
      if (rawLine === '}') {
        currentPage = null;
        continue;
      }
      if (currentPage !== null && /^[hvxkg]\d+,\d+:-?\d+,-?\d+/.test(rawLine)) {
        const m = rawLine.match(/^[hvxkg](\d+),(\d+):(-?\d+),(-?\d+)/);
        if (m) {
          const tag = Number.parseInt(m[1], 10);
          const line = Number.parseInt(m[2], 10);
          const scaleToPt = (unit * (magnification / 1000)) / 65536;
          const xPt = Number.parseInt(m[3], 10) * scaleToPt;
          const yPt = Number.parseInt(m[4], 10) * scaleToPt;
          if (line > 0) {
            pages.get(currentPage).push({ tag, line, xPt, yPt });
          }
        }
      }
    }
    return { inputs, pages };
  } catch {
    return null;
  }
}

/**
 * Discovers companion `.tex` and `.synctex.gz` files for a workspace PDF.
 * @param {string} pdfPath
 * @param {string} workspaceRoot
 * @returns {{projectRoot: string, primaryTexPath: string | null, texFiles: string[], synctexPath: string | null, synctexData: ReturnType<typeof parseSynctexFile>}}
 */
export function resolveCompanionTexFiles(pdfPath, workspaceRoot) {
  const resolvedPdf = resolve(pdfPath);
  const resolvedWs = resolve(workspaceRoot);

  let projectRoot = resolvedWs;
  for (const wt of findGitWorktrees(resolvedWs)) {
    if (isPathInsideWorkspace(wt.path, resolvedPdf)) {
      projectRoot = resolve(wt.path);
      break;
    }
  }

  const pdfDir = dirname(resolvedPdf);
  const stem = basename(resolvedPdf, extname(resolvedPdf));

  const synctexCandidates = [
    join(pdfDir, `${stem}.synctex.gz`),
    join(pdfDir, `${stem}.synctex`),
    join(projectRoot, `${stem}.synctex.gz`),
    join(projectRoot, `${stem}.synctex`),
  ];
  const synctexPath = synctexCandidates.find((p) => existsSync(p)) || null;
  const synctexData = synctexPath ? parseSynctexFile(synctexPath) : null;

  const discoveredTex = [];
  const seenKeys = new Set();
  const addTex = (candidate) => {
    if (!candidate || !candidate.toLowerCase().endsWith('.tex')) return;
    const abs = resolve(candidate);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seenKeys.has(key)) return;
    if (!isPathInsideWorkspace(projectRoot, abs) && !isPathInsideWorkspace(resolvedWs, abs)) return;
    if (existsSync(abs) && statSync(abs).isFile()) {
      seenKeys.add(key);
      discoveredTex.push(abs);
    }
  };

  if (synctexData) {
    for (const inputPath of synctexData.inputs.values()) {
      addTex(inputPath);
    }
  }

  const priorityCandidates = [
    join(pdfDir, `${stem}.tex`),
    join(projectRoot, `${stem}.tex`),
    join(projectRoot, 'src', `${stem}.tex`),
    join(projectRoot, 'tex', `${stem}.tex`),
    join(projectRoot, 'main.tex'),
    join(projectRoot, 'paper.tex'),
    join(projectRoot, 'manuscript.tex'),
  ];
  for (const c of priorityCandidates) addTex(c);

  function walkTex(dir, depth = 0) {
    if (depth > 3 || !existsSync(dir)) return;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_TEX_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
            walkTex(full, depth + 1);
          }
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.tex')) {
          addTex(full);
        }
      }
    } catch {}
  }
  walkTex(projectRoot, 0);

  // Follow \input{...} and \include{...} from discovered root .tex files
  for (const texFile of [...discoveredTex]) {
    try {
      const src = readFileSync(texFile, 'utf8');
      const base = dirname(texFile);
      const inputRe = /\\(?:input|include|subfile)\{([^{}]+)\}/g;
      let match;
      while ((match = inputRe.exec(src)) !== null) {
        const relRef = match[1].trim();
        if (!relRef) continue;
        addTex(relRef.endsWith('.tex') ? resolve(base, relRef) : resolve(base, `${relRef}.tex`));
        addTex(relRef.endsWith('.tex') ? resolve(projectRoot, relRef) : resolve(projectRoot, `${relRef}.tex`));
      }
    } catch {}
  }

  return {
    projectRoot,
    primaryTexPath: discoveredTex[0] || null,
    texFiles: discoveredTex,
    synctexPath,
    synctexData,
  };
}

/**
 * Resolves an annotation's corresponding `.tex` file and 1-based line range via text search or SyncTeX coordinates.
 * @param {Record<string, unknown>} annotation
 * @param {ReturnType<typeof resolveCompanionTexFiles>} companion
 * @param {Array<{width: number, height: number}>} [pageSizes=[]]
 * @returns {{texFile: string, relTexFile: string, lineStart: number, lineEnd: number, matchMethod: string, snippet: string} | null}
 */
export function resolveAnnotationTexLocation(annotation, companion, pageSizes = []) {
  if (!annotation || !companion || !companion.texFiles.length) return null;

  const selectedText = typeof annotation.selectedText === 'string' ? annotation.selectedText.trim() : '';
  if (selectedText.length >= 3) {
    const normalizedNeedle = stripLatexFormatting(selectedText).toLowerCase();
    if (normalizedNeedle.length >= 3) {
      for (const texFile of companion.texFiles) {
        try {
          const rawLines = readFileSync(texFile, 'utf8').split(/\r?\n/);
          const cleanedLines = rawLines.map((l) => stripLatexFormatting(l).toLowerCase());

          // Single-line match first
          for (let idx = 0; idx < cleanedLines.length; idx++) {
            if (cleanedLines[idx] && cleanedLines[idx].includes(normalizedNeedle)) {
              return {
                texFile,
                relTexFile: relative(companion.projectRoot, texFile).replace(/\\/g, '/'),
                lineStart: idx + 1,
                lineEnd: idx + 1,
                matchMethod: 'text',
                snippet: rawLines[idx].trim().slice(0, 160),
              };
            }
          }

          // Sliding 3-line window for multi-line wrapped LaTeX paragraphs
          for (let idx = 0; idx < cleanedLines.length; idx++) {
            const windowText = cleanedLines
              .slice(idx, Math.min(cleanedLines.length, idx + 3))
              .filter(Boolean)
              .join(' ');
            if (windowText.includes(normalizedNeedle)) {
              const endIdx = Math.min(cleanedLines.length - 1, idx + 2);
              return {
                texFile,
                relTexFile: relative(companion.projectRoot, texFile).replace(/\\/g, '/'),
                lineStart: idx + 1,
                lineEnd: endIdx + 1,
                matchMethod: 'text',
                snippet: rawLines.slice(idx, endIdx + 1).map((s) => s.trim()).join(' ').slice(0, 160),
              };
            }
          }
        } catch {}
      }
    }
  }

  // Fallback to SyncTeX geometric nearest-record lookup when coordinates and SyncTeX exist
  const pageNum = Number(annotation.page) || 1;
  const targetRect = (Array.isArray(annotation.textRects) && annotation.textRects[0]) || annotation.rect || null;
  if (companion.synctexData && targetRect && typeof targetRect.xRatio === 'number' && typeof targetRect.yRatio === 'number') {
    const pageRecords = companion.synctexData.pages.get(pageNum);
    const pageSize = pageSizes[pageNum - 1] || { width: 612, height: 792 };
    if (pageRecords && pageRecords.length > 0) {
      const targetX = (targetRect.xRatio + (targetRect.wRatio || 0) / 2) * pageSize.width;
      const targetY = (targetRect.yRatio + (targetRect.hRatio || 0) / 2) * pageSize.height;
      let best = null;
      let bestScore = Infinity;
      for (const rec of pageRecords) {
        const texFile = companion.synctexData.inputs.get(rec.tag);
        if (!texFile || !companion.texFiles.includes(texFile)) continue;
        // Weight vertical proximity higher since LaTeX lines span horizontally
        const dy = rec.yPt - targetY;
        const dx = rec.xPt - targetX;
        const score = dy * dy * 4 + dx * dx * 0.25;
        if (score < bestScore) {
          bestScore = score;
          best = { texFile, line: rec.line };
        }
      }
      if (best) {
        let snippet = '';
        try {
          const lines = readFileSync(best.texFile, 'utf8').split(/\r?\n/);
          snippet = (lines[best.line - 1] || '').trim().slice(0, 160);
        } catch {}
        return {
          texFile: best.texFile,
          relTexFile: relative(companion.projectRoot, best.texFile).replace(/\\/g, '/'),
          lineStart: best.line,
          lineEnd: best.line,
          matchMethod: 'synctex',
          snippet,
        };
      }
    }
  }

  return null;
}

/**
 * Merges embedded ISO 32000 PDF annotations with `.annotations.json` sidecar entries and attaches `.tex` line mappings.
 * @param {string} pdfPath
 * @param {string} annotationsPath
 * @param {ReturnType<typeof resolveCompanionTexFiles>} companion
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function loadMergedAnnotations(pdfPath, annotationsPath, companion) {
  const embedded = await listPdfComments(pdfPath);
  const sidecar = readSidecarAnnotations(annotationsPath);

  let pageSizes = [];
  try {
    const doc = await PDFDocument.load(readFileSync(pdfPath), { ignoreEncryption: true });
    pageSizes = doc.getPages().map((p) => p.getSize());
  } catch {}

  const byId = new Map();
  for (const item of sidecar) {
    if (item && typeof item.id === 'string') {
      byId.set(item.id, { ...item });
    }
  }
  for (const item of embedded) {
    if (item && typeof item.id === 'string') {
      const prev = byId.get(item.id) || {};
      byId.set(item.id, { ...prev, ...item });
    }
  }

  const merged = Array.from(byId.values());
  return merged.map((ann) => {
    const texLocation = resolveAnnotationTexLocation(ann, companion, pageSizes) || ann.texLocation || null;
    return texLocation ? { ...ann, texLocation } : ann;
  });
}

/**
 * Locates a workspace PDF by explicit path, SHA-256 digest, filename, or PDF `/Title` metadata,
 * and resolves companion `.annotations.json`, `.tex`, and `.synctex.gz` files.
 * @param {Record<string, unknown>} [args={}]
 * @param {string} [fallbackWorkspace=process.cwd()]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function resolveWorkspacePdf(args = {}, fallbackWorkspace = process.cwd()) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('CRITICAL: resolve_workspace_pdf arguments must be an object');
  }
  const { sha256, fileName, title, byteLength, pdfPath } = args;
  if (sha256 !== undefined && sha256 !== null && (typeof sha256 !== 'string' || !SHA256_RE.test(sha256.trim()))) {
    throw new Error('CRITICAL: sha256 must be a 64-character hexadecimal string when provided');
  }

  const wsRoot = resolveWorkspaceRoot(args, fallbackWorkspace);
  const workspacePdfs = existsSync(wsRoot) ? findWorkspacePdfs(wsRoot) : [];

  let matchedEntry = null;
  let matchedSha256 = null;
  let matchConfidence = null;

  // 1. Direct workspace/worktree path match (used by aux_pane picker and agent calls)
  if (pdfPath && typeof pdfPath === 'string' && pdfPath.trim()) {
    const target = resolveTargetPdf(wsRoot, pdfPath.trim());
    if (target) {
      matchedEntry = workspacePdfs.find((p) => p.path.toLowerCase() === target.path.toLowerCase()) || {
        ...target,
        relPath: relative(wsRoot, target.path) || target.name,
        displayPath: relative(wsRoot, target.path) || target.name,
        worktree: null,
      };
      matchedSha256 = computeFileSha256(matchedEntry.path);
      matchConfidence = 'path';
    }
  }

  // 2. Cryptographic SHA-256 match (primary resolution path for opaque antigravity-file:// URIs)
  const normalizedSha = typeof sha256 === 'string' ? sha256.trim().toLowerCase() : '';
  if (!matchedEntry && normalizedSha) {
    const targetSize = typeof byteLength === 'number' && Number.isInteger(byteLength) && byteLength >= 0 ? byteLength : null;
    const targetName = typeof fileName === 'string' && fileName.trim() ? basename(fileName.trim()).toLowerCase() : null;

    // Sort candidates so exact size + name matches are hashed first
    const ranked = [...workspacePdfs].sort((a, b) => {
      const score = (entry) => {
        let s = 0;
        if (targetSize !== null && entry.size === targetSize) s += 4;
        if (targetName && entry.name.toLowerCase() === targetName) s += 2;
        return s;
      };
      return score(b) - score(a);
    });

    for (const candidate of ranked) {
      try {
        const digest = computeFileSha256(candidate.path);
        if (digest === normalizedSha) {
          matchedEntry = candidate;
          matchedSha256 = digest;
          matchConfidence = 'sha256';
          break;
        }
      } catch {}
    }
  }

  // 3. Filename fallback (e.g. oversized >10 MiB files before bytes are read, or recompiled PDFs)
  if (!matchedEntry && typeof fileName === 'string' && fileName.trim()) {
    const cleanName = basename(fileName.trim()).toLowerCase();
    const byName = workspacePdfs.find((p) => p.name.toLowerCase() === cleanName);
    if (byName) {
      matchedEntry = byName;
      matchedSha256 = computeFileSha256(byName.path);
      matchConfidence = 'filename';
    }
  }

  // 4. PDF /Title metadata fallback
  if (!matchedEntry && typeof title === 'string' && title.trim()) {
    const normalizedTitle = title.trim().toLowerCase();
    for (const candidate of workspacePdfs) {
      try {
        const doc = await PDFDocument.load(readFileSync(candidate.path), { ignoreEncryption: true });
        const docTitle = doc.getTitle()?.trim().toLowerCase();
        if (docTitle && docTitle === normalizedTitle) {
          matchedEntry = candidate;
          matchedSha256 = computeFileSha256(candidate.path);
          matchConfidence = 'title';
          break;
        }
      } catch {}
    }
  }

  if (!matchedEntry) {
    const fallbackAnnotationsPath = normalizedSha ? getAnnotationsSidecarPath(null, normalizedSha) : null;
    const fallbackAnnotations = readSidecarAnnotations(fallbackAnnotationsPath);
    return {
      matched: false,
      matchConfidence: null,
      workspace: wsRoot,
      pdfPath: null,
      fileName: typeof fileName === 'string' ? fileName : null,
      sha256: normalizedSha || null,
      annotationsPath: fallbackAnnotationsPath,
      companionTexFiles: [],
      primaryTexPath: null,
      synctexPath: null,
      annotations: fallbackAnnotations,
      workspacePdfs,
    };
  }

  const annotationsPath = getAnnotationsSidecarPath(matchedEntry.path, matchedSha256);
  const companion = resolveCompanionTexFiles(matchedEntry.path, wsRoot);
  const annotations = await loadMergedAnnotations(matchedEntry.path, annotationsPath, companion);

  return {
    matched: true,
    matchConfidence,
    workspace: wsRoot,
    pdfPath: matchedEntry.path,
    displayPath: matchedEntry.displayPath || matchedEntry.relPath || matchedEntry.name,
    relPath: matchedEntry.relPath || matchedEntry.name,
    fileName: matchedEntry.name,
    worktree: matchedEntry.worktree || null,
    mtime: matchedEntry.mtime,
    size: matchedEntry.size,
    exceedsHostReadLimit: matchedEntry.size > MAX_HOST_FILE_BYTES,
    sha256: matchedSha256,
    annotationsPath,
    primaryTexPath: companion.primaryTexPath,
    companionTexFiles: companion.texFiles.map((abs) => ({
      path: abs,
      relPath: relative(companion.projectRoot, abs).replace(/\\/g, '/'),
    })),
    synctexPath: companion.synctexPath,
    annotations,
    workspacePdfs,
  };
}

/**
 * Persists review annotations to both the workspace PDF (ISO 32000) and companion `.annotations.json` sidecar,
 * returning updated `.tex` line mappings and optional base64 PDF bytes for `antigravity-file://` save-back.
 * @param {Record<string, unknown>} [args={}]
 * @param {string} [fallbackWorkspace=process.cwd()]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function saveWorkspaceAnnotations(args = {}, fallbackWorkspace = process.cwd()) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('CRITICAL: save_annotations arguments must be an object');
  }

  const {
    operation = args.annotations ? 'sync' : 'add',
    annotations: incomingAnnotations,
    annotation,
    commentId,
    updates,
    type,
    embedInPdf = true,
    returnPdfBase64 = false,
  } = args;

  const validOps = new Set(['sync', 'add', 'modify', 'delete', 'clear']);
  if (!validOps.has(operation)) {
    throw new Error(`CRITICAL: 'operation' must be one of: ${Array.from(validOps).join(', ')}`);
  }

  const resolved = await resolveWorkspacePdf(args, fallbackWorkspace);
  const targetPdfPath = resolved.matched ? resolved.pdfPath : null;

  if (!targetPdfPath) {
    // External (non-workspace) PDF fallback: persist in PLUGIN_DATA sidecar keyed by sha256
    const extSha = typeof args.sha256 === 'string' && SHA256_RE.test(args.sha256.trim())
      ? args.sha256.trim().toLowerCase()
      : null;
    if (!extSha) {
      throw new Error("CRITICAL: Either a resolvable workspace 'pdfPath' or valid 'sha256' is required to save annotations");
    }
    const extSidecarPath = getAnnotationsSidecarPath(null, extSha);
    let current = readSidecarAnnotations(extSidecarPath);
    let mutatedComment = null;
    let deletedComment = null;

    if (operation === 'sync') {
      if (!Array.isArray(incomingAnnotations)) {
        throw new Error("CRITICAL: 'annotations' array is required when operation is 'sync'");
      }
      current = incomingAnnotations;
    } else if (operation === 'add') {
      if (!annotation || typeof annotation !== 'object') {
        throw new Error("CRITICAL: 'annotation' object is required when operation is 'add'");
      }
      mutatedComment = {
        id: annotation.id || `c_${Date.now()}`,
        type: annotation.type || 'text',
        author: annotation.author || 'User',
        page: annotation.page || 1,
        selectedText: annotation.selectedText || null,
        replacement: annotation.replacement || null,
        imageB64: annotation.imageB64 || null,
        rect: annotation.rect || null,
        textRects: annotation.textRects || null,
        comment: annotation.comment || '',
        createdAt: annotation.createdAt || new Date().toISOString(),
        status: annotation.status || 'open',
      };
      current = [...current.filter((c) => c.id !== mutatedComment.id), mutatedComment];
    } else if (operation === 'modify') {
      const targetId = commentId || updates?.id;
      if (!targetId) throw new Error("CRITICAL: 'commentId' is required when operation is 'modify'");
      current = current.map((c) => {
        if (c.id !== targetId) return c;
        mutatedComment = {
          ...c,
          ...updates,
          comment: updates?.comment === null ? '' : (updates?.comment ?? c.comment),
          modifiedAt: new Date().toISOString(),
        };
        return mutatedComment;
      });
    } else if (operation === 'delete') {
      if (!commentId) throw new Error("CRITICAL: 'commentId' is required when operation is 'delete'");
      deletedComment = current.find((c) => c.id === commentId) || null;
      current = current.filter((c) => c.id !== commentId);
    } else if (operation === 'clear') {
      current = type ? current.filter((c) => c.type !== type) : [];
    }

    writeSidecarAnnotations(extSidecarPath, {
      pdfPath: null,
      sha256: extSha,
      annotations: current,
    });

    return {
      success: true,
      matched: false,
      pdfPath: null,
      annotationsPath: extSidecarPath,
      sha256: extSha,
      mtime: Date.now(),
      comment: mutatedComment,
      deleted: deletedComment,
      annotations: current,
    };
  }

  const companion = resolveCompanionTexFiles(targetPdfPath, resolved.workspace);
  const annotationsPath = getAnnotationsSidecarPath(targetPdfPath);
  let mutatedComment = null;
  let deletedComment = null;

  if (embedInPdf !== false) {
    if (operation === 'add') {
      const payload = annotation && typeof annotation === 'object' ? annotation : args;
      const res = await addPdfComment(targetPdfPath, payload);
      mutatedComment = res.comment;
    } else if (operation === 'modify') {
      const targetId = commentId || updates?.id || args.id;
      const modUpdates = updates && typeof updates === 'object' ? updates : args;
      const res = await modifyPdfComment(targetPdfPath, targetId, modUpdates);
      mutatedComment = res.comment;
    } else if (operation === 'delete') {
      const targetId = commentId || args.id;
      const res = await deletePdfComment(targetPdfPath, targetId);
      deletedComment = res.deleted;
    } else if (operation === 'clear') {
      await clearPdfComments(targetPdfPath, type ? { type } : {});
    } else if (operation === 'sync') {
      if (!Array.isArray(incomingAnnotations)) {
        throw new Error("CRITICAL: 'annotations' array is required when operation is 'sync'");
      }
      await clearPdfComments(targetPdfPath);
      for (const entry of incomingAnnotations) {
        await addPdfComment(targetPdfPath, entry);
      }
    }
  }

  let annotations;
  if (embedInPdf === false) {
    const prev = readSidecarAnnotations(annotationsPath);
    if (operation === 'sync') {
      if (!Array.isArray(incomingAnnotations)) {
        throw new Error("CRITICAL: 'annotations' array is required when operation is 'sync'");
      }
      annotations = incomingAnnotations;
    } else if (operation === 'add') {
      const payload = annotation && typeof annotation === 'object' ? annotation : args;
      mutatedComment = {
        id: payload.id || `c_${Date.now()}`,
        type: payload.type || 'text',
        author: payload.author || 'User',
        page: payload.page || 1,
        selectedText: payload.selectedText || null,
        replacement: payload.replacement || null,
        rect: payload.rect || null,
        textRects: payload.textRects || null,
        comment: payload.comment || '',
        createdAt: new Date().toISOString(),
        status: payload.status || 'open',
      };
      annotations = [...prev.filter((c) => c.id !== mutatedComment.id), mutatedComment];
    } else if (operation === 'modify') {
      const targetId = commentId || updates?.id || args.id;
      annotations = prev.map((c) => {
        if (c.id !== targetId) return c;
        mutatedComment = {
          ...c,
          ...(updates || {}),
          comment: updates?.comment === null ? '' : (updates?.comment ?? c.comment),
          modifiedAt: new Date().toISOString(),
        };
        return mutatedComment;
      });
    } else if (operation === 'delete') {
      const targetId = commentId || args.id;
      deletedComment = prev.find((c) => c.id === targetId) || null;
      annotations = prev.filter((c) => c.id !== targetId);
    } else {
      annotations = type ? prev.filter((c) => c.type !== type) : [];
    }
  } else {
    let pageSizes = [];
    try {
      const doc = await PDFDocument.load(readFileSync(targetPdfPath), { ignoreEncryption: true });
      pageSizes = doc.getPages().map((p) => p.getSize());
    } catch {}
    const freshEmbedded = await listPdfComments(targetPdfPath);
    annotations = freshEmbedded.map((ann) => {
      const texLocation = resolveAnnotationTexLocation(ann, companion, pageSizes);
      return texLocation ? { ...ann, texLocation } : ann;
    });
    if (mutatedComment) {
      const enriched = annotations.find((a) => a.id === mutatedComment.id);
      if (enriched) mutatedComment = enriched;
    }
  }

  const stat = statSync(targetPdfPath);
  const newSha256 = computeFileSha256(targetPdfPath);

  writeSidecarAnnotations(annotationsPath, {
    pdfPath: targetPdfPath,
    sha256: newSha256,
    companionTexFiles: companion.texFiles,
    synctexPath: companion.synctexPath,
    annotations,
  });

  const response = {
    success: true,
    matched: true,
    pdfPath: targetPdfPath,
    annotationsPath,
    sha256: newSha256,
    mtime: stat.mtimeMs,
    comment: mutatedComment,
    deleted: deletedComment,
    annotations,
  };

  if (returnPdfBase64 && stat.size <= MAX_HOST_FILE_BYTES) {
    response.pdfBase64 = readFileSync(targetPdfPath).toString('base64');
  }

  return response;
}

/**
 * Reads a bounded binary byte range from a validated workspace/worktree PDF
 * for `aux_pane` streaming and oversized (>10 MiB) fallback loading.
 * @param {Record<string, unknown>} [args={}]
 * @param {string} [fallbackWorkspace=process.cwd()]
 * @returns {{pdfPath: string, offset: number, bytesRead: number, totalBytes: number, eof: boolean, mtime: number, chunkBase64: string, sha256?: string}}
 */
export function readWorkspacePdfChunk(args = {}, fallbackWorkspace = process.cwd()) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('CRITICAL: read_pdf_chunk arguments must be an object');
  }
  const { pdfPath, offset = 0, length = DEFAULT_CHUNK_BYTES } = args;
  if (!pdfPath || typeof pdfPath !== 'string') {
    throw new Error("CRITICAL: 'pdfPath' is required and must be a string");
  }
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
    throw new Error("CRITICAL: 'offset' must be a non-negative integer");
  }
  if (typeof length !== 'number' || !Number.isInteger(length) || length <= 0 || length > MAX_CHUNK_BYTES) {
    throw new Error(`CRITICAL: 'length' must be a positive integer <= ${MAX_CHUNK_BYTES}`);
  }

  const wsRoot = resolveWorkspaceRoot(args, fallbackWorkspace);
  const target = resolveTargetPdf(wsRoot, pdfPath);
  if (!target) {
    throw new Error(`CRITICAL: PDF '${pdfPath}' is missing or outside the active workspace`);
  }

  const totalBytes = target.size;
  if (offset >= totalBytes) {
    return {
      pdfPath: target.path,
      offset,
      bytesRead: 0,
      totalBytes,
      eof: true,
      mtime: target.mtime,
      chunkBase64: '',
    };
  }

  const toRead = Math.min(length, totalBytes - offset);
  const buffer = Buffer.allocUnsafe(toRead);
  const fd = openSync(target.path, 'r');
  let bytesRead = 0;
  try {
    bytesRead = readSync(fd, buffer, 0, toRead, offset);
  } finally {
    closeSync(fd);
  }

  const slice = bytesRead === toRead ? buffer : buffer.subarray(0, bytesRead);
  const eof = offset + bytesRead >= totalBytes;
  const result = {
    pdfPath: target.path,
    offset,
    bytesRead,
    totalBytes,
    eof,
    mtime: target.mtime,
    chunkBase64: slice.toString('base64'),
  };
  if (offset === 0 && eof) {
    result.sha256 = computeBufferSha256(slice);
  }
  return result;
}
