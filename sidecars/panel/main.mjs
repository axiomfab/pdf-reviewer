import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addPdfComment,
  clearPdfComments,
  deletePdfComment,
  listPdfComments,
  modifyPdfComment,
} from './pdf_annotations.mjs';

export { addPdfComment, clearPdfComments, deletePdfComment, listPdfComments, modifyPdfComment };

const HERE = dirname(fileURLToPath(import.meta.url));
const readLocal = (rel) => readFileSync(join(HERE, rel), 'utf8');

const IGNORED_DIRS = new Set(['node_modules', '.git', '.vscode', '.idea']);

function normalizePathKey(p) {
  const resolved = resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function parseGitWorktreeList(porcelainOutput) {
  if (!porcelainOutput || typeof porcelainOutput !== 'string') return [];
  const worktrees = [];
  let current = null;

  for (const rawLine of porcelainOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (current?.path) worktrees.push(current);
      current = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current?.path) worktrees.push(current);
      current = { path: resolve(line.slice('worktree '.length).trim()), branch: null };
    } else if (current && line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      current.branch = ref.replace(/^refs\/heads\//, '');
    }
  }
  if (current?.path) worktrees.push(current);
  return worktrees;
}

export function findGitWorktrees(workspaceRoot) {
  if (
    !workspaceRoot ||
    typeof workspaceRoot !== 'string' ||
    !existsSync(workspaceRoot) ||
    !existsSync(join(workspaceRoot, '.git'))
  ) {
    return [];
  }
  try {
    const out = execFileSync('git', ['-C', workspaceRoot, 'worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseGitWorktreeList(out).filter((wt) => {
      try {
        return existsSync(wt.path) && statSync(wt.path).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

export function findWorkspacePdfs(workspaceRoot) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new Error('CRITICAL: workspaceRoot must be a non-empty string');
  }
  if (!existsSync(workspaceRoot)) {
    throw new Error(`CRITICAL: Workspace directory does not exist: ${workspaceRoot}`);
  }

  const resolvedWorkspace = resolve(workspaceRoot);
  const workspaceKey = normalizePathKey(resolvedWorkspace);
  const roots = [{ path: resolvedWorkspace, label: null }];
  const seenRootKeys = new Set([workspaceKey]);

  for (const wt of findGitWorktrees(resolvedWorkspace)) {
    const key = normalizePathKey(wt.path);
    if (!seenRootKeys.has(key)) {
      seenRootKeys.add(key);
      roots.push({
        path: wt.path,
        label: wt.branch || basename(wt.path),
      });
    }
  }

  const results = [];
  const seenPdfKeys = new Set();

  function walk(rootPath, label, dir, depth = 0) {
    if (depth > 4 || !existsSync(dir)) return;
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
            walk(rootPath, label, fullPath, depth + 1);
          }
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
          const pdfKey = normalizePathKey(fullPath);
          if (seenPdfKeys.has(pdfKey)) continue;
          seenPdfKeys.add(pdfKey);
          try {
            const stat = statSync(fullPath);
            const relInsideRoot = relative(rootPath, fullPath) || basename(fullPath);
            results.push({
              name: entry.name,
              path: fullPath,
              relPath: label ? `[${label}] ${relInsideRoot}` : relInsideRoot,
              displayPath: relInsideRoot,
              worktree: label || null,
              mtime: stat.mtimeMs,
              size: stat.size,
            });
          } catch {}
        }
      }
    } catch {}
  }

  for (const root of roots) {
    walk(root.path, root.label, root.path, 0);
  }
  return results.sort((a, b) => b.mtime - a.mtime);
}

export function isPathInsideWorkspace(workspaceRoot, candidatePath) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string' || !candidatePath || typeof candidatePath !== 'string') {
    return false;
  }
  const resolvedRoot = resolve(workspaceRoot);
  const resolvedCandidate = resolve(candidatePath);
  const rel = relative(resolvedRoot, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function resolveWorkspaceRoot(data, fallbackDir = process.cwd()) {
  const rawCandidate =
    typeof data?.workspacePath === 'string' && data.workspacePath.trim()
      ? data.workspacePath.trim()
      : typeof data?.workspaceUri === 'string' && data.workspaceUri.trim()
        ? data.workspaceUri.trim()
        : '';

  if (rawCandidate) {
    try {
      const parsed = rawCandidate.startsWith('file:')
        ? fileURLToPath(rawCandidate)
        : resolve(rawCandidate);
      if (existsSync(parsed) && statSync(parsed).isDirectory()) {
        return resolve(parsed);
      }
    } catch {}
  }

  return resolve(fallbackDir);
}

export function resolveTargetPdf(workspaceRoot, requestedPath) {
  if (requestedPath) {
    const candidate = resolve(workspaceRoot, requestedPath);
    const inWorkspaceOrWorktree =
      isPathInsideWorkspace(workspaceRoot, candidate) ||
      findGitWorktrees(workspaceRoot).some((wt) => isPathInsideWorkspace(wt.path, candidate));
    if (
      inWorkspaceOrWorktree &&
      candidate.toLowerCase().endsWith('.pdf') &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      const stat = statSync(candidate);
      return {
        path: candidate,
        name: basename(candidate),
        mtime: stat.mtimeMs,
        size: stat.size,
      };
    }
    return null;
  }

  const all = findWorkspacePdfs(workspaceRoot);
  return all.length > 0 ? all[0] : null;
}

