import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';

import { APP_RESOURCE_MIME, APP_RESOURCE_URI, TOOLS } from '../src/tool_schemas.mjs';
import { executeToolCall, handleMessage } from '../src/mcp_server.mjs';
import {
  MAX_HOST_FILE_BYTES,
  computeBufferSha256,
  getAnnotationsSidecarPath,
  parseSynctexFile,
  readWorkspacePdfChunk,
  resolveCompanionTexFiles,
  resolveWorkspacePdf,
  saveWorkspaceAnnotations,
} from '../src/workspace_resolver.mjs';
import {
  base64ToUint8Array,
  computeSha256Hex,
  loadPdfFromAntigravityFile,
  sha256PureJs,
  streamWorkspacePdfChunks,
  uint8ArrayToBase64,
} from '../ui/file_loader.js';
import {
  formatBatchLatexPatchPrompt,
  formatSelectionContextMarkdown,
  openWorkspaceFileInAuxPane,
  pathToFileUri,
  writeAnnotatedPdfToHostResource,
} from '../ui/agent_bridge.js';

console.log('=== Running Native MCP App (.pdf file entrypoint & LaTeX Integration) Tests ===');

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(__dirname, '..');
const scratch = join(__dirname, 'scratch', 'mcp_app_suite');
mkdirSync(join(scratch, 'sections'), { recursive: true });
mkdirSync(join(scratch, 'build'), { recursive: true });

async function callRpc(msg) {
  let response = null;
  await handleMessage(msg, (res) => {
    response = res;
  });
  return response;
}

// 1. Manifest, MCP Config & Deprecated Sidecar Checks
assert(
  !existsSync(join(pluginRoot, 'sidecars', 'panel', 'sidecar.json')),
  'Legacy sidecars/panel/sidecar.json must be removed'
);
const mcpConfig = JSON.parse(readFileSync(join(pluginRoot, 'mcp_config.json'), 'utf8'));
assert.equal(mcpConfig.mcpServers.pdf_annotations.command, 'node');
assert(
  mcpConfig.mcpServers.pdf_annotations.args[0].includes('${PLUGIN_ROOT}/src/mcp_server.mjs'),
  'mcp_config.json must reference ${PLUGIN_ROOT}/src/mcp_server.mjs'
);
console.log('✅ PASS: MCP App 1: Legacy sidecar.json removed and mcp_config.json uses ${PLUGIN_ROOT}');

// 2. MCP Initialize, Resources Capability & Single-File Bundle CSP Checks
const initModern = await callRpc({
  jsonrpc: '2.0',
  id: 200,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26' },
});
assert.equal(initModern.result.protocolVersion, '2025-03-26');
assert(initModern.result.capabilities.tools, 'Expected tools capability');
assert(initModern.result.capabilities.resources, 'Expected resources capability for ui:// MCP App');

const resList = await callRpc({ jsonrpc: '2.0', id: 201, method: 'resources/list' });
assert.equal(resList.result.resources.length, 1);
assert.equal(resList.result.resources[0].uri, APP_RESOURCE_URI);
assert.equal(resList.result.resources[0].mimeType, APP_RESOURCE_MIME);

const resRead = await callRpc({
  jsonrpc: '2.0',
  id: 202,
  method: 'resources/read',
  params: { uri: APP_RESOURCE_URI },
});
assert(!resRead.error, `Unexpected resources/read error: ${JSON.stringify(resRead.error)}`);
const resourceContent = resRead.result.contents[0];
assert.equal(resourceContent.uri, APP_RESOURCE_URI);
assert.equal(resourceContent.mimeType, APP_RESOURCE_MIME);
assert.equal(resourceContent._meta.ui.prefersBorder, false);

const viewerHtml = resourceContent.text;
const bundlePath = join(pluginRoot, 'dist', 'viewer.html');
const bundleSize = statSync(bundlePath).size;
assert(bundleSize > 100_000 && bundleSize < MAX_HOST_FILE_BYTES, `Bundle size (${bundleSize}) must be non-empty and < 10 MiB`);
assert(!/<script[^>]+src=/i.test(viewerHtml), 'Single-file bundle must not contain external <script src=...>');
assert(!/<link[^>]+rel=["']stylesheet["']/i.test(viewerHtml), 'Single-file bundle must inline all CSS without external stylesheet links');
assert(viewerHtml.includes('--color-background-primary'), 'Bundle must map Antigravity host theme CSS variables');
assert(viewerHtml.includes('createObjectURL'), 'Bundle must inline PDF.js blob: worker creation');
assert(viewerHtml.includes('Apply Review to LaTeX'), 'Bundle must include batch LaTeX patching trigger');

const missingRes = await callRpc({
  jsonrpc: '2.0',
  id: 203,
  method: 'resources/read',
  params: { uri: 'ui://pdf-reviewer/unknown.html' },
});
assert.equal(missingRes.error.code, -32002);
console.log(`✅ PASS: MCP App 2: ui://pdf-reviewer/viewer.html served (${Math.round(bundleSize / 1024)} KB) and CSP-clean`);

// 3. Entrypoint Tools & Visibility Metadata Validation
const fileTool = TOOLS.find((t) => t.name === 'view_pdf_file');
assert(fileTool, 'Expected view_pdf_file tool');
assert.equal(fileTool._meta.ui.resourceUri, APP_RESOURCE_URI);
assert.deepEqual(fileTool._meta['com.google.antigravity/ui'].entrypoints, [
  { type: 'file', title: 'PDF Reviewer', extensions: ['.pdf'] },
]);

const auxTool = TOOLS.find((t) => t.name === 'open_pdf_reviewer');
assert(auxTool, 'Expected open_pdf_reviewer tool');
assert.equal(auxTool._meta.ui.resourceUri, APP_RESOURCE_URI);
assert.deepEqual(auxTool._meta['com.google.antigravity/ui'].entrypoints, [
  { type: 'aux_pane', title: 'PDF Reviewer' },
]);

for (const appOnlyName of ['resolve_workspace_pdf', 'save_annotations', 'list_workspace_pdfs', 'read_pdf_chunk']) {
  const tool = TOOLS.find((t) => t.name === appOnlyName);
  assert(tool, `Expected app-only tool ${appOnlyName}`);
  assert.deepEqual(tool._meta.ui.visibility, ['app'], `${appOnlyName} must declare visibility: ["app"]`);
}

// Manual aux_pane launch passes {}
const emptyAuxCall = await callRpc({
  jsonrpc: '2.0',
  id: 204,
  method: 'tools/call',
  params: { name: 'open_pdf_reviewer', arguments: {} },
});
assert(!emptyAuxCall.result.isError);
assert.equal(emptyAuxCall.result.structuredContent.surface, 'aux_pane');

// Host file entrypoint launch passes { file: { name, resourceUri } }
const fileEntryCall = await callRpc({
  jsonrpc: '2.0',
  id: 205,
  method: 'tools/call',
  params: {
    name: 'view_pdf_file',
    arguments: {
      file: {
        name: 'paper.pdf',
        resourceUri: 'antigravity-file://123e4567-e89b-12d3-a456-426614174000/paper.pdf',
      },
    },
  },
});
assert(!fileEntryCall.result.isError);
assert.equal(fileEntryCall.result.structuredContent.surface, 'file');
assert.equal(fileEntryCall.result.structuredContent.file.name, 'paper.pdf');
console.log('✅ PASS: MCP App 3: Separate .pdf file entrypoint, aux_pane entrypoint, and app-only tool visibilities verified');

// 4. SHA-256 Resolution, Companion .tex + .synctex.gz Discovery & Line Mapping
const mainTexPath = join(scratch, 'paper.tex');
const introTexPath = join(scratch, 'sections', 'intro.tex');
const builtPdfPath = join(scratch, 'build', 'paper.pdf');
const synctexGzPath = join(scratch, 'build', 'paper.synctex.gz');

writeFileSync(
  mainTexPath,
  [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\title{Quantum Compiler Optimization}',
    '\\input{sections/intro}',
    '\\begin{figure}[t]',
    '  \\centering',
    '  \\caption{Architecture throughput diagram}',
    '\\end{figure}',
    '\\end{document}',
  ].join('\n'),
  'utf8'
);

writeFileSync(
  introTexPath,
  [
    '\\section{Introduction}',
    'Recent advances demonstrate \\textbf{deterministic latency bounds} across distributed pipelines.',
    'However, legacy sidecar polling introduces unnecessary overhead.',
  ].join('\n'),
  'utf8'
);

const sampleDoc = await PDFDocument.create();
sampleDoc.setTitle('Quantum Compiler Optimization');
sampleDoc.addPage([600, 800]);
const samplePdfBytes = await sampleDoc.save();
writeFileSync(builtPdfPath, samplePdfBytes);

// Synthetic SyncTeX file mapping figure region around (x=300pt, y=480pt) on page 1 -> paper.tex line 6
const synctexContent = [
  'SyncTeX Version:1',
  `Input:1:${mainTexPath}`,
  `Input:2:${introTexPath}`,
  'Magnification:1000',
  'Unit:1',
  '{1',
  `h1,6:${Math.round(300 * 65536)},${Math.round(480 * 65536)}:6553600,655360,0`,
  '}',
].join('\n');
writeFileSync(synctexGzPath, gzipSync(Buffer.from(synctexContent, 'utf8')));

const parsedSynctex = parseSynctexFile(synctexGzPath);
assert(parsedSynctex && parsedSynctex.inputs.size === 2, 'Expected 2 SyncTeX input files');

const companion = resolveCompanionTexFiles(builtPdfPath, scratch);
assert.equal(companion.synctexPath, synctexGzPath);
assert(companion.texFiles.some((f) => f.endsWith('paper.tex')), 'Expected paper.tex in companion files');
assert(companion.texFiles.some((f) => f.endsWith('intro.tex')), 'Expected \\input{sections/intro} resolved');

const expectedSha = computeBufferSha256(samplePdfBytes);
const pureJsSha = sha256PureJs(new Uint8Array(samplePdfBytes));
const webCryptoSha = await computeSha256Hex(new Uint8Array(samplePdfBytes));
const nodeCryptoSha = createHash('sha256').update(samplePdfBytes).digest('hex');
assert.equal(expectedSha, nodeCryptoSha);
assert.equal(pureJsSha, nodeCryptoSha);
assert.equal(webCryptoSha, nodeCryptoSha);

// Resolve strictly via SHA-256 (simulating opaque antigravity-file:// URI with unknown path)
const resolvedBySha = await resolveWorkspacePdf(
  { sha256: expectedSha, byteLength: samplePdfBytes.byteLength },
  scratch
);
assert.equal(resolvedBySha.matched, true);
assert.equal(resolvedBySha.matchConfidence, 'sha256');
assert.equal(resolvedBySha.pdfPath.toLowerCase(), builtPdfPath.toLowerCase());
assert.equal(resolvedBySha.companionTexFiles.length, 2);

// Title metadata fallback when sha256 is omitted
const resolvedByTitle = await resolveWorkspacePdf(
  { title: 'Quantum Compiler Optimization' },
  scratch
);
assert.equal(resolvedByTitle.matched, true);
assert.equal(resolvedByTitle.matchConfidence, 'title');

// Reject malformed sha256
await assert.rejects(
  () => resolveWorkspacePdf({ sha256: 'not-a-sha256' }, scratch),
  /CRITICAL: sha256 must be a 64-character hexadecimal string/
);
console.log('✅ PASS: MCP App 4: SHA-256 + Title resolution, \\input{} .tex discovery, and SyncTeX parsing verified');

// 5. save_annotations Persistence (.annotations.json + ISO 32000 PDF + .tex Line Mapping)
const saveTextRes = await saveWorkspaceAnnotations(
  {
    sha256: expectedSha,
    operation: 'add',
    annotation: {
      page: 1,
      type: 'strikethrough',
      selectedText: 'deterministic latency bounds',
      replacement: 'bounded tail latency',
      comment: 'Use bounded tail latency terminology',
      textRects: [{ xRatio: 0.15, yRatio: 0.2, wRatio: 0.5, hRatio: 0.03 }],
    },
  },
  scratch
);
assert.equal(saveTextRes.success, true);
assert(existsSync(saveTextRes.annotationsPath), 'Expected companion .annotations.json file on disk');
assert.equal(saveTextRes.annotationsPath, getAnnotationsSidecarPath(builtPdfPath));
assert.equal(saveTextRes.comment.texLocation.relTexFile, 'sections/intro.tex');
assert.equal(saveTextRes.comment.texLocation.lineStart, 2);
assert.equal(saveTextRes.comment.texLocation.matchMethod, 'text');

// Area snip without selectedText maps via SyncTeX coordinates to paper.tex line 6!
const saveAreaRes = await saveWorkspaceAnnotations(
  {
    pdfPath: builtPdfPath,
    operation: 'add',
    returnPdfBase64: true,
    annotation: {
      page: 1,
      type: 'area',
      comment: 'Increase font size in architecture throughput diagram',
      rect: { xRatio: 0.45, yRatio: 0.58, wRatio: 0.1, hRatio: 0.05 },
    },
  },
  scratch
);
assert.equal(saveAreaRes.annotations.length, 2);
assert(saveAreaRes.pdfBase64 && saveAreaRes.pdfBase64.length > 100, 'Expected base64 PDF for host write-back');
assert.equal(saveAreaRes.comment.texLocation.relTexFile, 'paper.tex');
assert.equal(saveAreaRes.comment.texLocation.lineStart, 6);
assert.equal(saveAreaRes.comment.texLocation.matchMethod, 'synctex');

const sidecarJsonOnDisk = JSON.parse(readFileSync(saveAreaRes.annotationsPath, 'utf8'));
assert.equal(sidecarJsonOnDisk.annotations.length, 2);
console.log('✅ PASS: MCP App 5: save_annotations writes .annotations.json + ISO 32000 PDF + text/SyncTeX line mappings');

// 6. antigravity-file:// Byte Loader, Chunked Streaming & >10 MiB Fallback
const currentPdfBytes = new Uint8Array(readFileSync(builtPdfPath));
const currentPdfB64 = uint8ArrayToBase64(currentPdfBytes);
assert.deepEqual(base64ToUint8Array(currentPdfB64), currentPdfBytes);

// 6a. Normal <= 10 MiB antigravity-file:// load
const mockAppNormal = {
  async readServerResource({ uri }) {
    assert(uri.startsWith('antigravity-file://'));
    return {
      contents: [{ uri, mimeType: 'application/octet-stream', blob: currentPdfB64 }],
    };
  },
  async callServerTool({ name, arguments: toolArgs }) {
    const res = await callRpc({
      jsonrpc: '2.0',
      id: 300,
      method: 'tools/call',
      params: { name, arguments: { ...toolArgs, workspacePath: scratch } },
    });
    return res.result;
  },
};

const directLoaded = await loadPdfFromAntigravityFile(mockAppNormal, {
  name: 'paper.pdf',
  resourceUri: 'antigravity-file://uuid-normal/paper.pdf',
});
assert.equal(directLoaded.source, 'antigravity-file');
assert.equal(directLoaded.bytes.byteLength, currentPdfBytes.byteLength);
assert.equal(directLoaded.sha256, computeBufferSha256(currentPdfBytes));

// 6b. Multi-chunk streaming (force small 256-byte chunks to exercise concurrent chunk reassembly)
let progressUpdates = 0;
const chunkedStream = await streamWorkspacePdfChunks(mockAppNormal, builtPdfPath, {
  chunkSize: 256,
  onProgress: () => {
    progressUpdates++;
  },
});
assert(progressUpdates >= 2, 'Expected multiple chunk progress callbacks');
assert.deepEqual(chunkedStream.bytes, currentPdfBytes);
assert.equal(chunkedStream.sha256, computeBufferSha256(currentPdfBytes));

// 6c. >10 MiB antigravity-file:// host rejection automatically falls back to local MCP chunked streaming
const mockAppOversized = {
  async readServerResource() {
    throw new Error('Resource exceeds 10 MiB limit');
  },
  callServerTool: mockAppNormal.callServerTool,
};
const fallbackLoaded = await loadPdfFromAntigravityFile(mockAppOversized, {
  name: 'paper.pdf',
  resourceUri: 'antigravity-file://uuid-oversized/paper.pdf',
});
assert.equal(fallbackLoaded.source, 'chunked-fallback');
assert.deepEqual(fallbackLoaded.bytes, currentPdfBytes);
assert.equal(fallbackLoaded.resolvedWorkspace.matched, true);

// 6d. Oversized external PDF (not in workspace) surfaces actionable aux_pane fallback error
const mockAppUnmatchedOversized = {
  async readServerResource() {
    throw new Error('Resource exceeds 10 MiB limit');
  },
  async callServerTool() {
    return { structuredContent: { matched: false } };
  },
};
await assert.rejects(
  () =>
    loadPdfFromAntigravityFile(mockAppUnmatchedOversized, {
      name: 'external_25mb_preprint.pdf',
      resourceUri: 'antigravity-file://uuid-ext/external_25mb_preprint.pdf',
    }),
  (err) => err.code === 'OVERSIZED_PDF_FALLBACK_REQUIRED' && err.message.includes('10 MiB')
);

// 6e. read_pdf_chunk boundary validation
assert.throws(
  () => readWorkspacePdfChunk({ pdfPath: builtPdfPath, offset: -1 }, scratch),
  /CRITICAL: 'offset' must be a non-negative integer/
);
assert.throws(
  () => readWorkspacePdfChunk({ pdfPath: builtPdfPath, offset: 0, length: 2 * 1024 * 1024 }, scratch),
  /CRITICAL: 'length' must be a positive integer/
);
console.log('✅ PASS: MCP App 6: antigravity-file:// loader, 10 MiB size-guard, and multi-chunk MCP fallback verified');

// 7. Native Agent Integration Payloads (updateModelContext Pills, Batch LaTeX sendMessage, Host Extensions)
const contextMd = formatSelectionContextMarkdown({
  fileName: 'paper.pdf',
  pdfPath: builtPdfPath,
  page: 1,
  bbox: { xRatio: 0.15, yRatio: 0.2, wRatio: 0.5, hRatio: 0.03 },
  selectedText: 'deterministic latency bounds',
  texLocation: saveTextRes.comment.texLocation,
});
assert(contextMd.includes('sections/intro.tex:2'));
assert(contextMd.includes('"selectedText": "deterministic latency bounds"'));
assert(contextMd.includes('"page": 1'));

const batchPrompt = formatBatchLatexPatchPrompt({
  pdfPath: builtPdfPath,
  fileName: 'paper.pdf',
  companionTexFiles: resolvedBySha.companionTexFiles,
  annotations: saveAreaRes.annotations,
});
assert(batchPrompt.includes('Apply the following 2 PDF review items'));
assert(batchPrompt.includes('`sections/intro.tex:L2`'));
assert(batchPrompt.includes('`paper.tex:L6`'));
assert(batchPrompt.includes('bounded tail latency'));
assert(batchPrompt.includes('mcp_pdf_annotations_modify'));

assert.throws(
  () =>
    formatBatchLatexPatchPrompt({
      fileName: 'paper.pdf',
      annotations: [{ id: 'c_1', status: 'resolved', page: 1, comment: 'Done' }],
    }),
  /CRITICAL: No open review annotations to apply/
);

const winUri = pathToFileUri('C:\\Users\\demo\\paper.tex');
assert.equal(winUri, 'file:///C:/Users/demo/paper.tex');

let requestedMethod = null;
const mockHostBridge = {
  getHostContext: () => ({ 'com.google.antigravity/resources': { write: true } }),
  async request(req) {
    requestedMethod = req.method;
    if (req.method === 'com.google.antigravity/toggle-aux-pane') return {};
    if (req.method === 'com.google.antigravity/resources/write') return {};
    throw Object.assign(new Error('Method not found'), { code: -32601 });
  },
};
assert.equal(await openWorkspaceFileInAuxPane(mockHostBridge, mainTexPath), true);
assert.equal(requestedMethod, 'com.google.antigravity/toggle-aux-pane');
assert.equal(
  await writeAnnotatedPdfToHostResource(
    mockHostBridge,
    'antigravity-file://uuid/paper.pdf',
    saveAreaRes.pdfBase64
  ),
  true
);
assert.equal(requestedMethod, 'com.google.antigravity/resources/write');

// Read-only host context blocks write-back cleanly
const readOnlyHostBridge = {
  getHostContext: () => ({}),
  async request() {
    throw new Error('Should not be called when write capability is absent');
  },
};
assert.equal(
  await writeAnnotatedPdfToHostResource(
    readOnlyHostBridge,
    'antigravity-file://uuid/paper.pdf',
    saveAreaRes.pdfBase64
  ),
  false
);
console.log('✅ PASS: MCP App 7: updateModelContext pills, batch LaTeX sendMessage prompt, and host extensions verified');

// 8. Responsive Toolbar Layout Regression Tests (Issue #8: no overlap at narrow/medium/wide widths)
const uiHtml = readFileSync(join(pluginRoot, 'ui', 'viewer.html'), 'utf8');
const uiCss = readFileSync(join(pluginRoot, 'ui', 'styles.css'), 'utf8');

function extractSingleRowBreakpoint(css) {
  const match = css.match(/@container\s*\(\s*min-width:\s*(\d+)px\s*\)\s*\{[^}]*header\s*\{[^}]*flex-wrap:\s*nowrap/s);
  return match ? Number(match[1]) : null;
}

function extractApplyLatexLabelBreakpoint(css) {
  const match = css.match(/@container\s*\(\s*min-width:\s*(\d+)px\s*\)\s*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\.apply-latex-btn\s+span\s*\{[^}]*display:\s*inline/s);
  return match ? Number(match[1]) : null;
}

function evaluateMcpToolbarLayout(width, html, css) {
  if (typeof width !== 'number' || Number.isNaN(width) || width <= 0) {
    throw new Error('CRITICAL: Width must be a positive number');
  }
  const singleRowMin = extractSingleRowBreakpoint(css);
  if (!singleRowMin || singleRowMin < 760) {
    throw new Error(`CRITICAL: Single-row flex-wrap: nowrap breakpoint (${singleRowMin}px) must be >= 760px to prevent medium-width overlap`);
  }
  const fullLabelMin = extractApplyLatexLabelBreakpoint(css);
  if (!fullLabelMin || fullLabelMin < 880) {
    throw new Error(`CRITICAL: Full .apply-latex-btn label breakpoint (${fullLabelMin}px) must be >= 880px`);
  }

  // Verify picker trigger cannot overflow its container (.header-left)
  const triggerRule = css.match(/\.pdf-picker-trigger\s*\{([^}]*)\}/s);
  assert(triggerRule, 'Expected .pdf-picker-trigger CSS rule');
  assert(/max-width:\s*100%/.test(triggerRule[1]), 'Expected .pdf-picker-trigger to bound max-width: 100%');
  assert(/min-width:\s*0/.test(triggerRule[1]), 'Expected .pdf-picker-trigger to allow min-width: 0 instead of overflowing');

  // Verify .header-center does not shrink in single-row mode
  assert(
    /@container\s*\(\s*min-width:\s*760px\s*\)[\s\S]*?\.header-center\s*\{[^}]*flex:\s*0\s+0\s+auto/s.test(css),
    'Expected .header-center to set flex: 0 0 auto in single-row mode'
  );

  // Verify .apply-latex-btn collapses label below fullLabelMin while keeping aria-label
  assert(/\.apply-latex-btn\s+span\s*\{\s*display:\s*none;?\s*\}/s.test(css), 'Expected .apply-latex-btn span to collapse by default');
  assert(/id="apply-latex-btn"[^>]*aria-label="Apply Review to LaTeX"/.test(html), 'Expected #apply-latex-btn to retain aria-label');

  // Verify intrinsic single-row width budget fits without overlapping .header-center
  const headerChromePx = 36; // 20px padding + 2*8px gaps
  const modeSwitchPx = 184; // 6 * 28px + 5 * 2px + 6px border/padding
  const minReadablePickerPx = 100; // icon + "main.pdf" + chevron
  const rightCompactPx = 280; // undo/redo + divider + zoom + comments + icon-only apply-latex + save + refresh
  const rightFullLabelPx = 409; // rightCompactPx + "Apply Review to LaTeX" text

  const isSingleRow = width >= singleRowMin;
  const showFullLatexLabel = width >= fullLabelMin;
  const rightPx = showFullLatexLabel ? rightFullLabelPx : rightCompactPx;

  if (isSingleRow) {
    const remainingForLeft = width - headerChromePx - modeSwitchPx - rightPx;
    if (remainingForLeft < minReadablePickerPx) {
      throw new Error(`CRITICAL: Toolbar overlap risk at ${width}px (only ${remainingForLeft}px left for picker)`);
    }
    return { rowCount: 1, showFullLatexLabel, remainingForLeft, overlaps: false };
  }

  return { rowCount: 2, showFullLatexLabel, overlaps: false };
}

// Narrow & medium widths (including previously overlapping 540px–759px range) stay in 2-row layout
for (const mediumWidth of [380, 540, 600, 680, 759]) {
  const layout = evaluateMcpToolbarLayout(mediumWidth, uiHtml, uiCss);
  assert.equal(layout.rowCount, 2, `Expected 2-row layout at ${mediumWidth}px`);
  assert.equal(layout.showFullLatexLabel, false, `Expected compact apply-latex button at ${mediumWidth}px`);
  assert.equal(layout.overlaps, false);
}

// Medium-wide single-row widths (760px–899px): 1 row with compact Apply LaTeX icon button
for (const singleRowCompactWidth of [760, 820, 899]) {
  const layout = evaluateMcpToolbarLayout(singleRowCompactWidth, uiHtml, uiCss);
  assert.equal(layout.rowCount, 1, `Expected 1-row layout at ${singleRowCompactWidth}px`);
  assert.equal(layout.showFullLatexLabel, false, `Expected compact apply-latex button at ${singleRowCompactWidth}px`);
  assert(layout.remainingForLeft >= 260, `Expected generous picker room at ${singleRowCompactWidth}px`);
}

// Wide widths (>= 900px): 1 row with full "Apply Review to LaTeX" label
for (const wideWidth of [900, 1100, 1440]) {
  const layout = evaluateMcpToolbarLayout(wideWidth, uiHtml, uiCss);
  assert.equal(layout.rowCount, 1, `Expected 1-row layout at ${wideWidth}px`);
  assert.equal(layout.showFullLatexLabel, true, `Expected full apply-latex label at ${wideWidth}px`);
  assert(layout.remainingForLeft >= 270, `Expected generous picker room at ${wideWidth}px`);
}

// Ensure built dist/viewer.html contains the updated responsive rules (not stale 540px nowrap)
assert(
  /@container\s*\(\s*min-width:\s*760px\s*\)/.test(viewerHtml) || /@container\s*\(\s*width\s*>=\s*760px\s*\)/.test(viewerHtml),
  'Built dist/viewer.html must include updated 760px single-row @container breakpoint'
);
assert(
  !/@container\s*\(\s*min-width:\s*540px\s*\)/.test(viewerHtml) && !/@container\s*\(\s*width\s*>=\s*540px\s*\)/.test(viewerHtml),
  'Built dist/viewer.html must not contain stale 540px single-row breakpoint'
);

// Failure path: stale 540px breakpoint is rejected
assert.throws(
  () => evaluateMcpToolbarLayout(600, uiHtml, uiCss.replaceAll('760px', '540px')),
  /CRITICAL: Single-row flex-wrap: nowrap breakpoint \(540px\) must be >= 760px/
);
console.log('✅ PASS: MCP App 8: Responsive toolbar layout prevents picker/mode-button overlap across 380px–1440px');

if (existsSync(scratch)) {
  rmSync(scratch, { recursive: true, force: true });
}
