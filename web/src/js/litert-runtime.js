// LiteRT.js (TensorFlow Lite in WASM), loaded once and shared by sound and
// photo identification. Downloaded on first use and kept by the service worker.
const WASM_DIR = new URL('../vendor/litert/', import.meta.url).href;

let runtime = null;

/**
 * import() for a script that may have to be downloaded first. Many browsers
 * never try again after a failed import, so without a signal it would stay
 * broken until the app is restarted: only import what has been fetched.
 */
export async function importOnline(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
  await resp.arrayBuffer();
  return import(url);
}

/** -> the LiteRT module ({ loadAndCompile, Tensor, … }), initialised. */
export function liteRt() {
  runtime ??= (async () => {
    const lib = await importOnline(new URL('../vendor/litert/litert.js', import.meta.url).href);
    await lib.loadLiteRt(WASM_DIR);
    return lib;
  })().catch((err) => {
    runtime = null;
    throw err;
  });
  return runtime;
}
