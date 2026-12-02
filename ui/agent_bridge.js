import { z } from 'zod';

const GenericHostResultSchema = z.object({
  isError: z.boolean().optional(),
}).passthrough();

/**
 * Formats a text or region selection into a structured Markdown context payload
 * for `app.updateModelContext()` (attached as a context pill on the user's next prompt).
 * @param {{fileName: string, pdfPath?: string | null, page: number, bbox: {xRatio: number, yRatio: number, wRatio: number, hRatio: number}, selectedText?: string | null, texLocation?: any}} selection
 * @returns {string}
 */
export function formatSelectionContextMarkdown(selection) {
  if (!selection || typeof selection !== 'object') {
    throw new Error('CRITICAL: selection object is required');
  }
  const round4 = (n) => Math.round(Number(n || 0) * 10000) / 10000;
  const bbox = selection.bbox
    ? {
        xRatio: round4(selection.bbox.xRatio),
        yRatio: round4(selection.bbox.yRatio),
        wRatio: round4(selection.bbox.wRatio),
        hRatio: round4(selection.bbox.hRatio),
      }
    : null;

  const payload = {
    file: selection.pdfPath || selection.fileName || 'document.pdf',
    page: selection.page,
    bbox,
    selectedText: selection.selectedText || null,
    ...(selection.texLocation
      ? {
          texSource: {
            file: selection.texLocation.texFile || selection.texLocation.relTexFile,
            lineStart: selection.texLocation.lineStart,
            lineEnd: selection.texLocation.lineEnd,
          },
        }
      : {}),
  };

  const lines = [
    `PDF Selection Context (${selection.fileName || 'PDF'} · Page ${selection.page})`,
  ];
  if (selection.texLocation) {
    lines.push(
      `LaTeX Source: ${selection.texLocation.relTexFile || selection.texLocation.texFile}:${selection.texLocation.lineStart}`
    );
  }
  if (selection.selectedText) {
    lines.push(`Selected Text: "${selection.selectedText}"`);
  }
  lines.push('```json', JSON.stringify(payload, null, 2), '```');
  return lines.join('\n');
}

/**
 * Builds the structured batch LaTeX patching prompt sent via `app.sendMessage()`
 * when the user clicks "Apply Review to LaTeX".
 * @param {{pdfPath?: string | null, fileName: string, companionTexFiles?: Array<{path: string, relPath: string}>, annotations: Array<any>}} state
 * @returns {string}
 */
export function formatBatchLatexPatchPrompt(state) {
  if (!state || !Array.isArray(state.annotations)) {
    throw new Error('CRITICAL: Valid review state with annotations array is required');
  }
  const openItems = state.annotations.filter((a) => (a.status || 'open') !== 'resolved');
  if (openItems.length === 0) {
    throw new Error('CRITICAL: No open review annotations to apply');
  }

  const targetLabel = state.pdfPath || state.fileName || 'compiled PDF';
  const texList = Array.isArray(state.companionTexFiles) && state.companionTexFiles.length > 0
    ? state.companionTexFiles.map((t) => `\`${t.relPath || t.path}\``).join(', ')
    : 'the companion `.tex` source files in the workspace';

  const itemBlocks = openItems.map((item, idx) => {
    const headerParts = [
      `${idx + 1}. **[${(item.type || 'text').toUpperCase()}]** Page ${item.page} (ID: \`${item.id}\`)`,
    ];
    if (item.texLocation) {
      const range = item.texLocation.lineEnd && item.texLocation.lineEnd !== item.texLocation.lineStart
        ? `L${item.texLocation.lineStart}-L${item.texLocation.lineEnd}`
        : `L${item.texLocation.lineStart}`;
      headerParts.push(`→ \`${item.texLocation.relTexFile || item.texLocation.texFile}:${range}\``);
    }
    const details = [headerParts.join(' ')];
    if (item.selectedText) {
      details.push(`   - **Selected PDF Text:** "${item.selectedText}"`);
    }
    if (item.replacement) {
      details.push(`   - **Proposed Replacement:** "${item.replacement}"`);
    }
    if (item.comment) {
      details.push(`   - **Review Instruction:** ${item.comment}`);
    }
    if (item.texLocation?.snippet) {
      details.push(`   - **Matched LaTeX Line:** \`${item.texLocation.snippet}\``);
    }
    return details.join('\n');
  });

  return [
    `Apply the following ${openItems.length} PDF review item${openItems.length === 1 ? '' : 's'} from \`${targetLabel}\` to ${texList}:`,
    '',
    ...itemBlocks,
    '',
    state.pdfPath
      ? `After updating the LaTeX source and recompiling, mark each addressed annotation as \`"resolved"\` using \`mcp_pdf_annotations_modify\` on \`${state.pdfPath}\`.`
      : 'Update the corresponding LaTeX source lines to address each review item above.',
  ].join('\n');
}

/**
 * Converts a local filesystem path into a valid `file://` URI for `com.google.antigravity/toggle-aux-pane`.
 * @param {string} fsPath
 * @returns {string}
 */
export function pathToFileUri(fsPath) {
  if (!fsPath || typeof fsPath !== 'string') {
    throw new Error('CRITICAL: fsPath must be a non-empty string');
  }
  const normalized = fsPath.replace(/\\/g, '/');
  if (normalized.startsWith('file://')) return normalized;
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  return `file://${encodeURI(normalized.startsWith('/') ? normalized : `/${normalized}`)}`;
}

/**
 * Requests Antigravity to open a companion `.tex` file in a side-pane file tab.
 * Gracefully handles `-32601` or `isError` on surfaces without side panes.
 * @param {any} app
 * @param {string} texFilePath
 * @returns {Promise<boolean>}
 */
export async function openWorkspaceFileInAuxPane(app, texFilePath) {
  if (!app || typeof app.request !== 'function' || !texFilePath) return false;
  try {
    const uri = pathToFileUri(texFilePath);
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      GenericHostResultSchema
    );
    return !res?.isError;
  } catch {
    return false;
  }
}

/**
 * Writes updated PDF base64 bytes back to an `antigravity-file://` handle when the host advertises write support.
 * @param {any} app
 * @param {string} resourceUri
 * @param {string} pdfBase64
 * @returns {Promise<boolean>}
 */
export async function writeAnnotatedPdfToHostResource(app, resourceUri, pdfBase64) {
  if (!app || typeof app.request !== 'function' || !resourceUri || !pdfBase64) return false;
  const canWrite = Boolean(app.getHostContext?.()?.['com.google.antigravity/resources']?.write);
  if (!canWrite) return false;
  try {
    const res = await app.request(
      {
        method: 'com.google.antigravity/resources/write',
        params: { uri: resourceUri, blob: pdfBase64 },
      },
      GenericHostResultSchema
    );
    return !res?.isError;
  } catch {
    return false;
  }
}
