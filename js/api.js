(function (global) {
  "use strict";

  async function api(path, options = {}) {
    if (global.__orqellaSessionReady === false) {
      throw new Error(global.__orqellaSessionError?.error || "Unlock Orqella to continue.");
    }
    const response = await fetch(path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "X-Orqella": "1",
        ...(options.headers || {}),
      },
    });
    if (response.status === 401 && typeof location !== "undefined") {
      if (global.__orqellaCheckSession) {
        await global.__orqellaCheckSession();
      } else if (global.__orqellaSessionReady) {
        location.reload();
        return;
      }
    }
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { text }; }
    if (!response.ok) {
      throw Object.assign(new Error(body?.error || body?.text || `HTTP ${response.status}`), { status: response.status });
    }
    return body;
  }

  // A stalled inventory read must not block startup or the next refresh
  // forever. Mutations have separate confirmation and recovery semantics.
  async function read(path, { signal, ...options } = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, 15000);
    try {
      return await api(path, { ...options, signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted && !signal?.aborted) throw new Error("Hub request timed out.");
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    }
  }

  global.OrqellaApi = { api, read };
})(typeof window !== "undefined" ? window : globalThis);
