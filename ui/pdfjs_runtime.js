import pdfCoreRaw from '../sidecars/panel/lib/pdf.min.js?raw';
import pdfWorkerRaw from '../sidecars/panel/lib/pdf.worker.min.js?raw';

let initPromise = null;

/**
 * Evaluates an inlined script string via a DOM `<script>` element so it complies with
 * MCP App CSP (`default-src 'none'` with inline scripts allowed and no `unsafe-eval`).
 * @param {string} sourceText
 */
function injectInlineScript(sourceText) {
  const scriptEl = document.createElement('script');
  scriptEl.textContent = sourceText;
  (document.head || document.documentElement).appendChild(scriptEl);
  scriptEl.remove();
}

/**
 * Attempts to spawn a background PDF.js Web Worker from an inlined `blob:` URL.
 * Resolves to the live `Worker` instance when CSP permits `blob:` workers, or `null`
 * if blocked under `default-src 'none'` so fake-worker fallback can take over seamlessly.
 * @param {string} workerCode
 * @returns {Promise<{worker: Worker | null, blobUrl: string | null}>}
 */
async function trySpawnBlobWorker(workerCode) {
  if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
    return { worker: null, blobUrl: null };
  }
  let blobUrl = null;
  try {
    blobUrl = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
    const worker = new Worker(blobUrl);
    const ok = await new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.removeEventListener('message', onMsg);
        worker.removeEventListener('error', onErr);
        resolve(val);
      };
      const onMsg = () => finish(true);
      const onErr = (ev) => {
        if (ev?.preventDefault) ev.preventDefault();
        finish(false);
      };
      const timer = setTimeout(() => finish(true), 120);
      worker.addEventListener('message', onMsg);
      worker.addEventListener('error', onErr);
    });
    if (ok) {
      return { worker, blobUrl };
    }
    worker.terminate();
    URL.revokeObjectURL(blobUrl);
    return { worker: null, blobUrl: null };
  } catch {
    if (blobUrl) {
      try { URL.revokeObjectURL(blobUrl); } catch {}
    }
    return { worker: null, blobUrl: null };
  }
}

/**
 * Initializes PDF.js (`globalThis.pdfjsLib`) inside an isolated MCP App iframe,
 * preferring an inlined `blob:` Web Worker and falling back to an in-memory fake worker
 * (`globalThis.pdfjsWorker`) when strict CSP blocks `worker-src blob:`.
 * @returns {Promise<{pdfjsLib: any, workerMode: 'blob' | 'fake'}>}
 */
export function ensurePdfJsReady() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!globalThis.pdfjsLib) {
      injectInlineScript(pdfCoreRaw);
    }
    const pdfjsLib = globalThis.pdfjsLib;
    if (!pdfjsLib) {
      throw new Error('CRITICAL: Failed to initialize inlined PDF.js library');
    }

    const { worker, blobUrl } = await trySpawnBlobWorker(pdfWorkerRaw);
    if (worker) {
      pdfjsLib.GlobalWorkerOptions.workerPort = worker;
      if (blobUrl) pdfjsLib.GlobalWorkerOptions.workerSrc = blobUrl;
      return { pdfjsLib, workerMode: 'blob' };
    }

    // CSP fake-worker fallback: populate globalThis.pdfjsWorker on main thread via inline <script>
    if (!globalThis.pdfjsWorker) {
      injectInlineScript(pdfWorkerRaw);
    }
    if (pdfjsLib.PDFWorkerUtil) {
      pdfjsLib.PDFWorkerUtil.isWorkerDisabled = true;
    }
    return { pdfjsLib, workerMode: 'fake' };
  })();
  return initPromise;
}
