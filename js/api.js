(function (global) {
  "use strict";

  let hub;
  let activity;
  const workshops = new Map();
  // UI commands still supply serialized JSON. The kit owns the wire format,
  // authentication checks, timeouts and cancellation. Never retry a mutation.
  async function api(path, { method = "GET", body, signal } = {}) {
    if (!hub || global.__orqellaSessionReady === false) {
      throw new Error(global.__orqellaSessionError?.error || "Unlock Orqella to continue.");
    }
    if (hub.state.phase === "reconnecting") await hub.check();
    return hub.request(path, {
      method, signal, body: body === undefined ? undefined : JSON.parse(body),
      timeoutMs: method === "GET" ? 15000 : 300000,
    });
  }

  global.OrqellaApi = Object.freeze({
    mountCard: (host, container, options) => host.mount(container, { ...options, hub, surface: "overview" }),
    mountPage: (host, container, options) => host.mount(container, { ...options, hub, surface: "page" }),
    api, read: api, target: id => hub.target(id), nodes: signal => hub.nodes(signal),
    updates(kind, info) {
      const session = hub;
      return import("./admin.js").then(({ updateAdmin }) => updateAdmin(session, kind, info));
    },
    request: (path, options) => hub.request(path, options),
    flushLayout: (...args) => hub?.flushLayout(...args),
    workshop(node) {
      if (!workshops.has(node)) {
        const session = hub;
        workshops.set(node, import("./admin.js").then(({ buildWorkshop }) => buildWorkshop(session, node)));
      }
      return workshops.get(node);
    },
    get activity() { return activity ??= global.OrqellaWorkspace.createActivity(hub); },
    bind(session) { hub = session; activity = null; workshops.clear(); },
  });
})(typeof window !== "undefined" ? window : globalThis);
