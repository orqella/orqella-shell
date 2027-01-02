(function (global) {
  "use strict";

  const kinds = { module: "App", dashboard: "Dashboard", build: "Build" };
  const validId = (value) => typeof value === "string" && /^(?!\.{1,2}$)[a-z0-9._-]{1,128}$/i.test(value);
  const validDestination = (kind, id, node) => typeof kind === "string" && Object.hasOwn(kinds, kind)
    && validId(id) && validId(node);
  const key = ({ kind, id, node }) => `${kind}:${node}:${id}`;
  let shell;
  let lastRecord;

  function record(kind, id, node) {
    if (!shell || !validDestination(kind, id, node)) return;
    lastRecord = { kind, id, node };
    return global.OrqellaApi.activity.record(lastRecord).catch(() => {});
  }

  function ago(at) {
    const minutes = Math.floor((Date.now() - at) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 1440)}d ago`;
  }

  async function readRecent(signal) {
    return global.OrqellaApi.activity.recent(signal);
  }

  async function focusBuild(item) {
    const { state, toast } = shell;
    const found = await global.OrqellaBuild.focusJob(item.id);
    if (state.node !== item.node || state.view !== "build") return;
    if (!found) {
      toast("Build session unavailable", "Refresh sessions to check again.", "bad");
      return;
    }
    record("build", item.id, item.node);
  }

  async function open(item) {
    const { state, openModule, selectNode, selectView, toast } = shell;
    const before = lastRecord;
    try {
      if (item.disabled) {
        if ((await selectNode(item.node)) === false || state.node !== item.node) return;
        if (!state.modules.some(m => m.id === item.id)) throw new Error("App no longer installed.");
        state.settingsModule = item.id;
        selectView("settings", "modules");
        return;
      }
      if (item.card) return await shell.openCard(item.node, item.id);
      if (item.kind === "module") {
        await openModule({ module: item.id, node: item.node, wake: true, path: "/" });
      } else {
        if (item.kind === "build") {
          if (state.node !== item.node && (await selectNode(item.node)) === false) return;
          if (state.node !== item.node) return;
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
    const { state } = shell;
    const ecosystem = global.OrqellaEcosystem;
    const inventory = new Map((ecosystem?.inventory?.() || []).map((node) => [node.id, node]));
    const nodes = state.nodes.filter((node) => validId(node.id) && !node.access_denied)
      .map(node => ({ ...node, name: shell.machineLabel?.(node.id) || node.name }));
    const items = new Map();
    const recent = new Map();
    const controller = new AbortController();
    let pending = 0;
    let failures = state.nodes.length - nodes.length;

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
        <p class="small muted" id="recentScope"></p>
        <div class="row spread wrap">
          <span class="small muted" role="status"></span>
          <button type="button" class="button ghost small-button" hidden>Clear recents for everyone</button>
        </div>
        <div class="search-results stack-sm"></div>
      </div>`;
    const input = dialog.querySelector("input");
    const results = dialog.querySelector(".search-results");
    const status = dialog.querySelector('[role="status"]');
    const clear = dialog.querySelector(".button");
    const hub = nodes.find(node => node.id === "local")?.name || "this hub";
    dialog.querySelector("#recentScope").textContent =
      `Everyone on ${hub} shares recent destinations and visit times. This list excludes prompts and links.`;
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
      return item;
    }

    function addApps(node, modules) {
      for (const app of modules) {
        if (!app.has_page && !app.has_overview) continue;
        const disabled = app.enabled === false;
        const card = !app.has_page && app.has_overview;
        const detail = disabled ? "Disabled · Open settings" : card ? "Card · View or add to board" : "";
        const item = add("module", node, app.id, app.name || app.id, detail);
        if (item) Object.assign(item, { card, disabled, unavailable: node.online === false && !node.wake && card });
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
      button.disabled = !!item.unavailable;
      meta.textContent = [kinds[item.kind], item.machine, item.online ? "Online" : item.unavailable ? "Offline" : "Offline · Wake to open",
        item.detail, at && `Last used ${ago(at)}`].filter(Boolean).join(" · ");
      button.append(title, meta);
      button.onclick = () => {
        dialog.close();
        void open(item);
      };
      wrap.append(button);
      if (item.kind === "module" && !item.disabled && ecosystem?.togglePin && ecosystem.isPinned) {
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

    function browseAppsRow() {
      const wrap = document.createElement("div");
      wrap.className = "row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pick-dir-row";
      const title = document.createElement("b");
      title.textContent = "Browse apps";
      const meta = document.createElement("div");
      meta.className = "small muted";
      meta.textContent = "Find, install and review apps on your computers";
      button.append(title, meta);
      button.onclick = () => {
        dialog.close();
        if (typeof shell.browseApps === "function") shell.browseApps();
        else shell.selectView("catalog");
      };
      wrap.append(button);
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
      const browseTerms = "browse apps catalog install app add";
      const browseMatch = !historyOnly && words.every((word) => browseTerms.includes(word));
      const used = (item) => recent.get(key(item)) || 0;
      matches.sort((a, b) => used(b) - used(a) || b.online - a.online ||
        (b.node === state.node) - (a.node === state.node) || a.name.localeCompare(b.name));
      const active = document.activeElement;
      const selected = active.closest("[data-destination]")?.dataset.destination;
      results.replaceChildren(...matches.map((item) => row(item, used(item))));
      if (browseMatch) results.append(browseAppsRow());
      if (selected) {
        const target = [...results.children].find((el) => el.dataset.destination === selected);
        const selector = active.matches(".icon-button") ? ".icon-button" : ".pick-dir-row";
        (target?.querySelector(selector) || input).focus({ preventScroll: true });
      }
      const total = matches.length + (browseMatch ? 1 : 0);
      clear.hidden = !recent.size;
      status.textContent = [
        total ? `${total} result${total === 1 ? "" : "s"}` : !pending && "No matches",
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
      if (!global.confirm(`Clear recent destinations for everyone on ${hub}? Pins, build sessions and change history will stay.`)) return;
      clear.disabled = true;
      try {
        await global.OrqellaApi.activity.clearRecent();
        lastRecord = null;
        for (const id of recent.keys()) {
          if (items.get(id)?.recentOnly) items.delete(id);
        }
        recent.clear();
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
    async function load(read, accept) {
      pending++;
      try {
        const data = await read(controller.signal);
        if (dialog.open) accept(data);
      } catch {
        failures++;
      } finally {
        pending--;
        render();
      }
    }

    function loadBuilds(node) {
      void load(async signal => (await global.OrqellaApi.workshop(node.id)).list(signal), jobs => {
        for (const job of jobs) {
          if (!validId(job.id)) continue;
          const module = validId(job.module_id) ? job.module_id : "New module";
          const name = `${job.kind === "edit" ? "Edit " : ""}${module} · ${job.id.slice(0, 8)}`;
          add("build", node, job.id, name, job.status);
        }
      });
    }

    for (const node of nodes) {
      if (node.id === "local") for (const dashboard of state.dashboards) add("dashboard", node, dashboard.id, dashboard.name);
      const snapshot = inventory.get(node.id);
      if (node.online === false) {
        addApps(node, snapshot?.inventory || snapshot?.modules || []);
        if (!snapshot?.modules?.length) failures++;
        continue;
      }
      if (snapshot?.live) addApps(node, snapshot.inventory || snapshot.modules);
      else if (node.id === state.node && !state.modulesError && state.modules) addApps(node, state.modules);
      else if (node.id === "local" && state.localModules) addApps(node, state.localModules);
      else void load(global.OrqellaApi.target(node.id).modules, apps => addApps(node, apps));
      if (!historyOnly) loadBuilds(node);
    }
    ecosystem?.loadPins?.().then(render);
    void load(readRecent, data => {
      const buildNodes = new Set();
      for (const entry of data) {
        const { kind, id, at } = entry;
        const node = kind === "dashboard" ? "local" : entry.node;
        const token = key({ kind, node, id });
        recent.set(token, Math.max(at, recent.get(token) || 0));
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
