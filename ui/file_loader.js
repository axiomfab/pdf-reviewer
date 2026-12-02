export const MAX_ANTIGRAVITY_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB host cap
export const CHUNK_READ_BYTES = 512 * 1024; // 512 KiB (< 1 MiB CallToolResult cap)
export const MAX_CONCURRENT_CHUNK_CALLS = 4; // Antigravity MCP App concurrency limit

/**
 * Decodes a base64 string into a Uint8Array.
 * @param {string} b64
 * @returns {Uint8Array}
 */
export function base64ToUint8Array(b64) {
  if (typeof b64 !== 'string') {
    throw new Error('CRITICAL: base64 payload must be a string');
  }
  const cleaned = b64.replace(/\s+/g, '');
  if (!cleaned) return new Uint8Array(0);
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Encodes a Uint8Array into a base64 string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function uint8ArrayToBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('CRITICAL: bytes must be a Uint8Array');
  }
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

/**
 * Pure-JS SHA-256 fallback for opaque-origin sandboxed iframes where `crypto.subtle` is unavailable.
 * @param {Uint8Array} data
 * @returns {string}
 */
export function sha256PureJs(data) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  const bitLenHi = Math.floor((data.length * 8) / 0x100000000);
  const bitLenLo = (data.length * 8) >>> 0;
  const padLen = ((data.length + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, bitLenHi, false);
  view.setUint32(padLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Computes the lowercase 64-character SHA-256 hex digest of a Uint8Array,
 * preferring WebCrypto (`crypto.subtle.digest`) and falling back to pure JS.
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function computeSha256Hex(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('CRITICAL: computeSha256Hex requires a Uint8Array');
  }
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer;
      const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {}
  }
  return sha256PureJs(bytes);
}

/**
 * Extracts structured JSON data from an MCP `CallToolResult`.
 * @param {any} toolResult
 * @returns {any}
 */
export function unwrapToolResult(toolResult) {
  if (!toolResult) return null;
  if (toolResult.isError) {
    const errText = toolResult.content?.[0]?.text || 'MCP tool call failed';
    throw new Error(errText);
  }
  if (toolResult.structuredContent && typeof toolResult.structuredContent === 'object') {
    return toolResult.structuredContent;
  }
  const textBlock = toolResult.content?.find((c) => c.type === 'text' && typeof c.text === 'string');
  if (textBlock) {
    return JSON.parse(textBlock.text);
  }
  return null;
}

/**
 * Streams a workspace PDF via bounded `read_pdf_chunk` calls (`<= 512 KiB` per call,
 * at most 4 calls in flight) so oversized (>10 MiB) preprints load smoothly without
 * hitting `antigravity-file://` (10 MiB) or `CallToolResult` (1 MiB) limits.
 * @param {any} app
 * @param {string} pdfPath
 * @param {{chunkSize?: number, onProgress?: (info: {loaded: number, total: number}) => void}} [opts={}]
 * @returns {Promise<{bytes: Uint8Array, mtime: number, sha256: string}>}
 */
export async function streamWorkspacePdfChunks(app, pdfPath, opts = {}) {
  if (!app || typeof app.callServerTool !== 'function') {
    throw new Error('CRITICAL: Valid MCP App instance is required for chunked streaming');
  }
  if (!pdfPath || typeof pdfPath !== 'string') {
    throw new Error('CRITICAL: pdfPath is required for chunked streaming');
  }
  const chunkSize = opts.chunkSize || CHUNK_READ_BYTES;

  const firstRes = unwrapToolResult(
    await app.callServerTool({
      name: 'read_pdf_chunk',
      arguments: { pdfPath, offset: 0, length: chunkSize },
    })
  );

  const totalBytes = Number(firstRes.totalBytes) || 0;
  const firstChunk = base64ToUint8Array(firstRes.chunkBase64 || '');
  if (opts.onProgress) {
    opts.onProgress({ loaded: firstChunk.byteLength, total: totalBytes });
  }

  if (firstRes.eof || firstChunk.byteLength >= totalBytes) {
    const sha256 = firstRes.sha256 || (await computeSha256Hex(firstChunk));
    return { bytes: firstChunk, mtime: firstRes.mtime, sha256 };
  }

  const fullBytes = new Uint8Array(totalBytes);
  fullBytes.set(firstChunk, 0);
  let loaded = firstChunk.byteLength;

  const offsets = [];
  for (let off = firstChunk.byteLength; off < totalBytes; off += chunkSize) {
    offsets.push(off);
  }

  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(MAX_CONCURRENT_CHUNK_CALLS, offsets.length) },
    async () => {
      while (cursor < offsets.length) {
        const idx = cursor++;
        const offset = offsets[idx];
        const part = unwrapToolResult(
          await app.callServerTool({
            name: 'read_pdf_chunk',
            arguments: { pdfPath, offset, length: chunkSize },
          })
        );
        const bytes = base64ToUint8Array(part.chunkBase64 || '');
        fullBytes.set(bytes, offset);
        loaded += bytes.byteLength;
        if (opts.onProgress) {
          opts.onProgress({ loaded, total: totalBytes });
        }
      }
    }
  );
  await Promise.all(workers);

  const sha256 = await computeSha256Hex(fullBytes);
  return { bytes: fullBytes, mtime: firstRes.mtime, sha256 };
}

/**
 * Loads PDF bytes from a host-mediated `antigravity-file://` opaque resource URI,
 * enforcing the 10 MiB size guard and automatically falling back to chunked local
 * MCP server streaming when a workspace PDF exceeds 10 MiB.
 * @param {any} app
 * @param {{name?: string, resourceUri: string}} fileHandle
 * @param {{maxBytes?: number, onProgress?: (info: {loaded: number, total: number}) => void}} [opts={}]
 * @returns {Promise<{bytes: Uint8Array, sha256: string, source: 'antigravity-file' | 'chunked-fallback', resolvedWorkspace?: any}>}
 */
export async function loadPdfFromAntigravityFile(app, fileHandle, opts = {}) {
  if (!app || typeof app.readServerResource !== 'function') {
    throw new Error('CRITICAL: Valid MCP App instance required');
  }
  if (!fileHandle || typeof fileHandle.resourceUri !== 'string' || !fileHandle.resourceUri.trim()) {
    throw new Error('CRITICAL: fileHandle.resourceUri is required');
  }

  const maxBytes = opts.maxBytes || MAX_ANTIGRAVITY_FILE_BYTES;
  const resourceUri = fileHandle.resourceUri.trim();

  try {
    const readRes = await app.readServerResource({ uri: resourceUri });
    const content = readRes?.contents?.[0];
    if (!content) {
      throw new Error(`Empty resource response for ${resourceUri}`);
    }
    const bytes = typeof content.blob === 'string'
      ? base64ToUint8Array(content.blob)
      : new TextEncoder().encode(content.text || '');

    if (bytes.byteLength > maxBytes) {
      throw new Error(`File size (${bytes.byteLength} bytes) exceeds 10 MiB host limit`);
    }

    const sha256 = await computeSha256Hex(bytes);
    return {
      bytes,
      sha256,
      source: 'antigravity-file',
    };
  } catch (readErr) {
    // 10 MiB Size-Guard Fallback: resolve by filename on local MCP server and stream chunks
    if (fileHandle.name && typeof app.callServerTool === 'function') {
      const resolved = unwrapToolResult(
        await app.callServerTool({
          name: 'resolve_workspace_pdf',
          arguments: { fileName: fileHandle.name },
        })
      );
      if (resolved?.matched && resolved.pdfPath) {
        const streamed = await streamWorkspacePdfChunks(app, resolved.pdfPath, {
          onProgress: opts.onProgress,
        });
        return {
          bytes: streamed.bytes,
          sha256: streamed.sha256,
          source: 'chunked-fallback',
          resolvedWorkspace: resolved,
          oversizedReason: readErr?.message || 'Host 10 MiB read limit exceeded',
        };
      }
    }

    const err = new Error(
      `PDF exceeds the 10 MiB antigravity-file:// host read limit (${readErr?.message || 'read failed'}). Open PDF Reviewer in the Side Panel (aux_pane) inside the document's workspace for chunked streaming.`
    );
    err.code = 'OVERSIZED_PDF_FALLBACK_REQUIRED';
    throw err;
  }
}
