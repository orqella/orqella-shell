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

  global.OrqellaApi = { api };
})(typeof window !== "undefined" ? window : globalThis);
