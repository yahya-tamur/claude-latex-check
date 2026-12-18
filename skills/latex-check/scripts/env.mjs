// Minimal browser globals for running the app's renderer in Node. jsdom is passed in because it
// may live in the plugin's data folder rather than next to this file.
export function setupBrowser(JSDOM) {
  const dom = new JSDOM('<!doctype html><div id=root></div>', { url: 'https://claude.ai/', pretendToBeVisual: true });
  const w = dom.window;
  w.matchMedia = () => ({ matches:false, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){} });
  for (const k of Object.getOwnPropertyNames(w)) if (!(k in globalThis)) try { globalThis[k] = w[k]; } catch {}
  // jsdom never lays anything out, so there's nothing for these to observe.
  class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
  for (const k of ['ResizeObserver', 'IntersectionObserver']) w[k] = globalThis[k] = Observer;
  // Newer Node has its own experimental Web Storage globals, which warn when touched and don't
  // act like a browser's: use jsdom's.
  for (const k of ['localStorage', 'sessionStorage'])
    Object.defineProperty(globalThis, k, { value: w[k], configurable: true, writable: true });
  globalThis.window = w; globalThis.self = w;
  w.performance.getEntriesByName ??= () => [];
}
