(function (global) {
  "use strict";

  const RECENTS = "/api/v1/recents";
  const kinds = { module: "App", dashboard: "Dashboard", build: "Build" };
  const validId = (value) => typeof value === "string" && /^(?!\.{1,2}$)[a-z0-9._-]{1,128}$/i.test(value);
  const validDestination = (kind, id, node) => typeof kind === "string" && Object.hasOwn(kinds, kind)
    && validId(id) && validId(node);
  const key = ({ kind, id, node }) => `${kind}:${node}:${id}`;
  let shell;
  let writes = Promise.resolve();
  let lastRecord;

  // Serialize navigation and clear so a slow POST can't restore cleared history.
  // History is optional on older hubs; it must never delay navigation.
  function write(options) {
    const request = writes.then(() => shell.api(RECENTS, options));
    writes = request.catch(() => {});
    return request;
  }

  function record(kind, id, node) {
    if (!shell || !validDestination(kind, id, node)) return;
    lastRecord = { kind, id, node };
    write({ method: "POST", body: JSON.stringify(lastRecord) });
    return writes;
  }

  function ago(at) {
    const minutes = Math.floor((Date.now() - at) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 1440)}d ago`;
  }

  function recentEntries(data) {
    const entries = new Map();
    for (const entry of Array.isArray(data?.recent) ? data.recent : []) {
      if (!entry || !validDestination(entry.kind, entry.id, entry.node) || !Number.isFinite(entry.at)) continue;
      const token = key(entry);
      if (!entries.has(token) || entries.get(token).at < entry.at) entries.set(token, entry);
    }
    return [...entries.values()].sort((a, b) => b.at - a.at);
  }

  async function readRecent(signal) {
    await writes;
    return recentEntries(await shell.read(RECENTS, { signal, cache: "no-store" }));
  }

  // Build renders the list asynchronously in state.jobs order. Some jobs have
  // no associated conversation or action buttons, so target the article itself.
  function focusBuild(item) {
    const { state, toast } = shell;
    const list = document.getElementById("jobList");
    if (!list) return;
    const observer = new MutationObserver(finish);
    const timer = setTimeout(finish, 15000);
    function finish() {
      clearTimeout(timer);
      observer.disconnect();
      if (!list.isConnected || state.node !== item.node || state.view !== "build") return;
      const index = state.jobs.findIndex((job) => job.id === item.id);
      const row = list.querySelectorAll(".job")[index];
      if (!row) {
        toast("Build session unavailable", "Refresh sessions to check again.", "bad");
        return;
      }
      row.tabIndex = -1;
      row.setAttribute("aria-label", item.name);
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "center" });
      record("build", item.id, item.node);
    }
    if (list.childElementCount) finish();
    else observer.observe(list, { childList: true });
  }

  async function open(item) {
    const { state, openModule, selectNode, selectView, toast } = shell;
    const before = lastRecord;
    try {
      if (item.kind === "module") {
        await openModule({ module: item.id, node: item.node, wake: true, path: "/" });
      } else {
        if (state.node !== item.node && (await selectNode(item.node)) === false) return;
        if (state.node !== item.node) return;
        if (item.kind === "build") {
          selectView("build");
          focusBuild(item);
          return;
        }
        if (!state.dashboards.some((dashboard) => dashboard.id === item.id)) {
          throw new Error("Dashboard no longer exists.");
        }
        selectView(`dashboard:${item.id}`);
      }
      // General shell navigation may have already recorded this selection.
      if (before === lastRecord || !lastRecord || key(lastRecord) !== key(item)) record(item.kind, item.id, item.node);
    } catch (error) {
      toast("Could not open destination", error.message, "bad");
    }
  }

  function show({ historyOnly = false } = {}) {
    if (global.__orqellaSessionReady === false || document.querySelector("dialog[open]")) return;
    if ([...document.querySelectorAll('[aria-modal="true"]')].some((el) => el.getClientRects().length)) return;
    const { state, api } = shell;
    const ecosystem = global.OrqellaEcosystem;
    const inventory = new Map((ecosystem?.inventory?.() || []).map((node) => [node.id, node]));
    const nodes = state.nodes.filter((node) => validId(node.id));
    const items = new Map();
    const recent = new Map();
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: "no-store" };
    let pending = 0;
    let failures = 0;

    const dialog = document.createElement("dialog");
    dialog.className = "modal-box";
    dialog.id = "destinationSearch";
    dialog.setAttribute("aria-labelledby", "destinationTitle");
    dialog.innerHTML = `
      <style>
        #destinationSearch { color: var(--ink); width: min(560px, 95vw); padding: 16px; }
        #destinationSearch::backdrop { background: var(--overlay-bg); }
        #destinationSearch .search-results { overflow: auto; max-height: 52dvh; padding: 3px; }
        #destinationSearch .pick-dir-row { flex: 1; min-width: 0; overflow-wrap: anywhere; }
        #destinationSearch .pick-dir-row:focus-visible { outline: 2px solid var(--mint); }
        #destinationSearch .icon-button { flex: none; width: 40px; height: 40px; }
        #destinationSearch [aria-pressed=true] { color: var(--mint); }
      </style>
      <div class="stack-sm">
        <div class="row spread">
          <h2 id="destinationTitle">${historyOnly ? "Recent destinations" : "Open on a machine"}</h2>
          <button class="icon-button" type="button" aria-label="Close search">×</button>
        </div>
        <input class="field" type="search" autocomplete="off" autofocus
          aria-label="Search apps, dashboards and build sessions" placeholder="App, dashboard, build or machine">
        <div class="row spread">
          <span class="small muted" role="status"></span>
          <button type="button" class="button ghost small-button" hidden>Clear recents</button>
        </div>
        <div class="search-results stack-sm"></div>
      </div>`;
    const input = dialog.querySelector("input");
    const results = dialog.querySelector(".search-results");
    const status = dialog.querySelector('[role="status"]');
    const clear = dialog.querySelector(".button");
    dialog.querySelector(".icon-button").onclick = () => dialog.close();
    dialog.onclose = () => {
      controller.abort();
      dialog.remove();
    };
    document.body.append(dialog);
    dialog.showModal();

    function add(kind, node, id, name, detail = "") {
      if (!validId(id)) return;
      const item = { kind, node: node.id, machine: node.name || node.id, online: node.online !== false, id, name, detail };
      items.set(key(item), item);
    }

    function addApps(node, modules) {
      for (const app of modules) {
        if (app.has_page && app.enabled !== false) add("module", node, app.id, app.name || app.id);
      }
    }

    function row(item, at) {
      const wrap = document.createElement("div");
      wrap.className = "row";
      wrap.dataset.destination = key(item);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pick-dir-row";
      const title = document.createElement("b");
      title.textContent = item.name;
      const meta = document.createElement("div");
      meta.className = "small muted";
      meta.textContent = [kinds[item.kind], item.machine, item.online ? "Online" : "Offline · Wake to open",
        item.detail, at && `Last used ${ago(at)}`].filter(Boolean).join(" · ");
      button.append(title, meta);
      button.onclick = () => {
        dialog.close();
        void open(item);
      };
      wrap.append(button);
      if (item.kind === "module" && ecosystem?.togglePin && ecosystem.isPinned) {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "icon-button";
        pin.setAttribute("aria-label", `Pin ${item.name} on ${item.machine}`);
        function update() {
          const pinned = ecosystem.isPinned(item.node, item.id);
          pin.setAttribute("aria-pressed", String(pinned));
          pin.textContent = pinned ? "★" : "☆";
        }
        pin.onclick = () => {
          ecosystem.togglePin({ id: item.node }, { id: item.id });
          update();
        };
        update();
        wrap.append(pin);
      }
      return wrap;
    }

    function render() {
      if (!dialog.open) return;
      const words = input.value.toLowerCase().trim().split(/\s+/);
      const matches = [...items.values()].filter((item) => {
        if (historyOnly && !recent.has(key(item))) return false;
        const text = [item.name, item.id, item.machine, item.node, kinds[item.kind], item.detail,
          item.online ? "online" : "offline"].join(" ").toLowerCase();
        return words.every((word) => text.includes(word));
      });
      const used = (item) => recent.get(key(item)) || 0;
      matches.sort((a, b) => used(b) - used(a) || b.online - a.online ||
        (b.node === state.node) - (a.node === state.node) || a.name.localeCompare(b.name));
      const active = document.activeElement;
      const selected = active.closest("[data-destination]")?.dataset.destination;
      results.replaceChildren(...matches.map((item) => row(item, used(item))));
      if (selected) {
        const target = [...results.children].find((el) => el.dataset.destination === selected);
        const selector = active.matches(".icon-button") ? ".icon-button" : ".pick-dir-row";
        (target?.querySelector(selector) || input).focus({ preventScroll: true });
      }
      clear.hidden = !recent.size;
      status.textContent = [
        matches.length ? `${matches.length} result${matches.length === 1 ? "" : "s"}` : !pending && "No matches",
        recent.size && matches.some(used) ? "Recent first" : "",
        pending && "Searching…", failures && "Some results unavailable",
      ].filter(Boolean).join(" · ");
    }

    input.oninput = () => {
      results.scrollTop = 0;
      render();
    };
    dialog.onkeydown = (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") event.stopPropagation();
      const buttons = [...results.querySelectorAll(".pick-dir-row")];
      if (event.target === input && event.key === "Enter") {
        event.preventDefault();
        buttons[0]?.click();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const index = buttons.indexOf(event.target);
        if (event.key === "ArrowDown") buttons[index + 1]?.focus();
        else (buttons[index - 1] || input).focus();
      }
    };
    clear.onclick = async () => {
      clear.disabled = true;
      try {
        await write({ method: "DELETE" });
        lastRecord = null;
        for (const id of recent.keys()) {
          if (items.get(id)?.recentOnly) items.delete(id);
        }
        recent.clear();
        ecosystem?.clearRecent?.();
        if (historyOnly) return dialog.close();
        input.focus();
        render();
      } catch {
        status.textContent = "Could not clear recents. Try again.";
      } finally {
        clear.disabled = false;
      }
    };

    // Populate independently: one slow peer must not block the other machines.
    async function load(path, accept) {
      pending++;
      try {
        if (path === RECENTS) await writes;
        const data = await api(path, options);
        if (dialog.open) accept(data);
      } catch {
        failures++;
      } finally {
        pending--;
        render();
      }
    }

    function loadBuilds(node) {
      const path = global.OrqellaSettings?.buildApi?.(node.id) || `/api/v1/nodes/${encodeURIComponent(node.id)}/build`;
      void load(path, jobs => {
        for (const job of jobs) {
          if (!validId(job.id)) continue;
          const module = validId(job.module_id) ? job.module_id : "New module";
          const name = `${job.kind === "edit" ? "Edit " : ""}${module} · ${job.id.slice(0, 8)}`;
          add("build", node, job.id, name, job.status);
        }
      });
    }

    for (const node of nodes) {
      for (const dashboard of state.dashboards) add("dashboard", node, dashboard.id, dashboard.name);
      const snapshot = inventory.get(node.id);
      if (node.online === false) {
        addApps(node, snapshot?.modules || []);
        continue;
      }
      const base = `/api/v1/nodes/${encodeURIComponent(node.id)}`;
      if (snapshot?.live) addApps(node, snapshot.modules);
      else if (node.id === state.node && !state.modulesError && state.modules) addApps(node, state.modules);
      else if (node.id === "local" && state.localModules) addApps(node, state.localModules);
      else void load(`${base}/modules`, (apps) => addApps(node, apps));
      if (!historyOnly) loadBuilds(node);
    }
    ecosystem?.loadPins?.().then(render);
    void load(RECENTS, data => {
      const buildNodes = new Set();
      for (const entry of recentEntries(data)) {
        const { kind, id, node, at } = entry;
        const token = key(entry);
        recent.set(token, at);
        // A phone may not yet have the desktop's offline app inventory.
        const machine = nodes.find((entry) => entry.id === node);
        if (historyOnly && kind === "build" && machine?.online) buildNodes.add(machine);
        if (!items.has(token) && machine?.online === false && kind !== "dashboard") {
          add(kind, machine, id, id);
          items.get(token).recentOnly = true;
        }
      }
      buildNodes.forEach(loadBuilds);
    });
    render();
  }

  function init(context) {
    shell = context;
    if (document.getElementById("searchButton")) return;
    const button = document.createElement("button");
    button.id = "searchButton";
    button.type = "button";
    button.className = "nav-item";
    button.title = "Search (Ctrl/⌘ K)";
    button.setAttribute("aria-label", "Search");
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-keyshortcuts", "Control+k Meta+k");
    button.innerHTML = `<span class="nav-glyph" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg></span><span class="nav-label">Search</span>`;
    button.onclick = () => show();
    document.getElementById("utilityNav").prepend(button);
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
          !event.isComposing && event.key.toLowerCase() === "k") {
        event.preventDefault();
        show();
      }
    });
  }

  global.OrqellaSearch = { init, record, readRecent, ago, open, show };
})(typeof window !== "undefined" ? window : globalThis);
