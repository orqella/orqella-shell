(function (global) {
  "use strict";

  // Home works without any installed modules or sandboxed frames.
  const Home = global.OrqellaHome;
  let $;
  let esc;
  let api;
  let read;
  let openModuleOnNode;
  let state;
  let selectView;
  let wakeAndSelect;
  let openPermissions;

  const CACHE_KEY = "orqella.ecosystem.cache.v1";
  const PINS_KEY = "orqella.ecosystem.pins.v1";
  const PINS_SYNCED_KEY = "orqella.ecosystem.pins.synced.v1";
  const PINS_PENDING_KEY = "orqella.ecosystem.pins.pending.v1";
  const CHANGES_KEY = "orqella.ecosystem.pins.changes.v2";
  const GROUPED_KEY = "orqella.home.grouped";
  let pinChanges = {};
  let patchSupported = false;
  let pinGeneration = 0;
  let pinsRequest;
  const REFRESH_SECONDS = 30;
  const MODULE_ICON_EXTENSIONS = /\.(svg|png|jpe?g|gif|webp|ico)$/i;
  const HOST_GAP = 10;
  const HOST_MIN_WIDTH = 220;
  const HOST_MAX_WIDTH = 320;
  // Icon, pin, gaps, padding, borders, and a small inner-scrollbar allowance.
  const HOST_CHROME = 130;
  // A host must keep its header and three module rows visible before another
  // horizontal split is allowed.
  const HOST_MIN_HEIGHT = 272;

  const sheet = {
    layout: null,
    inventory: new Map(),
    errors: [],
    cache: { nodes: {} },
    pins: {},
    pinsSaving: false,
    pinsDirty: false,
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
  let measureFrame = 0;
  let globalsInstalled = false;

  function install(ctx) {
    ({ $, esc, api, read, openModuleOnNode, state, selectView, wakeAndSelect, openPermissions } = ctx);
    if (globalsInstalled) return;
    globalsInstalled = true;
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && sheet.overlay && mounted?.root.isConnected) {
        closeOverlay();
      }
    });
    global.addEventListener("resize", () => scheduleMeasure());
    global.addEventListener("orientationchange", () => scheduleMeasure());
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


  const plural = (count, singular, many = `${singular}s`) =>
    count === 1 ? singular : many;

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
      global.OrqellaStore.storage().setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Layout
  // ---------------------------------------------------------------------------

  function mobileLayout(width) {
    if (typeof global.matchMedia === "function") {
      return global.matchMedia("(max-width: 680px)").matches;
    }
    return width <= 680;
  }

  function layoutFor(width, height) {
    return {
      width,
      height,
      compact: width < 300,
      mobile: mobileLayout(width),
    };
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

  function normalizePins(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const entries = [];
    for (const [key, at] of Object.entries(value)) {
      if (typeof key !== "string" || key.length > 240) continue;
      const parts = key.split("\u0000");
      if (parts.length !== 2 || !parts[0] || !parts[1]) continue;
      if (parts.some((part) => /[\u0000-\u001f\u007f]/.test(part))) continue;
      const timestamp = Number(at);
      entries.push([
        key,
        Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now(),
      ]);
    }
    entries.sort((a, b) => b[1] - a[1]);
    const pins = {};
    for (const [key, at] of entries.slice(0, 512)) pins[key] = at;
    return pins;
  }

  function pinKey(nodeId, moduleId) {
    return `${nodeId}\u0000${moduleId}`;
  }

  function isPinned(nodeId, moduleId) {
    return Object.prototype.hasOwnProperty.call(
      sheet.pins,
      pinKey(nodeId, moduleId),
    );
  }

  function usableModules(list, nodeId) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((module) =>
        module
        && typeof module.id === "string"
        && module.has_page === true
        && module.enabled !== false
      )
      .sort((a, b) => {
        const aPin = isPinned(nodeId, a.id);
        const bPin = isPinned(nodeId, b.id);
        if (aPin !== bPin) return aPin ? -1 : 1;
        return byName(a, b);
      });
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
      const modules = usableModules(all, node.id).map((module) => ({
        ...module,
        node: node.id,
      }));
      const errorEntry = errorByNode.get(node.id);
      nodes.push({
        id: node.id,
        name: String(node.name || cached?.name || node.id),
        local: node.local === true || node.id === "local",
        wake: Boolean(node.wake),
        online: node.online !== false,
        live,
        cachedAt: live ? "" : (cached?.saved_at || ""),
        checkedAt: typeof node.checked_at === "string" ? node.checked_at : "",
        error: String(errorEntry?.error || node.error || ""),
        modules,
        hiddenCount: Math.max(0, all.length - modules.length),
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
      const unchanged = previous?.name === node.name
        && JSON.stringify(previous.modules) === JSON.stringify(modules);
      const lastSaved = Date.parse(previous?.saved_at || "") || 0;
      const refreshStamp = Date.now() - lastSaved > 5 * 60 * 1000;
      if (!unchanged || refreshStamp) {
        next[node.id] = { saved_at: savedAt, name: node.name, modules };
        changed = true;
      }
    }
    if (!changed) return;
    sheet.cache = { nodes: next };
    writeJson(CACHE_KEY, sheet.cache);
  }

  function savePinsLocal() {
    if (!writeJson(PINS_KEY, sheet.pins)) {
      setStatus("Could not save pinned modules in this browser", true);
    }
  }

  function pinsMigrationDone() {
    try {
      return global.OrqellaStore.storage().getItem(PINS_SYNCED_KEY) === "1";
    } catch {
      return false;
    }
  }

  function markPinsMigrationDone() {
    try {
      global.OrqellaStore.storage().setItem(PINS_SYNCED_KEY, "1");
    } catch {}
  }

  function pinsPending() {
    try {
      return global.OrqellaStore.storage().getItem(PINS_PENDING_KEY) === "1";
    } catch {
      return false;
    }
  }

  function markPinsPending() {
    try {
      global.OrqellaStore.storage().setItem(PINS_PENDING_KEY, "1");
    } catch {}
  }

  function clearPinsPending() {
    try {
      global.OrqellaStore.storage().removeItem(PINS_PENDING_KEY);
    } catch {}
  }

  /// Load the daemon's shared pin list. The local cache is a fast path and a
  /// fallback; on the first run after this feature, its pins are merged into
  /// the daemon list so pins made with older clients are not lost.
  function loadPins() {
    if (!pinsRequest) pinsRequest = readPins().finally(() => { pinsRequest = null; });
    return pinsRequest;
  }

  async function readPins() {
    const generation = pinGeneration;
    sheet.cache = normalizeCache(readJson(CACHE_KEY, { nodes: {} }));
    const local = normalizePins(readJson(PINS_KEY, {}));
    sheet.pins = local;
    pinChanges = { ...readJson(CHANGES_KEY, {}), ...pinChanges };
    requestRender();
    try {
      const result = await read("/api/v1/ecosystem/pins", { cache: "no-store" });
      const remote = normalizePins(result?.pins || {});
      patchSupported = result?.patch === true;
      if (!pinsMigrationDone() || (pinsPending() && !Object.keys(pinChanges).length)) {
        for (const [key, at] of Object.entries(local)) {
          if (!Object.hasOwn(pinChanges, key) && !remote[key]) pinChanges[key] = at;
        }
      }
      if (!sheet.pinsSaving && generation === pinGeneration) {
        sheet.pins = normalizePins(Object.fromEntries(
          Object.entries({ ...remote, ...pinChanges }).filter(([, value]) => value !== null),
        ));
        if (JSON.stringify(sheet.pins) !== JSON.stringify(local)) {
          savePinsLocal();
          requestRender();
        }
        if (Object.keys(pinChanges).length) await syncPins();
        else clearPinsPending();
      }
      markPinsMigrationDone();
    } catch {
      // The local cache remains usable when the daemon is unreachable.
    }
  }

  /// Serialize pin saves so a rapid toggle cannot let an older request land
  /// after a newer one. The daemon list is the cross-client source of truth.
  async function syncPins() {
    writeJson(CHANGES_KEY, pinChanges);
    markPinsPending();
    if (!patchSupported) {
      setStatus("Pins saved on this device. Reconnect or update the daemon to sync.", true, 5000);
      return;
    }
    if (sheet.pinsSaving) {
      sheet.pinsDirty = true;
      return;
    }
    sheet.pinsSaving = true;
    pinGeneration++;
    try {
      do {
        sheet.pinsDirty = false;
        const changes = { ...pinChanges };
        try {
          const result = await api("/api/v1/ecosystem/pins", {
            method: "PUT",
            body: JSON.stringify({ changes }),
          });
          for (const [key, value] of Object.entries(changes)) {
            if (pinChanges[key] === value) delete pinChanges[key];
          }
          writeJson(CHANGES_KEY, pinChanges);
          if (!Object.keys(pinChanges).length) clearPinsPending();
          if (!sheet.pinsDirty && result?.pins && typeof result.pins === "object") {
            const normalized = normalizePins(result.pins);
            sheet.pins = normalized;
            writeJson(PINS_KEY, normalized);
            render();
          }
        } catch (error) {
          markPinsPending();
          setStatus(`Could not sync pinned modules: ${errorText(error)}`, true, 5000);
        }
      } while (sheet.pinsDirty);
    } finally {
      sheet.pinsSaving = false;
      if (sheet.pinsDirty) void syncPins();
    }
  }

  // ---------------------------------------------------------------------------
  // Icons
  // ---------------------------------------------------------------------------

  function iconPath(value) {
    const icon = String(value || "").trim();
    if (!icon || icon.startsWith("/") || icon.includes("\\")) return "";
    const parts = icon.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) return "";
    if (!/^[A-Za-z0-9._ /-]+$/.test(icon) || !MODULE_ICON_EXTENSIONS.test(icon)) {
      return "";
    }
    return parts.map(encodeURIComponent).join("/");
  }

  function iconUrl(node, module) {
    const path = iconPath(module.icon);
    if (!path) return "";
    const base = node.id === "local"
      ? `/m/${encodeURIComponent(module.id)}`
      : `/n/${encodeURIComponent(node.id)}/m/${encodeURIComponent(module.id)}`;
    return `${global.location.origin}${base}/${path}`;
  }

  function initial(name) {
    return String(name || "?").trim().slice(0, 1).toUpperCase() || "?";
  }

  function renderMark(node, module) {
    const icon = node.online ? iconUrl(node, module) : "";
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

  function renderAppTile(node, module, showMachine = false) {
    const pinned = isPinned(node.id, module.id);
    const machine = showMachine
      ? `<span class="app-machine">${node.online ? "" : "Offline · "}${esc(node.name)}</span>`
      : "";
    const title = [
      module.name,
      node.name,
      module.description,
      node.online ? "" : "Wake machine to open",
    ].filter(Boolean).join(" · ");
    return `<div class="app-tile${pinned ? " is-pinned" : ""}${node.online ? "" : " is-offline"}">
      <button class="app-open" type="button" data-open-module="${esc(module.id)}" data-node="${esc(node.id)}" title="${esc(title)}" aria-label="${esc(node.online ? `Open ${module.name} on ${node.name}` : `Wake ${node.name} to open ${module.name}`)}">
        ${renderMark(node, module)}
        <span class="app-copy">
          <span class="app-name">${esc(module.name)}</span>
          ${machine}
        </span>
      </button>
      ${pinButton(node, module)}
    </div>`;
  }

  function renderApps(node) {
    if (!node.modules.length) {
      const message = node.error
        ? "No cached apps"
        : node.hiddenCount
          ? "No app pages"
          : "No apps";
      return `<span class="app-empty"${node.error ? ` title="${esc(node.error)}"` : ""}>${esc(message)}</span>`;
    }
    return `<div class="apps">${node.modules.map((module) => renderAppTile(node, module)).join("")}</div>`;
  }

  function hostWidthFor(nodes, availableWidth) {
    const measure = mounted?.els.measure;
    // A preformatted block sizes to its longest line. Force layout once,
    // rather than alternating DOM writes and reads for every installed app.
    const names = nodes.flatMap(node => node.modules.map(module => module.name)).join("\n");
    if (measure.textContent !== names) measure.textContent = names;
    const longest = measure.getBoundingClientRect().width;
    const minWidth = Math.min(HOST_MIN_WIDTH, availableWidth);
    const desired = Math.ceil(longest + HOST_CHROME);
    return Math.floor(
      Math.max(
        minWidth,
        Math.min(HOST_MAX_WIDTH, desired, availableWidth),
      ),
    );
  }

  function balancedRowSizes(total, rows) {
    const base = Math.floor(total / rows);
    const extra = total % rows;
    return Array.from({ length: rows }, (_, index) =>
      base + (index < extra ? 1 : 0)
    );
  }

  function renderHostBoard(online, els) {
    els.machines.className = "machines host-board";
    const availableWidth = Math.max(1, els.machines.clientWidth - 2);
    const availableHeight = Math.max(HOST_MIN_HEIGHT, sheet.layout.height - 260);
    const hostWidth = hostWidthFor(online, availableWidth);
    const columns = Math.max(
      1,
      Math.floor((availableWidth + HOST_GAP) / (hostWidth + HOST_GAP)),
    );
    const totalRows = Math.max(1, Math.ceil(online.length / columns));
    const maxRows = Math.max(
      1,
      Math.floor((availableHeight + HOST_GAP) / (HOST_MIN_HEIGHT + HOST_GAP)),
    );
    const visibleRows = Math.min(totalRows, maxRows);
    const rowHeight = Math.max(
      HOST_MIN_HEIGHT,
      (availableHeight - HOST_GAP * (visibleRows - 1)) / visibleRows,
    );
    const sizes = balancedRowSizes(online.length, totalRows);
    let offset = 0;
    const rows = sizes.map((size, index) => {
      const group = online.slice(offset, offset + size);
      offset += size;
      const height = index < visibleRows ? rowHeight : HOST_MIN_HEIGHT;
      return `<div class="host-row" style="--row-max-height:${Math.floor(height)}px">${group.map(renderMachine).join("")}</div>`;
    }).join("");
    const width = Math.floor((availableWidth + HOST_GAP) / sizes[0]) - HOST_GAP;
    els.machines.style.setProperty("--host-width", `${Math.min(width, 420)}px`);
    els.machines.innerHTML = rows;
    bindAppIcons(els.machines);
  }

  function machineState(node) {
    return !node.online ? "offline" : node.error ? "warn" : "online";
  }

  function renderMachine(node) {
    const stateName = machineState(node);
    const count = node.modules.length;
    const title = [
      node.name,
      node.local ? "this machine" : "",
      `${count} ${plural(count, "app")}`,
      node.error || "",
      node.cachedAt && !node.online ? `cached ${formatAgo(node.cachedAt)}` : "",
    ].filter(Boolean).join(" · ");
    return `<article class="machine" data-state="${stateName}" title="${esc(title)}">
      <header class="machine-head">
        <span class="status-dot ${stateName}"></span>
        <span class="machine-name">${esc(node.name)}</span>
        <span class="machine-spacer"></span>
        <span class="machine-count">${count} ${plural(count, "app")}</span>
      </header>
      ${node.error && !node.modules.length
        ? `<span class="app-empty" title="${esc(node.error)}">modules unavailable</span>`
        : renderApps(node)}
    </article>`;
  }

  function renderMachineRow(node) {
    const count = node.modules.length;
    return `<button class="machine-row" type="button" data-machine-overlay="${esc(node.id)}" title="${esc(`Open all ${count} apps on ${node.name}`)}">
      <span class="status-dot ${machineState(node)}"></span>
      <span class="machine-name">${esc(node.name)}</span>
      ${node.local ? '<span class="machine-tag">this machine</span>' : ""}
      <span class="machine-spacer"></span>
      <span class="machine-count">${count}</span>
      <span class="machine-chevron" aria-hidden="true">›</span>
    </button>`;
  }

  // Recents are optional, shared by the hub, and never written to local storage.
  // Resolve labels from the current inventory, not saved URLs or prompt text.
  function clearRecent() {
    if (!mounted) return;
    mounted.recentRequest?.abort();
    mounted.recent = [];
    mounted.builds.clear();
    requestRender();
  }

  async function loadRecent() {
    if (!mounted || document.hidden) return;
    mounted.recentRequest?.abort();
    const controller = new AbortController();
    mounted.recentRequest = controller;
    const { signal } = controller;
    try {
      const recent = await global.OrqellaSearch.readRecent(signal);
      if (signal.aborted) return;
      mounted.recent = recent;
      requestRender();
      // Only look up jobs on machines represented in the visible row, and
      // only when their recent build changes. Never hold up the launcher.
      const visible = destinations(buildNodes());
      const requested = new Set();
      for (const item of visible) {
        if (item.kind !== "build" || !item.online) continue;
        const { node, at } = item;
        if (requested.has(node) || mounted.builds.get(node)?.at >= at) continue;
        requested.add(node);
        void read(global.OrqellaSettings.buildApi(node), { signal }).then(jobs => {
          if (signal.aborted) return;
          const names = new Map(jobs.map(job => [job.id, job.module_id]));
          mounted.builds.set(node, { at, names });
          requestRender();
        }).catch(() => {
          if (!signal.aborted) mounted.builds.delete(node);
        });
      }
    } catch {
      if (!signal.aborted) clearRecent();
    }
  }

  function destinations(nodes) {
    const items = [];
    for (const entry of mounted.recent) {
      const node = nodes.find(n => n.id === entry.node);
      if (!node) continue;
      const { kind, id } = entry;
      let name, mark, tone;
      if (kind === "module") {
        const module = moduleFor(node, id);
        if (!module && node.online) continue;
        name = module?.name || id;
        mark = renderMark(node, module || { id, name });
        tone = Home.tone(id);
      } else if (kind === "dashboard") {
        name = state.dashboards.find(d => d.id === id)?.name;
        if (!name) continue;
        mark = Home.icon("dashboard");
        tone = "blue";
      } else {
        const jobs = mounted.builds.get(node.id);
        if (jobs && jobs.at >= entry.at && !jobs.names.has(id)) continue;
        const moduleId = jobs?.names.get(id);
        name = moduleFor(node, moduleId)?.name || (moduleId
          ? String(moduleId).replace(/[-_]+/g, " ").replace(/^./, c => c.toUpperCase())
          : `Build ${id.slice(0, 8)}`);
        mark = Home.icon("build");
        tone = "violet";
      }
      items.push({ ...entry, name, mark, tone, machine: node.name, online: node.online });
      if (items.length === 3) break;
    }
    return items;
  }

  function renderRecent(nodes) {
    const { recent, cards } = mounted.els;
    const items = destinations(nodes);
    mounted.destinations = items;
    recent.hidden = !items.length;
    const html = items.map((item, i) => {
      const type = { module: "", dashboard: "Dashboard", build: "Build" }[item.kind];
      const detail = [type, item.machine, !item.online && "Offline · Wake to open"].filter(Boolean).join(" · ");
      return `<button class="eco-feature tone-${item.tone}" type="button" data-recent="${i}">
        ${Home.art(i)}${item.mark}<strong>${esc(item.name)}</strong>
        <span>${esc(detail)} · <time></time></span>
      </button>`;
    }).join("");
    if (mounted.recentHtml !== html) {
      mounted.recentHtml = html;
      cards.innerHTML = html;
      bindAppIcons(cards);
    }
    cards.querySelectorAll("time").forEach((el, i) => {
      el.textContent = global.OrqellaSearch.ago(items[i].at);
    });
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
        <b>Open ${esc(module.name)} →</b>
      </button>
      ${pinButton(node, module)}
      ${pending ? `<button class="button ghost" type="button" data-review-first="${esc(module.id)}">Review permissions</button>` : ""}
      ${startChoices(suggestion, module.has_overview)}
    </div>`;
  }

  function renderMachines(nodes, online) {
    const { els, filter } = mounted;
    const ready = online.length && online.every(n => n.live && !n.error);
    const empty = ready && nodes.every(n => !n.modules.length);
    const first = ready && nodes.length === 1 && online[0].id === "local" && online[0].modules.length === 1
      && !mounted.destinations.length && !isPinned(online[0].id, online[0].modules[0].id);
    const grouped = mounted.grouped && nodes.length > 1;
    els.search.hidden = empty && !mounted.destinations.length;
    els.library.hidden = empty || first || !online.length;
    els.layout.hidden = nodes.length < 2;
    els.layout.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(grouped === (b.dataset.layout === "machines"))));
    els.filters.hidden = grouped;
    els.machines.className = "machines";
    if (!online.length) {
      els.machines.innerHTML = `<div class="empty eco-empty">${esc(emptyMessage())}</div>`;
    } else if (empty) {
      els.machines.innerHTML = renderStart(online);
    } else if (first) {
      els.machines.innerHTML = renderFirst(online[0], online[0].modules[0]);
    } else if (grouped) {
      if (sheet.layout.compact) {
        els.machines.classList.add("is-list");
        els.machines.innerHTML = online.map(renderMachineRow).join("");
      } else if (sheet.layout.mobile) {
        els.machines.innerHTML = online.map(renderMachine).join("");
      } else {
        renderHostBoard(online, els);
        return;
      }
    } else {
      const filters = [["all", "All"], ["pinned", "Pinned"]];
      if (nodes.length > 1) for (const n of online) filters.push([`node:${n.id}`, n.name, machineState(n)]);
      els.filters.innerHTML = filters.map(([id, label, status]) =>
        `<button type="button" data-filter="${esc(id)}" aria-pressed="${id === filter}">${status ? `<span class="status-dot ${status}"></span>` : ""}${esc(label)}</button>`
      ).join("");
      const items = nodes.flatMap(node => node.modules.map(module => ({
        node, module, pinned: isPinned(node.id, module.id),
      }))).filter(item => {
        if (filter === "pinned") return item.pinned;
        if (filter === "all") return item.node.online || item.pinned;
        return `node:${item.node.id}` === filter;
      });
      items.sort((a, b) => b.pinned - a.pinned || byName(a.module, b.module) || byName(a.node, b.node));
      const message = filter === "pinned" ? "Use the star on an app to pin it here."
        : sheet.loading ? "Reading apps…" : "No app pages available. Browse apps to add one.";
      els.machines.innerHTML = items.length
        ? `<div class="apps eco-grid">${items.map(({ node, module }) => renderAppTile(node, module, nodes.length > 1)).join("")}</div>`
        : `<p class="eco-note">${message}</p>`;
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
        ${node.modules.length
          ? renderApps(node)
          : `<span class="app-empty" title="${esc(node.error || "")}">${node.cachedAt ? "No cached app pages" : "No cached apps yet"}</span>`}
        ${node.modules.length ? '<span class="offline-hint">Opening starts the standard wake-up flow.</span>' : ""}
      </article>`;
    }).join("");
    bindAppIcons(els.offlineBody);
  }

  function renderStatus() {
    const els = mounted.els;
    const problems = sheet.errors.map(entry => `${entry.name || entry.node}: ${entry.error || "unavailable"}`);
    const text = sheet.status?.text || problems.join(" · ");
    els.status.hidden = !text;
    els.status.textContent = text;
    els.status.classList.toggle("bad", sheet.status?.bad || problems.length > 0);
  }

  function renderOverlay(nodes) {
    const els = mounted.els;
    if (!sheet.overlay) {
      els.overlay.hidden = true;
      els.overlayBody.innerHTML = "";
      return;
    }
    const node = nodes.find((entry) => entry.id === sheet.overlay.nodeId);
    if (!node) {
      sheet.overlay = null;
      els.overlay.hidden = true;
      return;
    }
    els.overlayTitle.textContent = node.name;
    els.overlayBody.innerHTML = node.modules.length
      ? renderApps(node)
      : '<div class="empty eco-empty">No app pages available on this machine.</div>';
    els.overlay.hidden = false;
    bindAppIcons(els.overlayBody);
  }

  function emptyMessage() {
    if (sheet.loading || !sheet.loadedAt) return "Reading machines…";
    return "No machines reported.";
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
    if (!mounted?.root.isConnected || !sheet.layout) return;
    if (sheet.status?.until && Date.now() > sheet.status.until) {
      sheet.status = null;
    }
    const nodes = buildNodes();
    const online = nodes.filter(n => n.online);
    renderSummary(nodes, online);
    renderStatus();
    renderRecent(nodes);
    if (mounted.filter.startsWith("node:") && (nodes.length < 2 || !online.some(n => `node:${n.id}` === mounted.filter))) {
      mounted.filter = "all";
    }
    // Status updates and unchanged polls must not recreate buttons (losing
    // keyboard focus and restarting icon loads) or force a board measurement.
    const signature = JSON.stringify([nodes, sheet.pins, sheet.layout, sheet.overlay, state.node,
      mounted.filter, mounted.grouped, mounted.destinations.length > 0, sheet.offlineExpanded,
      state.dashboards.length, state.tailnetStatus?.enabled,
      nodes.length === 1 && state.localModules.filter(m => m.has_page && m.enabled).map(m => m.pending_permissions?.length),
      !online.some(n => n.modules.length) && online.some(n => !n.live) && sheet.loading]);
    if (signature !== mounted.signature) {
      mounted.signature = signature;
      const active = document.activeElement;
      const focus = active?.closest("#ecosystem") && active.dataset;
      renderMachines(nodes, online);
      renderOffline(nodes);
      renderOverlay(nodes);
      if (focus && !active.isConnected && !sheet.overlay) {
        const key = ["filter", "openModule", "pinModule", "reviewFirst", "browseApps", "wake"].find(k => k in focus);
        if (key) {
          const next = [...mounted.root.querySelectorAll("button")].find(b =>
            !b.closest("[hidden]") && b.dataset[key] === focus[key] && b.dataset.node === focus.node);
          (next || mounted.root.querySelector('[data-filter][aria-pressed="true"]'))?.focus({ preventScroll: true });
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
      const modules = await read(`/api/v1/nodes/${encodeURIComponent(node.id)}/modules`, { signal });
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
      void loadRecent();
      load();
    }, delay);
  }

  function resume() {
    void loadPins();
    void loadRecent();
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
        || Boolean(old.wake) !== Boolean(n.wake);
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
    mounted.observer?.disconnect();
    mounted.recentRequest?.abort();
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
      await openModuleOnNode({
        module: module.id,
        node: node.id,
        node_name: node.name,
        path: "/",
        wake,
      });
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
    const next = { ...sheet.pins };
    if (Object.prototype.hasOwnProperty.call(next, key)) delete next[key];
    else next[key] = Date.now();
    sheet.pins = next;
    pinChanges[key] = next[key] ?? null;
    render();
    savePinsLocal();
    void syncPins();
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
    if (data.layout) {
      mounted.grouped = data.layout === "machines";
      writeJson(GROUPED_KEY, mounted.grouped);
      mounted.filter = "all";
      render();
      return;
    }
    if (data.filter) {
      mounted.filter = data.filter;
      render();
      return;
    }
    if (data.recent) {
      const item = mounted.destinations[Number(data.recent)];
      if (item) void global.OrqellaSearch.open(item);
      return;
    }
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
      if (node && module) void openModule(node, module);
      return;
    }
    if (data.machineOverlay) {
      sheet.overlay = { nodeId: data.machineOverlay };
      render();
    }
  }

  function measure() {
    if (!mounted || !mounted.root.isConnected) return;
    const next = layoutFor(mounted.root.clientWidth, mounted.root.parentElement.clientHeight);
    const previous = sheet.layout;
    const sizeChanged = Boolean(previous)
      && (Math.abs(next.width - previous.width) >= 8
        || Math.abs(next.height - previous.height) >= 8);
    const changed = !previous
      || next.compact !== previous.compact
      || next.mobile !== previous.mobile
      || sizeChanged;
    sheet.layout = next;
    if (changed) render();
  }

  function scheduleMeasure() {
    if (!mounted || measureFrame) return;
    measureFrame = global.requestAnimationFrame(() => {
      measureFrame = 0;
      measure();
    });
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
      <button class="eco-search" type="button" id="ecoSearch" data-home-action="search" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k">
        ${Home.icon("search")}Search apps, dashboards and builds<kbd>Ctrl / ⌘ K</kbd>
      </button>
      <section id="ecoRecent" hidden>
        <div class="eco-row"><h2>Pick up where you left off</h2>
          <button class="eco-link" type="button" data-home-action="history" aria-haspopup="dialog">History →</button>
        </div>
        <div class="eco-cards" id="ecoCards"></div>
      </section>
      <div id="ecoLibrary" hidden>
        <div class="eco-row"><h2>Your apps</h2>
          <div class="eco-layout" id="ecoLayout" role="group" aria-label="App layout">
            <button type="button" data-layout="apps">Apps</button>
            <button type="button" data-layout="machines">By machine</button>
          </div>
        </div>
        <div class="eco-filters" id="ecoFilters" role="group" aria-label="Filter apps"></div>
      </div>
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
        <div class="eco-sheet" role="dialog" aria-modal="true" aria-labelledby="ecoOverlayTitle">
          <header class="eco-sheet-head">
            <div>
              <p class="eyebrow">Modules</p>
              <h2 id="ecoOverlayTitle">All modules</h2>
            </div>
            <button class="icon-button" id="ecoOverlayClose" type="button" aria-label="Close">×</button>
          </header>
          <div class="eco-sheet-body" id="ecoOverlayBody"></div>
        </div>
      </div>
    </section>`;

  function mount() {
    if (mounted?.observer) mounted.observer.disconnect();
    const core = $("coreView");
    core.classList.add("is-ecosystem");
    core.innerHTML = markup;
    core.scrollTop = 0;
    const els = {
      root: document.getElementById("ecosystem"),
      summary: document.getElementById("ecoSummary"),
      dot: $("ecoDot"),
      add: $("ecoAdd"),
      refresh: document.getElementById("ecoRefresh"),
      search: $("ecoSearch"),
      recent: $("ecoRecent"),
      cards: $("ecoCards"),
      library: $("ecoLibrary"),
      layout: $("ecoLayout"),
      filters: $("ecoFilters"),
      machines: document.getElementById("ecoMachines"),
      offline: document.getElementById("ecoOffline"),
      offlineToggle: document.getElementById("ecoOfflineToggle"),
      offlineCount: document.getElementById("ecoOfflineCount"),
      offlineBody: document.getElementById("ecoOfflineBody"),
      status: document.getElementById("ecoStatus"),
      overlay: document.getElementById("ecoOverlay"),
      overlayTitle: document.getElementById("ecoOverlayTitle"),
      overlayBody: document.getElementById("ecoOverlayBody"),
      overlayClose: document.getElementById("ecoOverlayClose"),
    };
    const measure = document.createElement("span");
    measure.className = "app-name host-measure";
    measure.setAttribute("aria-hidden", "true");
    els.root.appendChild(measure);
    els.measure = measure;
    mounted = {
      root: els.root, els, observer: null, filter: "all", grouped: readJson(GROUPED_KEY, false) === true,
      recent: [], destinations: [], builds: new Map(), recentRequest: null,
    };

    els.refresh.addEventListener("click", () => {
      if (!sheet.loading) {
        void loadPins();
        void loadRecent();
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

    if (typeof ResizeObserver === "function") {
      mounted.observer = new ResizeObserver(() => scheduleMeasure());
      mounted.observer.observe(core);
    }

    sheet.layout = layoutFor(els.root.clientWidth, core.clientHeight);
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

  global.OrqellaEcosystem = { install, seed, nodesChanged, unmount, render: renderView, inventory: buildNodes, loadPins, isPinned, togglePin, clearRecent };
})(typeof window !== "undefined" ? window : globalThis);
