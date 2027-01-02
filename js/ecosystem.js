(function (global) {
  "use strict";

  // Home works without any installed modules or sandboxed frames.
  const Home = global.OrqellaHome;
  let $;
  let esc;
  let openModuleOnNode;
  let openCard;
  let state;
  let selectView;
  let wakeAndSelect;
  let openPermissions;
  let moduleIconUrl;
  let machineLabel;

  const CACHE_KEY = "orqella.ecosystem.cache.v1";
  const PINS_KEY = "orqella.ecosystem.pins.snapshot.v1";
  let pinQueue;
  let pinConflicts = [];
  let pinRevision = null;
  const REFRESH_SECONDS = 30;
  const sheet = {
    inventory: new Map(),
    errors: [],
    cache: { nodes: {} },
    pins: {},
    loading: false,
    loadedAt: null,
    request: null,
    timer: null,
    statusTimer: null,
    status: null,
    opening: null,
    offlineExpanded: false,
    overlay: null,
  };

  let mounted = null;
  let globalsInstalled = false;

  function install(ctx) {
    ({ $, esc, openModuleOnNode, openCard, state, selectView, wakeAndSelect, openPermissions, moduleIconUrl, machineLabel } = ctx);
    if (globalsInstalled) return;
    globalsInstalled = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) global.clearTimeout(sheet.timer);
      else if (mounted?.root.isConnected) resume();
    });
  }

  // ---------------------------------------------------------------------------
  // Formatting and safety
  // ---------------------------------------------------------------------------

  const errorText = (value) => {
    if (!value) return "Unknown error";
    if (typeof value === "string") return value;
    if (typeof value.message === "string") return value.message;
    return String(value);
  };


  const byId = (a, b) =>
    String(a?.id || "").localeCompare(String(b?.id || ""));

  const byName = (a, b) =>
    String(a?.name || "").localeCompare(String(b?.name || ""), undefined, {
      sensitivity: "base",
    });

  function formatAgo(value) {
    const parsed = Date.parse(value || "");
    if (!Number.isFinite(parsed)) return "";
    const seconds = Math.max(0, Math.round((Date.now() - parsed) / 1000));
    if (seconds < 45) return "just now";
    const minutes = Math.max(1, Math.round(seconds / 60));
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  function clock(value) {
    const date = value instanceof Date ? value : new Date(value || Date.now());
    if (!Number.isFinite(date.getTime())) return "";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function readJson(key, fallback) {
    try {
      const parsed = JSON.parse(global.OrqellaStore.storage().getItem(key) || "null");
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      return global.OrqellaStore.storage().setItem(key, JSON.stringify(value));
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Data
  // ---------------------------------------------------------------------------

  function compactModule(module) {
    if (!module || typeof module.id !== "string") return null;
    return {
      id: module.id,
      name: String(module.name || module.id),
      description: module.description ? String(module.description) : "",
      icon: module.icon ? String(module.icon) : null,
      has_page: module.has_page === true,
      has_overview: module.has_overview === true,
      enabled: module.enabled !== false,
    };
  }

  function normalizeCache(value) {
    const nodes = {};
    if (!value || typeof value !== "object" || !value.nodes) return { nodes };
    for (const [id, entry] of Object.entries(value.nodes)) {
      if (!id || !entry || !Array.isArray(entry.modules)) continue;
      const modules = entry.modules
        .map(compactModule)
        .filter(Boolean)
        .sort(byId);
      nodes[id] = {
        saved_at: typeof entry.saved_at === "string" ? entry.saved_at : "",
        name: typeof entry.name === "string" ? entry.name : "",
        modules,
      };
    }
    return { nodes };
  }

  function pinKey(nodeId, moduleId) {
    return global.OrqellaWorkspace.pinKey(nodeId, moduleId);
  }

  function isPinned(nodeId, moduleId) {
    return Object.prototype.hasOwnProperty.call(
      sheet.pins,
      pinKey(nodeId, moduleId),
    );
  }

  // Reuse the inventory fetched at startup and machine selection. Never keep
  // full module settings or socket credentials for every peer in the launcher.
  function seed(id, modules) {
    sheet.inventory.set(id, {
      at: Date.now(),
      modules: modules.map(compactModule).filter(Boolean).sort(byId),
    });
    sheet.errors = sheet.errors.filter(entry => entry.node !== id);
  }

  function buildNodes() {
    const errorByNode = new Map();
    for (const entry of sheet.errors) {
      if (entry && typeof entry.node === "string") {
        errorByNode.set(entry.node, entry);
      }
    }

    const nodes = [];
    for (const node of state.nodes) {
      const snapshot = sheet.inventory.get(node.id);
      const live = Boolean(snapshot && node.online !== false && !errorByNode.has(node.id));
      const cached = sheet.cache.nodes[node.id];
      const all = snapshot?.modules || cached?.modules || [];
      const modules = all.filter(module => (module.has_page || module.has_overview) && module.enabled);
      const errorEntry = errorByNode.get(node.id);
      nodes.push({
        id: node.id,
        name: String(node.name && machineLabel ? machineLabel(node.id) : node.name || cached?.name || node.id),
        originalName: String(node.name || cached?.name || node.id),
        local: node.local === true || node.id === "local",
        denied: Boolean(node.access_denied),
        wake: Boolean(node.wake && !node.access_denied),
        online: node.online !== false,
        live,
        cachedAt: live ? "" : (cached?.saved_at || ""),
        checkedAt: typeof node.checked_at === "string" ? node.checked_at : "",
        error: String(errorEntry?.error || node.error || ""),
        modules, inventory: all,
      });
    }

    nodes.sort((a, b) => {
      if (a.local !== b.local) return a.local ? -1 : 1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return byName(a, b);
    });
    return nodes;
  }

  function persistCache(nodes) {
    if (!nodes.length) return;
    const keep = new Set(nodes.map(node => node.id));
    for (const id of sheet.inventory.keys()) if (!keep.has(id)) sheet.inventory.delete(id);
    const next = {};
    for (const [id, entry] of Object.entries(sheet.cache.nodes || {})) {
      if (keep.has(id)) next[id] = entry;
    }
    const savedAt = new Date().toISOString();
    let changed = Object.keys(sheet.cache.nodes).length !== Object.keys(next).length;
    for (const node of nodes) {
      if (!node.live) continue;
      const { modules } = sheet.inventory.get(node.id);
      const previous = next[node.id];
      const unchanged = previous?.name === node.originalName
        && JSON.stringify(previous.modules) === JSON.stringify(modules);
      const lastSaved = Date.parse(previous?.saved_at || "") || 0;
      const refreshStamp = Date.now() - lastSaved > 5 * 60 * 1000;
      if (!unchanged || refreshStamp) {
        next[node.id] = { saved_at: savedAt, name: node.originalName, modules };
        changed = true;
      }
    }
    if (!changed) return;
    sheet.cache = { nodes: next };
    writeJson(CACHE_KEY, sheet.cache);
  }

  function pins() {
    if (pinQueue) return pinQueue;
    const storage = global.OrqellaStore.storage();
    const hub = state.info.config?.machine_id;
    const { draftShelf, createPinQueue } = global.OrqellaWorkspace;
    const shelf = draftShelf({ hub: hub || crypto.randomUUID(), product: "io.orqella.shell",
      installation: global.OrqellaShell?.installation || "official", target: "pins",
      storage: hub ? undefined : {} });
    pinQueue = createPinQueue(global.OrqellaApi.activity, shelf, {
      cached: readJson(PINS_KEY, null),
      changed({ visible, snapshot, conflicts }) {
        sheet.pins = visible;
        pinConflicts = conflicts;
        if (snapshot) {
          pinRevision = snapshot.revision;
          storage.setItem(PINS_KEY, JSON.stringify(snapshot));
        }
        requestRender();
      },
      failed(error) {
        setStatus(`Could not sync pinned modules: ${errorText(error)}`, true, 5000);
      },
    });
    storage.subscribe(key => {
      if ((key === PINS_KEY || key === null) && readJson(PINS_KEY, null)?.revision !== pinRevision) {
        void pinQueue.refresh();
      }
    });
    // A verified older pending edit has no reliable base. Ask the hub to
    // compare only; never turn a display cache into an unconditional write.
    const legacy = "orqella.ecosystem.pins.changes.v2";
    const changes = readJson(legacy, {});
    let migrated = true;
    for (const [key, value] of Object.entries(changes)) {
      try { if (!pinQueue.change(key, value, null)) migrated = false; }
      catch { /* Skip invalid migration entries. */ }
    }
    if (migrated) storage.removeItem(legacy);
    return pinQueue;
  }

  function loadPins() {
    sheet.cache = normalizeCache(readJson(CACHE_KEY, { nodes: {} }));
    return pins().refresh();
  }

  // ---------------------------------------------------------------------------
  // Icons
  // ---------------------------------------------------------------------------

  function initial(name) {
    return String(name || "?").trim().slice(0, 1).toUpperCase() || "?";
  }

  function renderMark(node, module) {
    const icon = node.online ? moduleIconUrl({ ...module, remote_node: node.id }) : "";
    // Tint the outline glyphs shipped by these modules. Preserve the original
    // artwork of full-color SVGs and third-party icons.
    const outline = module.icon === "ui/icon.svg" &&
      ["feed", "files", "system", "agent-harness", "vm-lab", "voice-assistant", "workspace-picker"].includes(module.id);
    return `<span class="app-mark tone-${Home.tone(module.id)}${icon ? "" : " no-icon"}" aria-hidden="true">${icon ? `<img class="app-icon${outline ? " outline-icon" : ""}" src="${esc(icon)}" alt="" loading="lazy" data-app-icon>` : ""}<span class="app-letter">${esc(initial(module.name))}</span></span>`;
  }

  function bindAppIcons(root) {
    root.querySelectorAll("img[data-app-icon]").forEach((image) => {
      const mark = image.closest(".app-mark");
      const missing = () => mark?.classList.add("icon-missing");
      if (image.classList.contains("outline-icon")) {
        // Defer the mask too, so it doesn't fetch every off-screen peer icon.
        const loaded = () => mark.style.setProperty("--symbol", `url("${image.src}")`);
        if (image.complete && image.naturalWidth) loaded();
        else image.addEventListener("load", loaded, { once: true });
      }
      image.addEventListener("error", missing, { once: true });
      if (image.complete && image.naturalWidth === 0) missing();
    });
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function pinButton(node, module) {
    const pinned = isPinned(node.id, module.id);
    return `<button class="app-pin" type="button" data-pin-module="${esc(module.id)}" data-node="${esc(node.id)}" aria-pressed="${pinned}" title="${pinned ? "Unpin" : "Pin"} ${esc(module.name)} on ${esc(node.name)}" aria-label="Pin ${esc(module.name)} on ${esc(node.name)}">${Home.icon("star")}</button>`;
  }

  // Group only the presentation. A launch or pin always addresses the
  // exact machine and module, never a display name or a preferred peer.
  function groupApps(nodes) {
    const apps = new Map();
    for (const node of nodes) {
      for (const module of node.modules) {
        if (!apps.has(module.id)) apps.set(module.id, []);
        apps.get(module.id).push({ node, module });
      }
    }
    return [...apps.values()].sort(([a], [b]) => byName(a.module, b.module) || byId(a.module, b.module));
  }

  function availability(node) {
    if (node.denied) return "Access denied";
    if (!node.online) return node.wake ? "Offline · Wake to open" : "Offline";
    return node.error ? "Unavailable" : "Online";
  }

  function launchAttrs(node, module) {
    const disabled = node.denied || (!node.online && !node.wake);
    const action = !node.online && node.wake ? "Wake and open" : "Open";
    return `data-open-module="${esc(module.id)}" data-node="${esc(node.id)}" ${disabled ? "disabled" : ""}
      aria-label="${action} ${esc(module.name)} on ${esc(node.name)}"`;
  }

  function renderPinned(apps) {
    const { cards, pinHeading, pinHint } = mounted.els;
    const pinned = apps.flat().filter(({ node, module }) => isPinned(node.id, module.id));
    pinHeading.hidden = !apps.length;
    pinHint.hidden = pinned.length > 0 || !apps.length;
    cards.hidden = !pinned.length;
    cards.innerHTML = pinned.map(({ node, module }, i) => `
      <div class="eco-pin">
        <button class="eco-feature tone-${Home.tone(module.id)}" type="button" ${launchAttrs(node, module)}>
          ${Home.art(i)}${renderMark(node, module)}<strong>${esc(module.name)}</strong>
          <span>${esc(node.name)}${node.online && !node.denied && !node.error ? "" : ` · ${availability(node)}`}</span>
        </button>
        ${pinButton(node, module)}
      </div>`).join("");
    bindAppIcons(cards);
  }

  function renderAppTile(choices) {
    const { node, module } = choices[0];
    const multiple = choices.length > 1;
    const pinned = choices.some(item => isPinned(item.node.id, module.id));
    const online = choices.some(item => item.node.online);
    const detail = multiple ? `${choices.length} machines` : node.name;
    const attrs = multiple
      ? `data-choose-machine="${esc(module.id)}" aria-haspopup="dialog" aria-label="Choose a machine for ${esc(module.name)}"`
      : launchAttrs(node, module);
    return `<div class="app-tile${pinned ? " is-pinned" : ""}${online ? "" : " is-offline"}">
      <button class="app-open" type="button" ${attrs} title="${esc(module.description || module.name)}">
        ${renderMark(node, module)}
        <span class="app-copy">
          <span class="app-name">${esc(module.name)}</span>
          <span class="app-machine">${online ? "" : "Offline · "}${!multiple && !module.has_page ? "Card · " : ""}${esc(detail)}</span>
        </span>
        ${multiple ? '<span class="app-chevron" aria-hidden="true">›</span>' : ""}
      </button>
      ${multiple ? "" : pinButton(node, module)}
    </div>`;
  }

  function startChoices(suggestion, dashboard) {
    const connected = state.tailnetStatus?.enabled ?? state.info.config?.tailnet?.enabled;
    return `<div class="eco-choices">
      <button type="button" data-home-action="direct">${Home.icon("devices")}<span>
        <strong>${esc(connected ? "Connect another device" : suggestion?.phone || "Use Orqella from your phone")}</strong>
        <small>${connected ? "Check your Tailscale connection and address." : "Set up private access with Tailscale."}</small>
      </span></button>
      ${dashboard
        ? `<button type="button" data-home-action="dashboard">${Home.icon("dashboard")}<span>
            <strong>${state.dashboards.length ? "Open your dashboard" : "Create a dashboard"}</strong>
            <small>Choose the cards you want to see at a glance.</small></span></button>`
        : `<button type="button" data-home-action="build">${Home.icon("build")}<span>
            <strong>Build an app of your own</strong><small>Start with an idea and a coding agent.</small></span></button>`}
    </div>`;
  }

  function renderStart(online) {
    const cards = online.some(node => sheet.inventory.get(node.id).modules.some(m => m.enabled && m.has_overview));
    const name = online.find(n => n.id === state.node)?.name || state.node;
    return `<div class="eco-intro">
      <h2>${cards ? "Your modules provide cards" : "What would you like to do?"}</h2>
      <p>${cards ? "Open a dashboard and choose Edit to add a card, or install an app with a page." :
        `Choose an app for ${esc(name)}. Review permissions before you install.`}</p>
      ${Home.starters()}
      ${startChoices(null, cards)}
    </div>`;
  }

  function renderFirst(node, module) {
    const suggestion = Home.suggestions.find(s => s.id === module.id);
    const pending = state.localModules.find(m => m.id === module.id)?.pending_permissions?.length;
    return `<div class="eco-first">
      <button type="button" class="eco-feature tone-${Home.tone(module.id)}" data-open-module="${esc(module.id)}" data-node="${esc(node.id)}">
        ${Home.art(Math.max(0, Home.suggestions.indexOf(suggestion)))}${renderMark(node, module)}
        <strong>${esc(module.name)} is installed on ${esc(node.name)}</strong>
        <span>${esc(suggestion?.text || module.description)}</span>
        <b>${module.has_page ? "Open" : "Find card:"} ${esc(module.name)} →</b>
      </button>
      ${pinButton(node, module)}
      ${pending ? `<button class="button ghost" type="button" data-review-first="${esc(module.id)}">Review permissions</button>` : ""}
      ${startChoices(suggestion, module.has_overview)}
    </div>`;
  }

  function renderApps(nodes, online) {
    const { els } = mounted;
    const apps = groupApps(nodes);
    renderPinned(apps);
    const ready = online.length && online.every(node => node.live && !node.error);
    const empty = ready && !apps.length;
    const first = ready && nodes.length === 1 && nodes[0].local && nodes[0].modules.length === 1
      && !isPinned(nodes[0].id, nodes[0].modules[0].id);
    els.search.hidden = empty;
    els.library.hidden = !apps.length || first;
    if (empty) {
      els.machines.innerHTML = renderStart(online);
    } else if (first) {
      els.machines.innerHTML = renderFirst(nodes[0], nodes[0].modules[0]);
    } else if (apps.length) {
      els.machines.innerHTML = `<div class="apps eco-grid">${apps.map(renderAppTile).join("")}</div>`;
    } else {
      els.machines.innerHTML = `<p class="eco-note">${sheet.loading ? "Reading apps…" : "No app pages available."}</p>`;
    }
    bindAppIcons(els.machines);
  }

  function renderOffline(nodes) {
    const els = mounted.els;
    const offline = nodes.filter((node) => !node.online);
    if (!offline.length) {
      els.offline.hidden = true;
      els.offlineBody.hidden = true;
      sheet.offlineExpanded = false;
      return;
    }
    els.offline.hidden = false;
    els.offlineCount.textContent = String(offline.length);
    els.offlineToggle.setAttribute(
      "aria-expanded",
      sheet.offlineExpanded ? "true" : "false",
    );
    els.offlineToggle.querySelector(".offline-chevron").textContent =
      sheet.offlineExpanded ? "⌄" : "›";
    els.offlineBody.hidden = !sheet.offlineExpanded;
    if (!sheet.offlineExpanded) {
      els.offlineBody.innerHTML = "";
      return;
    }
    els.offlineBody.innerHTML = offline.map((node) => {
      const checked = node.checkedAt
        ? `last checked ${formatAgo(node.checkedAt)}`
        : "offline";
      const cached = node.cachedAt
        ? `snapshot ${formatAgo(node.cachedAt)}`
        : "no cached apps";
      return `<article class="offline-machine" data-state="${node.error ? "warn" : "offline"}">
        <header class="offline-machine-head">
          <span class="status-dot ${node.error ? "warn" : "offline"}"></span>
          <span class="machine-name">${esc(node.name)}</span>
          <span class="machine-spacer"></span>
          <span class="offline-meta" title="${esc(node.error || "")}">${esc(checked)} · ${esc(cached)}</span>
          ${node.wake ? `<button class="button ghost" type="button" data-wake="${esc(node.id)}">Wake</button>` : ""}
        </header>
        ${node.denied ? '<span class="offline-hint">Access denied. Check pairing or Tailscale access.</span>' : ""}
      </article>`;
    }).join("");
  }

  function renderStatus() {
    const els = mounted.els;
    const problems = sheet.errors.map(entry => `${entry.name || entry.node}: ${entry.error || "unavailable"}`);
    const text = sheet.status?.text || problems.join(" · ");
    els.status.hidden = !text;
    els.status.textContent = text;
    els.status.classList.toggle("bad", sheet.status?.bad || problems.length > 0);
    if (mounted.pinConflicts !== pinConflicts) {
      mounted.pinConflicts = pinConflicts;
      els.pinConflicts.replaceChildren();
      for (const { key, value } of pinConflicts) {
        const [node, id] = key.split("\0");
        const label = sheet.inventory.get(node)?.modules.find(m => m.id === id)?.name || id;
        const row = document.createElement("p");
        row.className = "row wrap";
        row.append(`Kept the hub’s pin choice for ${label} on ${node}. `);
        const apply = document.createElement("button");
        apply.type = "button";
        apply.className = "button small-button";
        apply.textContent = value === null ? "Unpin instead" : "Pin instead";
        const reviewed = pinRevision;
        apply.onclick = () => changePin(key, value === null ? null : Date.now(), reviewed);
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.className = "button ghost small-button";
        dismiss.textContent = "Dismiss";
        dismiss.onclick = () => pins().dismiss(key);
        row.append(apply, dismiss);
        els.pinConflicts.append(row);
      }
      els.pinConflicts.hidden = !pinConflicts.length;
    }
  }

  function renderOverlay(nodes) {
    const els = mounted.els;
    const choices = sheet.overlay
      ? nodes.map(node => ({ node, module: moduleFor(node, sheet.overlay) })).filter(item => item.module)
      : [];
    if (!choices.length) {
      sheet.overlay = null;
      els.overlay.hidden = true;
      els.overlayBody.innerHTML = "";
      return;
    }
    els.overlayTitle.textContent = choices[0].module.name;
    els.overlayBody.innerHTML = choices.map(({ node, module }) => `
      <div class="app-tile">
        <button type="button" class="app-open" ${launchAttrs(node, module)}>
          <span class="status-dot ${node.denied || node.error ? "warn" : node.online ? "online" : ""}"></span>
          <span class="app-copy">
            <span class="app-name">${esc(node.name)}</span>
            <span class="app-machine">${availability(node)}${node.local ? " · This machine" : ""}</span>
          </span>
        </button>
        ${pinButton(node, module)}
      </div>`).join("");
    els.overlay.hidden = false;
  }

  function renderSummary(nodes, online) {
    const els = mounted.els;
    const offline = nodes.length - online.length;
    const selected = nodes.find(n => n.id === state.node);
    els.summary.textContent = nodes.length === 1 && online.length
      ? `${online[0].name} · Online`
      : `${online.length} online${offline ? ` · ${offline} offline` : ""}`;
    els.dot.className = `status-dot ${sheet.errors.length ? "warn" : online.length ? "online" : "offline"}`;
    els.refresh.title = sheet.loadedAt ? `Refresh Home · Updated ${clock(sheet.loadedAt)}` : "Refresh Home";
    els.add.title = `Add app on ${selected?.name || state.node}`;
  }

  let renderFrame = 0;
  function requestRender() {
    if (!renderFrame && mounted && !document.hidden) renderFrame = global.requestAnimationFrame(render);
  }

  function render() {
    if (renderFrame) global.cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    if (!mounted?.root.isConnected) return;
    if (sheet.status?.until && Date.now() > sheet.status.until) {
      sheet.status = null;
    }
    const nodes = buildNodes();
    const online = nodes.filter(n => n.online);
    renderSummary(nodes, online);
    renderStatus();
    // Status updates and unchanged polls must not recreate focused buttons.
    const signature = JSON.stringify([nodes, sheet.pins, state.node, sheet.offlineExpanded,
      state.dashboards.length, state.tailnetStatus?.enabled,
      nodes.length === 1 && state.localModules.filter(m => m.has_page && m.enabled).map(m => m.pending_permissions?.length),
      !online.some(n => n.modules.length) && online.some(n => !n.live) && sheet.loading]);
    const changed = signature !== mounted.signature;
    if (changed || mounted.overlay !== sheet.overlay) {
      const active = document.activeElement;
      const area = active?.closest("#ecoOverlay, #ecoMachines, #ecoCards, #ecoOfflineBody");
      if (changed) {
        mounted.signature = signature;
        renderApps(nodes, online);
        renderOffline(nodes);
      }
      renderOverlay(nodes);
      mounted.overlay = sheet.overlay;
      if (area && !active.isConnected && (area !== mounted.els.overlay || sheet.overlay)) {
        const focus = active.dataset;
        const key = ["chooseMachine", "openModule", "pinModule", "reviewFirst", "browseApps", "wake"].find(k => k in focus);
        if (key) {
          const buttons = [...area.querySelectorAll("button")];
          const next = buttons.find(b => b.dataset[key] === focus[key] && b.dataset.node === focus.node)
            || buttons.find(b => b.dataset.chooseMachine === focus[key] || b.dataset.openModule === focus[key])
            || buttons[0] || mounted.els.machines.querySelector(".app-open");
          next?.focus({ preventScroll: true });
        }
      }
    }
    mounted.els.refresh.disabled = sheet.loading;
    mounted.els.refresh.classList.toggle("is-loading", sheet.loading);
    mounted.els.machines.setAttribute(
      "aria-busy",
      sheet.loading || Boolean(sheet.opening) ? "true" : "false",
    );
  }

  function setStatus(text, bad = false, ttl = 0) {
    global.clearTimeout(sheet.statusTimer);
    sheet.status = text
      ? { text, bad, until: ttl ? Date.now() + ttl : 0 }
      : null;
    if (sheet.status && ttl) {
      sheet.statusTimer = global.setTimeout(() => {
        sheet.status = null;
        render();
      }, ttl);
    }
    requestRender();
  }

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  async function fetchInventory(node, signal, force) {
    const previous = sheet.inventory.get(node.id);
    if (!force && previous && Date.now() - previous.at < REFRESH_SECONDS * 1000) return;
    try {
      const modules = await global.OrqellaApi.target(node.id).modules(signal);
      if (signal.aborted || previous !== sheet.inventory.get(node.id)) return;
      seed(node.id, modules);
    } catch (error) {
      if (signal.aborted || previous !== sheet.inventory.get(node.id)) return;
      sheet.errors.push({ node: node.id, name: node.name || node.id, error: errorText(error) });
    }
    // Batch responses in one paint without waiting for a slow peer.
    requestRender();
  }

  async function load(force = false) {
    if (sheet.loading) return;
    if (
      !force && mounted
      && (mounted.els.machines.contains(document.activeElement)
        || mounted.els.overlay.contains(document.activeElement))
    ) {
      schedule(5000);
      return;
    }
    sheet.loading = true;
    sheet.status = null;
    global.clearTimeout(sheet.statusTimer);
    requestRender();
    const controller = new AbortController();
    sheet.request = controller;
    try {
      const nodes = state.nodes.filter(node => node.online !== false);
      sheet.errors = [];
      await Promise.all(nodes.map(node => fetchInventory(node, controller.signal, force)));
    } finally {
      if (!controller.signal.aborted) {
        sheet.request = null;
        sheet.loading = false;
        sheet.loadedAt = new Date();
        persistCache(buildNodes());
        requestRender();
        schedule();
      }
    }
  }

  function schedule(delay = REFRESH_SECONDS * 1000) {
    global.clearTimeout(sheet.timer);
    if (!mounted || document.hidden) return;
    sheet.timer = global.setTimeout(() => {
      if (!mounted?.root.isConnected || document.hidden) return;
      void loadPins();
      load();
    }, delay);
  }

  function resume() {
    void loadPins();
    const remaining = REFRESH_SECONDS * 1000 - (Date.now() - sheet.loadedAt);
    if (remaining <= 0 || state.nodes.some(n => n.online && !sheet.inventory.has(n.id))) load();
    else schedule(remaining);
  }

  function nodesChanged(previous) {
    if (!mounted) return;
    const before = new Map(previous.map(n => [n.id, n]));
    const changed = previous.length !== state.nodes.length || state.nodes.some(n => {
      const old = before.get(n.id);
      return !old || old.online !== n.online || old.name !== n.name || old.error !== n.error
        || Boolean(old.wake) !== Boolean(n.wake) || Boolean(old.access_denied) !== Boolean(n.access_denied);
    });
    if (!changed) return;
    for (const node of state.nodes) {
      if (node.online && !before.get(node.id)?.online) sheet.inventory.delete(node.id);
    }
    sheet.request?.abort();
    sheet.loading = false;
    requestRender();
    void load();
  }

  function unmount() {
    if (!mounted) return;
    mounted = null;
    global.clearTimeout(sheet.timer);
    global.clearTimeout(sheet.statusTimer);
    sheet.request?.abort();
    sheet.request = null;
    sheet.loading = false;
    sheet.opening = null;
    sheet.overlay = null;
    sheet.status = null;
  }

  // ---------------------------------------------------------------------------
  // Interactions
  // ---------------------------------------------------------------------------

  function nodeById(id) {
    return buildNodes().find((node) => node.id === id) || null;
  }

  function moduleFor(node, id) {
    return node?.modules.find((module) => module.id === id) || null;
  }

  async function openModule(node, module) {
    if (!node || !module) return;
    const wake = !node.online;
    const key = pinKey(node.id, module.id);
    if (sheet.opening?.key === key) return;
    const attempt = { key };
    sheet.opening = attempt;
    setStatus(wake ? `Waking ${node.name}…` : `Opening ${module.name}…`);
    try {
      if (!module.has_page && module.has_overview) return await openCard(node.id, module.id);
      const result = await openModuleOnNode({
        module: module.id,
        node: node.id,
        path: "/",
        wake,
      }, undefined, { rememberedLaunch: true });
      if (result?.native && result.rememberedState === "focused") {
        setStatus(`Focused ${module.name} app window.`, false, 3000);
      } else if (result?.native && result.rememberedState === "opened") {
        setStatus(`Opened ${module.name} in a new window.`, false, 3000);
      }
    } catch (error) {
      if (sheet.opening === attempt) setStatus(`Could not open ${module.name}: ${errorText(error)}`, true);
    } finally {
      if (sheet.opening === attempt) {
        sheet.opening = null;
        requestRender();
      }
    }
  }

  function togglePin(node, module) {
    const key = pinKey(node.id, module.id);
    changePin(key, Object.hasOwn(sheet.pins, key) ? null : Date.now());
  }

  function changePin(key, value, revision) {
    if (!pins().change(key, value, revision)) {
      setStatus("Pin change only in this tab until the hub confirms it.", true, 5000);
    }
    render();
  }

  function closeOverlay() {
    if (!sheet.overlay) return;
    sheet.overlay = null;
    render();
  }

  function handleClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest("button");
    if (!button) return;
    const data = button.dataset;
    if (data.wake) {
      const node = state.nodes.find(n => n.id === data.wake);
      if (node?.wake && !node.online) void wakeAndSelect(node);
      return;
    }
    if (data.reviewFirst) return openPermissions(data.reviewFirst);
    switch (data.homeAction) {
      case "search": return global.OrqellaSearch.show();
      case "history": return global.OrqellaSearch.show({ historyOnly: true });
      case "build": return selectView("build");
      case "direct": return Home.directSettings(selectView);
      case "dashboard": {
        const dashboard = state.dashboards[0];
        return dashboard ? selectView(`dashboard:${dashboard.id}`) : selectView("settings", "dashboards");
      }
    }
    if (data.pinModule) {
      event.preventDefault();
      const node = nodeById(data.node);
      const module = moduleFor(node, data.pinModule);
      if (node && module) togglePin(node, module);
      return;
    }
    if (data.openModule) {
      event.preventDefault();
      const node = nodeById(data.node);
      const module = moduleFor(node, data.openModule);
      closeOverlay();
      if (node && module) void openModule(node, module);
      return;
    }
    if (data.chooseMachine) {
      sheet.overlay = data.chooseMachine;
      render();
    }
  }

  // ---------------------------------------------------------------------------
  // Mounting
  // ---------------------------------------------------------------------------

  const markup = `
    <section class="eco" id="ecosystem" aria-label="Home">
      <header class="eco-head">
        <div>
          <h1>Home</h1>
          <p class="eco-summary"><span id="ecoDot"></span><span id="ecoSummary">Reading machines…</span></p>
        </div>
        <div class="eco-tools">
          <button class="icon-button eco-refresh" id="ecoRefresh" type="button" aria-label="Refresh Home">${Home.icon("refresh")}</button>
          <button class="button ghost" type="button" data-home-action="build">${Home.icon("build")}Build</button>
          <button class="button" type="button" data-browse-apps id="ecoAdd">${Home.icon("add")}Add app</button>
        </div>
      </header>
      <p class="eco-status" id="ecoStatus" role="status" hidden></p>
      <div id="ecoPinConflicts" aria-live="polite" hidden></div>
      <button class="eco-search" type="button" id="ecoSearch" data-home-action="search" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k">
        ${Home.icon("search")}Search apps, dashboards and builds<kbd>Ctrl / ⌘ K</kbd>
      </button>
      <section id="ecoPinned">
        <div class="eco-row"><h2 id="ecoPinHeading">Pinned</h2>
          <button class="eco-link" type="button" data-home-action="history" aria-haspopup="dialog">History →</button>
        </div>
        <p class="eco-note" id="ecoPinHint" hidden>Star an app on a machine to pin it here.</p>
        <div class="eco-cards" id="ecoCards"></div>
      </section>
      <h2 id="ecoLibrary" hidden>All apps</h2>
      <section class="machines" id="ecoMachines" aria-label="Apps" aria-busy="true">
        <div class="empty eco-empty">Reading machines…</div>
      </section>
      <section class="offline" id="ecoOffline" hidden>
        <button class="offline-toggle" id="ecoOfflineToggle" type="button" aria-expanded="false">
          <span class="status-dot"></span>
          <span>Offline machines</span>
          <span class="offline-count" id="ecoOfflineCount"></span>
          <span class="offline-chevron" aria-hidden="true">›</span>
        </button>
        <div class="offline-body" id="ecoOfflineBody" hidden></div>
      </section>
      <footer class="eco-foot">
        <button type="button" data-browse-apps>${Home.icon("box")}Browse apps</button>
        <button type="button" data-home-action="direct">${Home.icon("devices")}Connect a device</button>
        <a href="https://orqella.io/docs/#/guides/modules#from-a-package" target="_blank" rel="noopener noreferrer">How to import a shared module ↗</a>
      </footer>
      <div class="eco-overlay" id="ecoOverlay" hidden>
        <div class="eco-sheet" role="dialog" aria-modal="true" aria-labelledby="ecoOverlayAction ecoOverlayTitle">
          <header class="eco-sheet-head">
            <div>
              <p class="eyebrow" id="ecoOverlayAction">Choose a machine for</p>
              <h2 id="ecoOverlayTitle"></h2>
            </div>
            <button class="icon-button" id="ecoOverlayClose" type="button" aria-label="Close">×</button>
          </header>
          <div class="eco-sheet-body" id="ecoOverlayBody"></div>
        </div>
      </div>
    </section>`;

  function mount() {
    const core = $("coreView");
    core.classList.add("is-ecosystem");
    $("corePage").innerHTML = markup;
    core.scrollTop = 0;
    const els = {
      root: document.getElementById("ecosystem"),
      summary: document.getElementById("ecoSummary"),
      dot: $("ecoDot"),
      add: $("ecoAdd"),
      refresh: document.getElementById("ecoRefresh"),
      search: $("ecoSearch"),
      pinHeading: $("ecoPinHeading"),
      pinHint: $("ecoPinHint"),
      cards: $("ecoCards"),
      library: $("ecoLibrary"),
      machines: document.getElementById("ecoMachines"),
      offline: document.getElementById("ecoOffline"),
      offlineToggle: document.getElementById("ecoOfflineToggle"),
      offlineCount: document.getElementById("ecoOfflineCount"),
      offlineBody: document.getElementById("ecoOfflineBody"),
      status: document.getElementById("ecoStatus"),
      pinConflicts: $("ecoPinConflicts"),
      overlay: document.getElementById("ecoOverlay"),
      overlayTitle: document.getElementById("ecoOverlayTitle"),
      overlayBody: document.getElementById("ecoOverlayBody"),
      overlayClose: document.getElementById("ecoOverlayClose"),
    };
    mounted = { root: els.root, els };

    els.refresh.addEventListener("click", () => {
      if (!sheet.loading) {
        void loadPins();
        void load(true);
      }
    });
    els.offlineToggle.addEventListener("click", () => {
      sheet.offlineExpanded = !sheet.offlineExpanded;
      render();
    });
    els.overlayClose.addEventListener("click", closeOverlay);
    let overlayBackdropPress = false;
    els.overlay.addEventListener("pointerdown", (event) => {
      overlayBackdropPress = event.target === els.overlay;
    });
    els.overlay.addEventListener("pointercancel", () => {
      overlayBackdropPress = false;
    });
    els.overlay.addEventListener("click", (event) => {
      const shouldClose = overlayBackdropPress && event.target === els.overlay;
      overlayBackdropPress = false;
      if (shouldClose) closeOverlay();
    });
    els.root.addEventListener("click", handleClick);

    resume();
    render();
  }

  function renderView() {
    const core = $("coreView");
    core.classList.add("is-ecosystem");
    if (mounted && mounted.root.isConnected) {
      render();
      if (!sheet.loadedAt || Date.now() - sheet.loadedAt > REFRESH_SECONDS * 1000) {
        load();
      }
      return;
    }
    mount();
  }

  global.OrqellaEcosystem = { install, seed, nodesChanged, unmount, render: renderView, inventory: buildNodes,
    loadPins, resumePins: () => pinQueue?.refresh(), isPinned, togglePin };
})(typeof window !== "undefined" ? window : globalThis);
