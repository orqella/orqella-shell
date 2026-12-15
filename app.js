(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
  // The browser transport assigns one id per top-level tab. Nested frames
  // carry it so the service worker routes their requests to the right tab.
  const transportParam = () => {
    const value = new URLSearchParams(location.search).get("__orqella_transport");
    return value ? `__orqella_transport=${encodeURIComponent(value)}` : "";
  };
  // Must match package.json. The daemon refuses bundles outside its API range;
  // this is the shell's own half of the same contract.
  const SHELL_VERSION = "0.5.0";
  const SHELL_API_MIN = "1.1";
  const SHELL_API_MAX = "1.1";

  // Fixed shell chrome is positioned from the visual viewport rather than the
  // layout viewport. iOS keeps the layout viewport at the old orientation's
  // width for a moment after rotation, which leaves right-aligned controls
  // (machine picker and menu button) stranded away from the screen edge.
  function applyViewportMetrics() {
    const viewport = window.visualViewport;
    const width = Math.round(viewport?.width || window.innerWidth || 0);
    const height = Math.round(viewport?.height || window.innerHeight || 0);
    const offsetTop = Math.max(0, Math.round(viewport?.offsetTop || 0));
    const offsetLeft = Math.max(0, Math.round(viewport?.offsetLeft || 0));
    const root = document.documentElement.style;
    if (width > 0) root.setProperty("--app-width", `${width}px`);
    if (height > 0) root.setProperty("--app-height", `${height}px`);
    root.setProperty("--app-offset", `${offsetTop}px`);
    root.setProperty("--app-offset-x", `${offsetLeft}px`);
  }
  applyViewportMetrics();
  // Rotation reports stale values in the resize/orientationchange handlers.
  // Read them again once WebKit has finished the layout pass.
  function resyncViewportMetrics() {
    applyViewportMetrics();
    requestAnimationFrame(applyViewportMetrics);
    setTimeout(applyViewportMetrics, 120);
    setTimeout(applyViewportMetrics, 600);
  }
  window.addEventListener("resize", applyViewportMetrics);
  window.addEventListener("orientationchange", resyncViewportMetrics);
  window.addEventListener("pageshow", resyncViewportMetrics);
  window.screen?.orientation?.addEventListener?.("change", resyncViewportMetrics);
  window.visualViewport?.addEventListener("resize", applyViewportMetrics);
  window.visualViewport?.addEventListener("scroll", applyViewportMetrics);

  const Store = window.OrqellaStore;
  const {
    OVERVIEW_DEFAULT_COLUMNS,
    OVERVIEW_MAX_COLUMNS,
    OVERVIEW_MAX_ROWS,
    OVERVIEW_ROW_UNIT,
    OVERVIEW_MOBILE_QUERY,
    clampInt,
    defaultDesktopLayout,
    defaultMobileLayout,
    defaultDashboardLayout,
    overviewProfile,
    resolveOverviewColumns,
    projectOverviewSpan,
    dashboardPageKey,
    dashboardView,
    dashboardIdFromView,
    newDashboardId,
  } = Store;

  const state = {
    info: null,
    modules: [],
    localModules: [],
    modulesError: null,
    nodes: [],
    node: "local",
    view: "home",
    module: null,
    modulePath: "",
    // Reported by the active module frame (see the daemon's src/assets/sdk.js);
    // true until it says otherwise so a freshly loaded page is refreshable at the top.
    moduleAtTop: true,
    jobs: [],
    buildPollTimer: null,
    app: null,
    dashboards: [],
    dashboardId: null,
    overviewPrefs: {},
    pagePrefs: {},
    pageOrder: [],
    overviewLayout: defaultDashboardLayout(),
    overviewEditing: false,
    overviewFrames: new Map(),
    settingsFrames: new Map(),
    readyFrames: new Set(),
    framePorts: new Map(),
    frameMessage: null,
    recordings: new Map(),
    settingsTab: "general",
    settingsModule: null,
    agentRegistry: null,
    agentRegistryHandler: null,
    agentRegistryTimer: null,
    wake: null,
    railCollapsed: localStorage.getItem("orqella.rail.collapsed") === "1",
  };

  function saveViewState() {
    Store.saveViewState(state);
  }

  function saveDashboards() {
    Store.saveDashboards(state);
  }

  function savePageOrder() {
    Store.savePageOrder(state);
  }

  function savePagePrefs() {
    Store.savePagePrefs(state);
  }

  function activeDashboard() {
    return state.dashboards.find((dashboard) => dashboard.id === state.dashboardId)
      || state.dashboards[0]
      || null;
  }

  function validateViewState() {
    const dashboardId = dashboardIdFromView(state.view);
    if (dashboardId && !state.dashboards.some((dashboard) => dashboard.id === dashboardId)) {
      state.view = "home";
      state.module = null;
      state.modulePath = "";
      return;
    }
    if (state.view.startsWith("module:")) {
      const id = state.view.slice("module:".length);
      const module = state.modules.find((entry) => entry.id === id && entry.has_page && entry.enabled);
      if (!module) {
        state.view = "home";
        state.module = null;
        state.modulePath = "";
        return;
      }
      state.module = id;
    }
  }

  function ensureDashboardPageOrder() {
    const missing = state.dashboards
      .map((dashboard) => dashboardPageKey(dashboard.id))
      .filter((key) => !state.pageOrder.includes(key));
    if (!missing.length) return;
    state.pageOrder = [...missing, ...state.pageOrder];
    savePageOrder();
  }

  function activateDashboard(id) {
    const dashboard = state.dashboards.find((entry) => entry.id === id) || state.dashboards[0];
    if (!dashboard) return null;
    state.dashboardId = dashboard.id;
    state.overviewPrefs = dashboard.visible;
    state.overviewLayout = dashboard.layout;
    return dashboard;
  }

  function nativeShell() {
    return typeof window.OrqellaNative?.disconnect === "function"
      || Boolean(window.webkit?.messageHandlers?.orqellaNative);
  }

  function nativeDisconnect() {
    if (typeof window.OrqellaNative?.disconnect === "function") {
      return () => window.OrqellaNative.disconnect();
    }
    const handler = window.webkit?.messageHandlers?.orqellaNative;
    if (handler && typeof handler.postMessage === "function") {
      return () => handler.postMessage("disconnect");
    }
    return null;
  }

  // Native shells that opt in expose a `keepScreenOn` getter and a
  // `setKeepScreenOn(enabled)` command on the same bridge. Older shells do
  // not, so the dashboard hides the control instead of guessing.
  function nativeKeepScreenOn() {
    const native = window.OrqellaNative;
    if (!native
      || typeof native.setKeepScreenOn !== "function"
      || typeof native.keepScreenOn !== "boolean") {
      return null;
    }
    return {
      get: () => native.keepScreenOn === true,
      set: (enabled) => native.setKeepScreenOn(enabled === true),
    };
  }

  // Optional background tunnel keep-alive. Android uses a foreground service;
  // iOS uses background location. Older shells do not expose it.
  function nativeBackgroundKeepAlive() {
    const native = window.OrqellaNative;
    if (!native
      || typeof native.setBackgroundKeepAlive !== "function"
      || typeof native.backgroundKeepAlive !== "boolean") {
      return null;
    }
    return {
      get: () => native.backgroundKeepAlive === true,
      set: (enabled) => native.setBackgroundKeepAlive(enabled === true),
    };
  }

  function nativeDownload(result) {
    const native = window.OrqellaNative;
    if (typeof native?.download !== "function") return false;
    try {
      native.download(result.url, result.filename || "");
      return true;
    } catch (error) {
      console.warn("native download failed", error);
      return false;
    }
  }

  async function setShellFullscreen(enabled) {
    let ok = false;
    if (typeof window.__ORQELLA_NATIVE_FULLSCREEN === "function") {
      try {
        ok = (await window.__ORQELLA_NATIVE_FULLSCREEN(enabled)) !== false;
      } catch (error) {
        console.warn("native fullscreen failed", error);
      }
    }
    if (!ok) {
      try {
        if (enabled) {
          if (document.fullscreenElement) {
            ok = true;
          } else {
            const target = document.documentElement;
            const request = target.requestFullscreen || target.webkitRequestFullscreen;
            if (request) {
              await request.call(target);
              ok = true;
            }
          }
        } else {
          if (document.fullscreenElement) {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) await exit.call(document);
          }
          ok = true;
        }
      } catch (error) {
        console.warn("document fullscreen failed", error);
      }
    }
    if (ok) {
      document.documentElement.classList.toggle("shell-fullscreen", enabled);
    }
    return ok;
  }

  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) {
      document.documentElement.classList.remove("shell-fullscreen");
    }
  });

  function nativeDownloadsUnsupported() {
    if (typeof window.OrqellaNative?.download === "function") return false;
    return Boolean(window.OrqellaNative)
      || Boolean(window.webkit?.messageHandlers?.orqellaNative);
  }

  document.documentElement.classList.toggle("native-shell", nativeShell());

  const { api, read } = window.OrqellaApi;
  const { bootstrapSession, showLockedShell, checkSessionExpiry } = window.OrqellaSession({
    $, nativeShell, nativeDisconnect, transportParam,
  });
  const { restoreHubState, saveSharedDashboards, saveDashboardLayout, loadSharedDashboards,
    saveSharedDashboardOrder } = window.OrqellaPersistence({
    state, $, api, toast, activateDashboard, ensureDashboardPageOrder,
    saveDashboards, savePageOrder, saveViewState,
    onChange() {
      if (!state.app && state.view === "home" && !$("ecosystem")) return render();
      renderNav();
      if (state.app) return;
      if (state.view === "home") Ecosystem.render();
      else if (dashboardIdFromView(state.view)) renderDashboard();
      else if (state.view === "settings" && state.settingsTab === "dashboards") renderSettingsDashboards();
    },
  });

  const currentModule = () => state.modules.find((module) => module.id === state.module);
  const currentNode = () => state.nodes.find((node) => node.id === state.node) || state.nodes[0] || { id: "local", name: "local" };
  const moduleKey = (module) => module?.remote_node ? `${module.remote_node}:${module.id}` : module?.id;
  const pageDragHandle = (key) => state.overviewEditing
    ? `<span class="page-drag-handle" data-page-drag="${esc(key)}" aria-hidden="true" title="Drag to reorder">⠿</span>`
    : "";
  const moduleNameKey = (module) => String(module?.name ?? "").trim().toLocaleLowerCase();

  const Frames = window.OrqellaFrames;
  Frames.install({ state, $, api, currentNode, releaseInactiveViews });
  const {
    frameKey,
    frameHash,
    setFrameNonce,
    frameNonceMatches,
    moduleOriginFor,
    moduleFrameSrc,
    moduleFrameSandbox,
    moduleUsable,
    cleanModuleInnerPath,
    moduleMessageAllowed,
    configureModuleFrame,
    handleModuleBootstrap,
    handleModuleBroker,
    sendContext,
    sendOverviewContext,
    sendSettingsContext,
    sendThemeContext,
    rpc,
    appPayloadForSelectedNode,
    openApp,
    triggerDownload,
    unloadAppFrame,
    unloadModuleFrame,
    startModuleRecording,
    stopAllRecordings,
    stopModuleRecording,
    frameTarget,
  } = Frames;

  const Dashboard = window.OrqellaDashboard;
  Dashboard.install({
    state, $, esc, selectModule, saveDashboards, saveSharedDashboards,
    saveSharedDashboardOrder, savePageOrder, savePagePrefs, toast,
    activeDashboard, moduleKey, clampInt, frameHash, renderNav, dashboardIdFromView, dashboardPageKey, api, refresh,
    moduleFrameSrc, moduleFrameSandbox, moduleUsable, moduleOriginFor,
    defaultDesktopLayout, defaultMobileLayout, overviewProfile,
    resolveOverviewColumns, projectOverviewSpan, saveDashboardLayout,
    loadSharedDashboards,
    OVERVIEW_DEFAULT_COLUMNS, OVERVIEW_MOBILE_QUERY,
    OVERVIEW_MAX_COLUMNS, OVERVIEW_MAX_ROWS, OVERVIEW_ROW_UNIT,
  });
  const {
    renderDashboard,
    bindPageReorder,
    toggleModule,
    ensureSelectedSettingsModule,
    setOverviewEditing,
    pageVisible,
    setPageVisible,
    orderedPageEntries,
    moduleIconUrl,
  } = Dashboard;

  const Ecosystem = window.OrqellaEcosystem;
  Ecosystem.install({ $, esc, api, read, openModuleOnNode, state, selectView, wakeAndSelect, openPermissions });

  const Settings = window.OrqellaSettings;
  Settings.install({
    state, $, esc, api, toast, render, renderNav, refresh, selectModule,
    saveViewState, renderDashboard, saveSharedDashboards, saveDashboardLayout,
    savePageOrder, dashboardIdFromView, selectDashboard,
    selectView, setPageVisible, dashboardPageKey, newDashboardId,
    defaultDashboardLayout, sendContext, sendSettingsContext, sendThemeContext,
    toggleModule, ensureSelectedSettingsModule,
    nativeDisconnect, nativeKeepScreenOn, nativeBackgroundKeepAlive,
    frameHash,
    moduleKey, pageVisible, openPermissions,
    moduleFrameSrc, moduleFrameSandbox, moduleUsable, moduleOriginFor,
  });
  const {
    renderSettings,
    renderSettingsDashboards,
    buildApi,
  } = Settings;

  const Build = window.OrqellaBuild;
  Build.install({ state, $, esc, api, read, toast, currentNode, buildApi, moduleIconUrl, openConversationPayload,
    moduleKey, selectView, selectModule, selectDashboard, dashboardLabel, saveSharedDashboards,
    openPermissions, reloadModules: reloadBuildModules });
  const { renderBuild } = Build;

  function toast(title, message, kind = "") {
    const node = document.createElement("div");
    node.className = `toast ${kind}`;
    node.innerHTML = `<b>${esc(title)}</b><span>${esc(message)}</span>`;
    $("toasts").append(node);
    setTimeout(() => node.remove(), 4200);
  }

  const apiParts = (value) => String(value || "0").split(".").map((part) => Number.parseInt(part, 10) || 0);
  function compareApi(left, right) {
    const a = apiParts(left);
    const b = apiParts(right);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const delta = (a[index] || 0) - (b[index] || 0);
      if (delta !== 0) return delta;
    }
    return 0;
  }
  function incompatibleApi(info) {
    const current = info?.api?.current || info?.api_version;
    if (!current) return null;
    if (compareApi(current, SHELL_API_MIN) < 0 || compareApi(current, SHELL_API_MAX) > 0) return current;
    return null;
  }

  async function boot() {
    try {
      // All four reads are independent once the session is verified. Only
      // apply the document after checking compatibility and restoring hub scope.
      const documents = Promise.all([
        readInventory(),
        read("/api/v1/dashboards", { cache: "no-store" }).catch(() => null),
      ]).then(([inventory, initial]) => ({ inventory, initial }), error => ({ error }));
      state.info = await read("/api/v1/info");
      const incompatible = incompatibleApi(state.info);
      if (incompatible) {
        $("coreView").innerHTML = `<div class="stack"><div class="empty"><h2>This shell does not support the daemon API</h2><p>The hub serves API <b class="mono">${esc(incompatible)}</b>; this shell (v${esc(SHELL_VERSION)}) requires API ${esc(SHELL_API_MIN)}.</p><p>On the serving hub, run <code>orqella update apply</code> and <code>orqella shell update</code>, then reload.</p></div></div>`;
        $("coreView").hidden = false;
        return;
      }
      const { inventory, initial, error } = await documents;
      if (error) throw error;
      restoreHubState();
      const url = new URL(location.href);
      const requestedModule = url.searchParams.get("module");
      if (requestedModule) {
        url.searchParams.delete("module");
        history.replaceState(null, "", url);
        Object.assign(state, { node: "local", view: "home", module: null, modulePath: "" });
      }
      await Promise.all([
        loadSharedDashboards({ rerender: false, initial }),
        applyInventory(inventory),
      ]);
      window.OrqellaSearch.init({ state, api, read, toast, openModule: openModuleOnNode, selectView,
        selectNode: id => {
          const target = state.nodes.find(node => node.id === id);
          return target?.online === false ? wakeAndSelect(target) : switchNode(id);
        } });
      validateViewState();
      if (!requestedModule || !selectModule(requestedModule)) {
        render();
        saveViewState();
      }
      if (state.info?.onboarding?.completed === false) {
        window.OrqellaOnboarding({ $, state, api, read, Settings, selectModule, selectView, switchNode, moduleUsable, browseApps });
      }
      setInterval(refreshNodes, 8000);
      setInterval(() => { if (!document.hidden) void loadSharedDashboards(); }, 15000);
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) void loadSharedDashboards();
      });
    } catch (error) {
      $("coreView").innerHTML = `<div class="stack"><div class="empty"><h2>Orqella is not answering</h2><p>${esc(error.message)}</p><button class="button" id="retryBoot">Retry</button></div></div>`;
      $("retryBoot").onclick = () => location.reload();
      $("coreView").hidden = false;
    }
  }

  function readInventory() {
    return Promise.all([read("/api/v1/modules"), read("/api/v1/nodes")]);
  }

  async function fetchModules(node, signal) {
    const modules = await read(node === "local" ? "/api/v1/modules"
      : `/api/v1/nodes/${encodeURIComponent(node)}/modules`, { signal });
    if (!Array.isArray(modules)) throw new Error("Invalid module inventory.");
    return node === "local" ? modules : modules.map(module => ({ ...module, remote_node: node }));
  }

  let inventoryGeneration = 0;
  async function applyInventory([local, nodes], generation = inventoryGeneration) {
    if (generation !== inventoryGeneration) return false;
    const node = nodes.some(n => n.id === state.node && n.online) ? state.node : "local";
    let modules = local;
    let modulesError = null;
    try {
      if (node !== "local") modules = await fetchModules(node);
    } catch (error) {
      modules = [];
      modulesError = error.message;
    }
    if (generation !== inventoryGeneration) return false;
    // Never replay a saved peer URL (including its private path) on the hub.
    if (state.node !== node) {
      if (state.view.startsWith("module:") || state.app) state.view = "home";
      Object.assign(state, { app: null, module: null, modulePath: "", jobs: [], jobsUpdatedAt: null });
    }
    Object.assign(state, { nodes, node, localModules: local, modules, modulesError });
    Store.storage().setItem("orqella.node", node);
    Ecosystem.seed("local", local);
    if (node !== "local" && !modulesError) Ecosystem.seed(node, modules);
    return true;
  }

  // An install updates inventory, not the active form, drawer, or keyboard focus.
  async function reloadBuildModules(node, current) {
    const generation = inventoryGeneration;
    const modules = await fetchModules(node);
    if (generation !== inventoryGeneration || !current()) return;
    state.modules = modules;
    state.modulesError = null;
    if (node === "local") state.localModules = modules;
    Ecosystem.seed(node, modules);
    renderNav();
  }

  async function refresh() {
    const generation = ++inventoryGeneration;
    if (!await applyInventory(await readInventory(), generation)) return;
    const coreView = $("coreView");
    const viewBefore = state.view;
    const scrollTop = coreView.scrollTop;
    validateViewState();
    render();
    saveViewState();
    if (state.view === viewBefore && coreView) {
      coreView.scrollTop = scrollTop;
    }
  }

  let pollingNodes = false;
  async function refreshNodes() {
    if (document.hidden || pollingNodes || state.wake || pendingSwitch) return;
    pollingNodes = true;
    const generation = inventoryGeneration;
    try {
      const nodes = await read("/api/v1/nodes");
      if (state.wake || pendingSwitch || generation !== inventoryGeneration) return;
      const previous = state.nodes;
      state.nodes = nodes;
      renderNodeSelect();
      if (state.node !== "local" && !nodes.some(n => n.id === state.node && n.online)) {
        await applyNodeSelection("local");
      } else if (state.view === "home" && !state.app) {
        Ecosystem.nodesChanged(previous);
      }
    } catch {
      // A transient failure is not evidence the selected machine went offline.
    } finally {
      pollingNodes = false;
    }
  }

  function applyRail() {
    $("app").classList.toggle("rail-collapsed", state.railCollapsed);
    const toggle = $("railToggle");
    toggle.textContent = state.railCollapsed ? "›" : "‹";
    toggle.title = state.railCollapsed ? "Expand sidebar" : "Collapse sidebar";
    toggle.setAttribute("aria-label", toggle.title);
  }

  function toggleRail() {
    state.railCollapsed = !state.railCollapsed;
    localStorage.setItem("orqella.rail.collapsed", state.railCollapsed ? "1" : "0");
    applyRail();
  }

  function setMobileMenu(open) {
    const menu = $("mobileMenu");
    menu.hidden = !open;
    $("mobileMenuButton").setAttribute("aria-expanded", String(open));
  }

  function positionNodeMenu() {
    const button = $("nodeButton");
    const menu = $("nodeMenu");
    if (!button || !menu || menu.hidden) return;
    const rect = button.getBoundingClientRect();
    const margin = 6;
    menu.style.minWidth = `${Math.max(200, Math.round(rect.width))}px`;
    const menuRect = menu.getBoundingClientRect();
    let top = rect.bottom + margin;
    if (top + menuRect.height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - menuRect.height - margin);
    }
    let left = rect.left;
    if (left + menuRect.width > window.innerWidth - 8) {
      left = window.innerWidth - menuRect.width - 8;
    }
    menu.style.top = `${Math.max(8, Math.round(top))}px`;
    menu.style.left = `${Math.max(8, Math.round(left))}px`;
  }

  function setNodeMenu(open) {
    const menu = $("nodeMenu");
    if (!menu) return;
    if (open) {
      setMobileMenu(false);
      renderNodeSelect();
      menu.hidden = false;
      positionNodeMenu();
      const selected = menu.querySelector('[aria-selected="true"]') || menu.querySelector(".machine-menu-item");
      selected?.focus({ preventScroll: true });
      selected?.scrollIntoView({ block: "nearest" });
    } else {
      menu.hidden = true;
    }
    $("nodeButton").setAttribute("aria-expanded", String(open));
  }

  function toggleMobileMenu() {
    setNodeMenu(false);
    setMobileMenu($("mobileMenu").hidden);
  }

  let mobileMenuSignature = "";

  function dashboardLabel(dashboard) {
    return dashboard.name === "Home" ? "Home (dashboard)" : dashboard.name;
  }

  function renderMobileMenu() {
    const menu = $("mobileMenu");
    const navItem = (attributes, glyph, label, active, extra = "") => `<button class="nav-item${active ? " active" : ""}" ${attributes}><span class="nav-glyph">${glyph}</span><span class="nav-label">${esc(label)}</span>${extra}</button>`;
    const pages = orderedPageEntries().map((entry) => {
      if (entry.kind === "dashboard") {
        const active = state.view === dashboardView(entry.dashboard.id) && !state.app;
        return navItem(
          `data-mobile-dashboard="${esc(entry.dashboard.id)}" data-page-key="${esc(entry.key)}" title="${esc(entry.dashboard.name)}"`,
          "▦",
          dashboardLabel(entry.dashboard),
          active,
          pageDragHandle(entry.key)
        );
      }
      const module = entry.module;
      const active = state.view === `module:${module.id}` && !state.app;
      const glyph = moduleIconUrl(module)
        ? `<img src="${esc(moduleIconUrl(module))}" alt="">`
        : "◇";
      return navItem(`data-mobile-module="${esc(module.id)}" data-page-key="${esc(entry.key)}" title="${esc(module.name)}"`, glyph, module.name, active, pageDragHandle(entry.key));
    }).join("");
    const utility = [
      ["home", window.OrqellaHome.icon("home"), "Home", state.view === "home" && !state.app],
      ...(state.module && !state.app ? [["edit-current", "✎", `Edit ${currentModule()?.name || "module"} with AI`, false]] : []),
      ["search", "⌕", "Search", false],
      ["build", "✦", Build.returning() ? "Back to build" : "Build", state.view === "build" && !state.app],
      ["settings", "⌘", "Settings", state.view === "settings" && !state.app],
    ].map(([view, glyph, label, active]) =>
      navItem(`data-mobile-view="${view}" title="${esc(label)}"`, glyph, label, active)
    ).join("");

    const html = `<div class="mobile-menu-section"><p class="mobile-menu-heading">Pages</p>${pages}</div><div class="mobile-menu-section"><p class="mobile-menu-heading">Dashboard</p>${utility}</div>`;
    if (html !== mobileMenuSignature) {
      mobileMenuSignature = html;
      menu.innerHTML = html;
      bindPageReorder(menu);
      menu.querySelectorAll("[data-mobile-view]").forEach((button) => {
        button.onclick = () => {
          setMobileMenu(false);
          if (button.dataset.mobileView === "search") return $("searchButton").click();
          if (button.dataset.mobileView === "edit-current") return Build.edit(state.module);
          selectView(button.dataset.mobileView);
        };
      });
      menu.querySelectorAll("[data-mobile-dashboard]").forEach((button) => {
        button.onclick = () => {
          setMobileMenu(false);
          selectDashboard(button.dataset.mobileDashboard);
        };
      });
      menu.querySelectorAll("[data-mobile-module]").forEach((button) => {
        button.onclick = () => {
          setMobileMenu(false);
          selectModule(button.dataset.mobileModule);
        };
      });
    }
  }

  function releaseInactiveViews() {
    const core = $("coreView");
    if (state.app || state.view !== "home") Ecosystem.unmount();
    if (state.app || !dashboardIdFromView(state.view)) Dashboard.unmount();
    if (state.app || state.view !== "settings") Settings.unmount();
    if (state.app || state.view !== "build") Build.unmount();
    // CSS hiding keeps cards and settings iframes polling in the background.
    if ((state.app || state.view.startsWith("module:")) && core.firstChild) core.replaceChildren();
  }

  function render() {
    const viewDashboardId = dashboardIdFromView(state.view);
    if (viewDashboardId) {
      if (state.dashboards.some((dashboard) => dashboard.id === viewDashboardId)) {
        activateDashboard(viewDashboardId);
      } else {
        state.view = "home";
        saveViewState();
      }
    }
    releaseInactiveViews();
    $("coreView").classList.toggle("is-ecosystem", state.view === "home" && !state.app);
    renderNav();
    renderNodeSelect();

    if (state.app) {
      unloadModuleFrame();
      $("coreView").hidden = true;
      $("moduleHost").hidden = true;
      $("appSurface").hidden = false;
      return;
    }
    unloadAppFrame();
    $("appSurface").hidden = true;
    if (state.view.startsWith("module:")) {
      $("coreView").hidden = true;
      $("moduleHost").hidden = false;
      const module = currentModule();
      if (module && module.has_page && !moduleUsable(module)) {
        unloadModuleFrame();
        $("moduleHost").hidden = true;
        $("coreView").hidden = false;
        $("coreView").innerHTML = `<div class="empty"><h2>Module origin unavailable</h2><p>This client requires an isolated module origin. Enable module origins and reload.</p></div>`;
        return;
      }
      if (module && module.has_page) {
        const frame = $("moduleFrame");
        const key = moduleKey(module);
        const path = state.modulePath || "";
        const suffix = path.startsWith("/") ? path.slice(1) : path;
        const target = module.remote_node
          ? `/n/${encodeURIComponent(module.remote_node)}/m/${encodeURIComponent(module.id)}/${suffix}`
          : `/m/${encodeURIComponent(module.id)}/${suffix}`;
        const moduleFrameKey = `${key}|${suffix}`;
        if (frame.dataset.module !== moduleFrameKey || !frame.dataset.frameNonce) {
          frame.dataset.module = moduleFrameKey;
          frame.title = module.name;
          $("moduleLoading").textContent = `Opening ${module.name}…`;
          $("moduleLoading").hidden = false;
          frame.onload = () => { $("moduleLoading").hidden = true; };
          state.moduleAtTop = true;
          const nonce = setFrameNonce(frame, "page", state.module);
          configureModuleFrame(frame, module);
          const isolated = Boolean(moduleOriginFor(module));
          if (isolated) {
            frame.src = moduleFrameSrc(module, "page", path, nonce);
          } else {
            // The nonce must also appear in the query. When the page is
            // re-entered at the same path, a hash-only change is a same-document
            // navigation and would not reload the iframe (and its one-shot
            // `ready` callbacks would never run again).
            const separator = target.includes("?") ? "&" : "?";
            const transport = transportParam();
            frame.src = `${target.split("#")[0]}${separator}__orqella_reload=${encodeURIComponent(nonce)}${transport ? `&${transport}` : ""}${frameHash(nonce, module.ws_token)}`;
          }
        } else sendContext();
      } else {
        state.view = "home";
        state.module = null;
        state.modulePath = "";
        saveViewState();
        unloadModuleFrame();
        $("moduleHost").hidden = true;
        $("coreView").hidden = false;
        renderCore();
      }
      return;
    }
    unloadModuleFrame();
    $("moduleHost").hidden = true;
    $("coreView").hidden = false;
    renderCore();
  }

  let navSignature = "";

  function renderNav() {
    const edit = $("editCurrentModule");
    edit.hidden = !state.module || Boolean(state.app) || state.view !== `module:${state.module}`;
    edit.title = `Edit ${currentModule()?.name || "module"} with AI`;
    edit.onclick = () => Build.edit(state.module);
    Build.updateReturnLink();
    const nav = $("moduleNav");
    const home = `<button type="button" class="nav-item" data-view="home" title="Home"><span class="nav-glyph">${window.OrqellaHome.icon("home")}</span><span class="nav-label">Home</span></button>`;
    const items = home + orderedPageEntries().map((entry) => {
      if (entry.kind === "dashboard") {
        const active = state.view === dashboardView(entry.dashboard.id) && !state.app ? " active" : "";
        const label = esc(dashboardLabel(entry.dashboard));
        return `<button class="nav-item${active}" data-dashboard="${esc(entry.dashboard.id)}" data-page-key="${esc(entry.key)}" title="${label}"><span class="nav-glyph">${window.OrqellaHome.icon("dashboard")}</span><span class="nav-label">${label}</span>${pageDragHandle(entry.key)}</button>`;
      }
      const module = entry.module;
      const active = state.view === `module:${module.id}` && !state.app ? " active" : "";
      const icon = moduleIconUrl(module)
        ? `<img src="${esc(moduleIconUrl(module))}" alt="">`
        : "◇";
      return `<button class="nav-item${active}" data-module="${esc(module.id)}" data-page-key="${esc(entry.key)}" title="${esc(module.name)}"><span class="nav-glyph">${icon}</span><span class="nav-label">${esc(module.name)}</span>${pageDragHandle(entry.key)}</button>`;
    }).join("");
    if (items !== navSignature) {
      navSignature = items;
      nav.innerHTML = items;
      bindPageReorder(nav);
      nav.querySelectorAll("[data-dashboard]").forEach((button) => {
        button.addEventListener("click", () => selectDashboard(button.dataset.dashboard));
      });
      nav.querySelectorAll("[data-module]").forEach((button) => {
        button.addEventListener("click", () => selectModule(button.dataset.module));
      });
    }
    document.querySelectorAll("[data-view]").forEach((button) => {
      button.classList.toggle("active", button.dataset.view === state.view && !state.app);
      if (button.dataset.view) button.onclick = () => selectView(button.dataset.view);
    });
    renderMobileMenu();
  }

  let nodeMenuSignature = "";

  function checkedAge(value) {
    const checked = Date.parse(value || "");
    if (!Number.isFinite(checked)) return "";
    const seconds = Math.max(0, Math.round((Date.now() - checked) / 1000));
    if (seconds < 5) return "just now";
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }

  function renderNodeSelect() {
    const button = $("nodeButton");
    const menu = $("nodeMenu");
    const selectedId = state.wake?.node || state.node;
    const items = state.nodes.map((node) => {
      const selected = node.id === selectedId;
      const checked = node.local ? "" : checkedAge(node.checked_at);
      const stateLabel = node.online ? "" : `<span class="machine-state">offline${checked ? ` · ${esc(checked)}` : ""}</span>`;
      const title = `${node.name}${checked ? ` · checked ${checked}` : ""}`;
      return `<button type="button" class="machine-menu-item" role="option" aria-selected="${selected}" aria-disabled="${node.online ? "false" : "true"}" data-node-id="${esc(node.id)}" title="${esc(title)}"><span class="status-dot ${node.online ? "online" : ""}"></span><span class="machine-name">${esc(node.name)}</span>${stateLabel}</button>`;
    }).join("");
    const signature = `${items}\u0000${selectedId}\u0000${Boolean(state.wake)}`;
    if (signature !== nodeMenuSignature) {
      nodeMenuSignature = signature;
      menu.innerHTML = items;
    }
    button.disabled = Boolean(state.wake);
    const selected = state.nodes.find((node) => node.id === selectedId);
    $("railNode").textContent = selected?.name || "local";
    const active = state.nodes.find((node) => node.id === state.node);
    $("railStatus").className = `status-dot ${active?.online ? "online" : ""}`;
    button.setAttribute("aria-label", `Switch machine (current: ${selected?.name || "local"})`);
  }

  function selectView(view, settingsTab = "general") {
    cancelSwitch();
    stopAllRecordings();
    const dashboardId = dashboardIdFromView(view);
    if (dashboardId) {
      if (!state.dashboards.some((dashboard) => dashboard.id === dashboardId)) {
        view = "home";
      } else {
        activateDashboard(dashboardId);
        window.OrqellaSearch.record("dashboard", dashboardId, state.node);
      }
    }
    state.view = view;
    state.app = null;
    state.module = null;
    state.modulePath = "";
    state.overviewEditing = false;
    if (view === "settings") state.settingsTab = settingsTab;
    render();
    saveViewState();
  }

  function selectDashboard(id) {
    const dashboard = state.dashboards.find((entry) => entry.id === id);
    if (!dashboard) {
      toast("Dashboard not found", id, "bad");
      return;
    }
    selectView(dashboardView(id));
  }

  function selectModule(id, path = "") {
    cancelSwitch();
    stopAllRecordings();
    state.overviewEditing = false;
    const module = state.modules.find((entry) => entry.id === id);
    if (!module || !module.has_page) {
      toast("No module page", "This module only provides an overview card.", "bad");
      return false;
    }
    if (!module.enabled) {
      toast("Module is disabled", "Enable it in Settings first.", "bad");
      return false;
    }
    if (path && !cleanModuleInnerPath(path)) {
      toast("Invalid module path", "The module link is not a safe in-module path.", "bad");
      return false;
    }
    state.module = id;
    state.modulePath = path;
    window.OrqellaSearch.record("module", id, state.node);
    state.view = `module:${id}`;
    state.app = null;
    render();
    saveViewState();
    return true;
  }

  async function probeNode(nodeId, signal) {
    try {
      const nodes = await api(`/api/v1/nodes/${encodeURIComponent(nodeId)}/probe`, { method: "POST", body: "{}", signal });
      if (signal?.aborted) return;
      if (Array.isArray(nodes)) state.nodes = nodes;
    } catch {}
    renderNodeSelect();
    return state.nodes.find((node) => node.id === nodeId);
  }

  let pendingSwitch;
  function cancelSwitch() {
    pendingSwitch?.abort();
    pendingSwitch = null;
    $("nodeButton").removeAttribute("aria-busy");
  }

  // The current machine remains authoritative until the target's own inventory
  // arrives. Never render an old module or deliver its RPC on the new machine.
  async function switchNode(nodeId, requiredPage = "") {
    cancelSwitch();
    if (state.node === nodeId && !state.modulesError &&
        (!requiredPage || state.modules.some(m => m.id === requiredPage && m.enabled && m.has_page))) return true;
    if (nodeId !== "local" && !state.nodes.some(n => n.id === nodeId && n.online)) return false;
    const controller = new AbortController();
    pendingSwitch = controller;
    $("nodeButton").setAttribute("aria-busy", "true");
    try {
      const modules = await fetchModules(nodeId, controller.signal);
      if (controller.signal.aborted) return false;
      if (requiredPage && !modules.some(m => m.id === requiredPage && m.enabled && m.has_page)) {
        throw new Error("This app isn't available on the selected machine.");
      }
      inventoryGeneration++;
      stopAllRecordings();
      Object.assign(state, {
        node: nodeId, modules, modulesError: null, jobs: [], jobsUpdatedAt: null,
        modulePath: "",
      });
      if (nodeId === "local") state.localModules = modules;
      Store.storage().setItem("orqella.node", nodeId);
      Ecosystem.seed(nodeId, modules);
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      throw error;
    } finally {
      if (pendingSwitch === controller) {
        pendingSwitch = null;
        $("nodeButton").removeAttribute("aria-busy");
      }
    }
  }

  async function openModuleViewer(payload) {
    if (!payload?.module) return false;
    if (payload.path && !cleanModuleInnerPath(payload.path)) throw new Error("Invalid module path");
    if (payload.node && payload.node !== state.node && !(await switchNode(payload.node, payload.module))) {
      toast("Machine unavailable", `${payload.node} is offline.`, "bad");
      return false;
    }
    return selectModule(payload.module, payload.path || "");
  }

  async function openConversationPayload(open) {
    if (!open) return false;
    if (open.external && open.url) {
      openExternalUrl(open.url);
      return true;
    }
    if (open.module) {
      return openModuleViewer(open);
    }
    if (open.app) {
      const node = open.app.node;
      if (node && node !== state.node) {
        if (!await switchNode(node)) {
          toast("Machine unavailable", `${node} is offline.`, "bad");
          return false;
        }
        selectView("home");
      }
      openApp(appPayloadForSelectedNode(open.app))
        .catch((error) => toast("Could not open app", error.message, "bad"));
      return true;
    }
    return false;
  }

  let pickDirRequest = null;
  const pickDirState = { node: "local", path: "", parent: null };

  function directoryPicker(moduleId, params) {
    return new Promise((resolve) => {
      if (pickDirRequest) pickDirRequest.resolve({ cancelled: true });
      pickDirRequest = { resolve };
      const module = state.modules.find((entry) => entry.id === moduleId);
      const node = module?.remote_node || params.node || "local";
      $("pickDirTitle").textContent = params.title || "Choose a folder";
      $("pickDirModal").hidden = false;
      loadPickerDirectory(node, params.start || "");
    });
  }

  async function loadPickerDirectory(node, path) {
    pickDirState.node = node;
    $("pickDirList").innerHTML = `<p class="small muted">Loading…</p>`;
    try {
      const query = new URLSearchParams();
      if (path) query.set("path", path);
      const endpoint = node === "local"
        ? `/api/v1/fs/dirs?${query}`
        : `/api/v1/nodes/${encodeURIComponent(node)}/fs/dirs?${query}`;
      const result = await api(endpoint);
      pickDirState.path = result.path;
      pickDirState.parent = result.parent;
      $("pickDirPath").textContent = result.path;
      $("pickDirList").innerHTML = result.entries?.length
        ? result.entries.map((entry) => `<button type="button" class="pick-dir-row" data-path="${esc(entry.path)}">${esc(entry.name)}</button>`).join("")
        : `<p class="small muted">No folders here.</p>`;
      $("pickDirList").querySelectorAll("[data-path]").forEach((button) => {
        button.onclick = () => loadPickerDirectory(node, button.dataset.path);
      });
      $("pickDirUp").disabled = !result.parent;
    } catch (error) {
      $("pickDirList").innerHTML = `<p class="small bad">${esc(error.message)}</p>`;
    }
  }

  function finishDirectoryPicker(result) {
    $("pickDirModal").hidden = true;
    if (pickDirRequest) {
      pickDirRequest.resolve(result);
      pickDirRequest = null;
    }
  }

  async function openModulePath(moduleId, params) {
    const path = typeof params.path === "string" ? params.path : "";
    if (
      path
      && (!path.startsWith("/")
        || path.startsWith("//")
        || path.includes("\\")
        || path.split("/").some((part) => part === "..")
        || path.split("").some((character) => character.charCodeAt(0) < 32))
    ) {
      throw new Error("invalid module path");
    }
    const module = state.modules.find((entry) => entry.id === moduleId);
    if (!module) throw new Error("module not found");
    if (module.remote_node && module.remote_node !== state.node) {
      if (!(await switchNode(module.remote_node))) throw new Error("machine unavailable");
    }
    if (!selectModule(moduleId, path)) throw new Error("could not open the module page");
    return { ok: true, module: moduleId, path };
  }

  async function openModuleOnNode(params, caller) {
    const moduleId = typeof params.module === "string" ? params.module : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(moduleId)) {
      throw new Error("invalid module id");
    }
    let node = typeof params.node === "string" && params.node ? params.node : "local";
    const path = typeof params.path === "string" ? params.path : "";
    const wake = params.wake === true;
    if (path && !cleanModuleInnerPath(path)) {
      throw new Error("invalid module path");
    }
    // A module installed on a peer reports that peer as "local". Translate
    // that id to the peer the shell is currently viewing.
    if (node === "local" && caller?.remote_node) node = caller.remote_node;
    // Peer-relative inventory can use a node id that is not known to this
    // shell (most commonly the hub, which is "local" here). A unique machine
    // name is a safe fallback for those cross-machine cards.
    const requestedName = typeof params.node_name === "string" ? params.node_name.trim() : "";
    let target = state.nodes.find((entry) => entry.id === node);
    if (!target && requestedName) {
      const matches = state.nodes.filter(
        (entry) => String(entry.name || "").toLowerCase() === requestedName.toLowerCase(),
      );
      if (matches.length === 1) target = matches[0];
    }
    if (target) node = target.id;
    let woke = false;
    if (target?.online === false) {
      if (!wake) throw new Error("machine unavailable");
      woke = await wakeAndSelect(target);
      if (!woke) throw new Error("machine did not come online");
    } else if (!(await switchNode(node, moduleId))) {
      throw new Error("machine unavailable");
    }
    const module = state.modules.find((entry) => entry.id === moduleId);
    if (!module) throw new Error("module is not installed on this machine");
    if (!module.has_page) throw new Error("this module only provides an overview card");
    if (!module.enabled) throw new Error("module is disabled");
    if (!selectModule(moduleId, path)) throw new Error("could not open the module page");
    return { ok: true, module: moduleId, node, path, woke };
  }

  function safeExternalUrl(value) {
    if (typeof value !== "string") return "";
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        return "";
      }
      return url.toString();
    } catch {
      return "";
    }
  }

  function openExternalUrl(value) {
    const url = safeExternalUrl(value);
    if (!url) throw new Error("invalid external URL");
    // WebKitGTK blocks window.open after the frame's MessagePort hop, before
    // Tauri sees a new-window request. Only the desktop webview injects this
    // marker. Its navigation policy cancels external navigations and hands
    // the URL to the system browser, leaving the dashboard in place.
    if (document.documentElement.dataset.orqellaShell === "desktop") {
      window.location.assign(url);
    } else {
      window.open(url, "_blank", "noopener");
    }
  }

  async function handleFrameRequest(target, message, respond) {
    if (message.type !== "orqella:request") return;
    if (!frameNonceMatches(target.frame, target.surface, target.id, message.nonce)
      || !state.readyFrames.has(frameKey(target.surface, target.id))) return;
    const id = message.id;
    try {
      let response;
      if (message.method === "media.record.start") {
        response = { result: await startModuleRecording(target.id, target.surface, message.nonce) };
      } else if (message.method === "media.record.stop") {
        response = { result: await stopModuleRecording(target.id) };
      } else if (message.method === "system.pick_directory") {
        response = { result: await directoryPicker(target.id, message.params || {}) };
      } else if (message.method === "module.open") {
        response = { result: await openModulePath(target.id, message.params || {}) };
      } else if (message.method === "modules.open") {
        const caller = state.modules.find((entry) => entry.id === target.id) || null;
        response = { result: await openModuleOnNode(message.params || {}, caller) };
      } else if (message.method === "shell.fullscreen") {
        response = {
          result: {
            ok: await setShellFullscreen(Boolean(message.params?.enabled)),
          },
        };
      } else if (message.method === "external.open") {
        openExternalUrl(message.params?.url);
        response = { result: { ok: true } };
      } else {
        response = await rpc(target.id, message.method, message.params || {});
      }
      if (message.method === "download.prepare" && response.result?.url) {
        if (nativeDownloadsUnsupported()) {
          throw new Error(
            "Downloads are not available in the Orqella mobile app yet. Open this dashboard in a browser or use a desktop client.",
          );
        }
        const started = nativeDownload(response.result) || triggerDownload(response.result);
        if (started) {
          response.result = {
            filename: response.result.filename,
            size: response.result.size,
          };
        }
      }
      respond({ type: "orqella:response", id, ok: true, result: response.result });
      // An old launcher's delayed reply must not take over a newer selection.
      if (pendingSwitch || !frameNonceMatches(target.frame, target.surface, target.id, message.nonce)) return;
      if (message.method === "app.open" && response.result?.url) {
        openApp(appPayloadForSelectedNode(response.result))
          .catch((error) => toast("Could not open app", error.message, "bad"));
      }
      if (message.method === "hooks.run" && response.result?.open) {
        await openConversationPayload(response.result.open);
      }
    } catch (error) {
      respond({ type: "orqella:response", id, ok: false, error: error.message });
    }
  }

  state.frameMessage = (frame, surface, id, message, port) => {
    handleFrameRequest({ frame, surface, id }, message, (value) => port.postMessage(value));
  };

  $("closePickDir").onclick = () => finishDirectoryPicker({ cancelled: true });
  $("pickDirCancel").onclick = () => finishDirectoryPicker({ cancelled: true });
  $("pickDirUp").onclick = () => {
    if (pickDirState.parent) loadPickerDirectory(pickDirState.node, pickDirState.parent);
  };
  $("pickDirChoose").onclick = () => finishDirectoryPicker({ path: pickDirState.path });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("pickDirModal").hidden) {
      finishDirectoryPicker({ cancelled: true });
    }
  });

  window.addEventListener("message", (event) => {
    const target = frameTarget(event.source);
    if (!target) return;
    const module = state.modules.find((entry) => entry.id === target.id);
    // Module frames are either opaque sandbox origins (legacy path) or the
    // isolated origin assigned to that module. Never trust a navigated frame.
    if (!moduleMessageAllowed(module, event.origin)) return;
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "orqella:module-bootstrap") {
      handleModuleBootstrap(target, message, event.ports?.[0]);
      return;
    }
    if (message.type === "orqella:module-broker") {
      handleModuleBroker(target, message, event.ports?.[0]);
      return;
    }
    if (message.type === "orqella:frame-height") {
      if (target.surface !== "settings") return;
      const frame = state.settingsFrames.get(target.id);
      const height = Number(message.height);
      if (!frame || !Number.isFinite(height)) return;
      frame.style.height = `${Math.max(200, Math.min(20000, Math.round(height)))}px`;
      return;
    }
    if (message.type === "orqella:scroll") {
      // A module page reports whether its document is scrolled to the top so
      // the native shell can offer pull-to-refresh there too. Only the active
      // page frame may move the state.
      if (target.surface !== "page" || target.id !== state.module) return;
      if (!frameNonceMatches(target.frame, target.surface, target.id, message.nonce)) return;
      const atTop = Boolean(message.atTop);
      if (state.moduleAtTop !== atTop) {
        state.moduleAtTop = atTop;
        document.dispatchEvent(new Event("orqella:pull-refresh-sync"));
      }
      return;
    }
    if (message.type === "orqella:frame-ready") {
      if (!frameNonceMatches(target.frame, target.surface, target.id, message.nonce)) return;
      if (target.surface === "page") {
        $("moduleLoading").hidden = true;
        state.moduleAtTop = true;
        document.dispatchEvent(new Event("orqella:pull-refresh-sync"));
      }
      const key = frameKey(target.surface, target.id);
      // A new document must get a new private context port. Reusing a port
      // from the previous document silently loses host API responses.
      const existing = state.framePorts?.get(key);
      if (existing) {
        existing.port.close();
        state.framePorts?.delete(key);
      }
      state.readyFrames.add(key);
      if (target.surface === "overview") sendOverviewContext(target.id);
      else if (target.surface === "settings") sendSettingsContext(target.id);
      else sendContext();
    }
  });

  function browseApps(query = "") {
    selectView("settings");
    Settings.openModuleIndex(query);
  }

  $("coreView").addEventListener("click", (event) => {
    const browse = event.target.closest("[data-browse-apps]");
    if (browse) browseApps(browse.dataset.browseApps);
    if (event.target.closest("[data-setup-agent]")) selectView("settings", "agents");
  });

  async function applyNodeSelection(nodeId) {
    const previousModule = currentModule();
    const preserveBuild = state.view === "build" && !state.app;
    const preserveModule = state.view.startsWith("module:") && !state.app && previousModule;
    try {
      if (!await switchNode(nodeId)) return false;
    } catch (error) {
      toast("Could not load machine modules", error.message, "bad");
      return false;
    }
    if (preserveModule) {
      const previousName = moduleNameKey(previousModule);
      const pages = state.modules.filter(module => module.enabled && module.has_page);
      const match = pages.find(module => module.id === previousModule.id)
        || pages.find(module => previousName && moduleNameKey(module) === previousName);
      if (match) return selectModule(match.id);
    }
    selectView(preserveBuild ? "build" : "home");
    return true;
  }

  const WAKE_TIMEOUT_MS = 60000;
  const WAKE_POLL_MS = 2000;

  function showWake(visible) {
    $("wakeModal").hidden = !visible;
  }

  async function wakeAndSelect(target) {
    if (state.wake) return false;
    cancelSwitch();
    const attempt = {
      node: target.id,
      name: target.name,
    };
    state.wake = attempt;
    $("wakeTitle").textContent = `Waking ${target.name}…`;
    $("wakeHint").textContent = "Sending a wake request and waiting up to a minute for the machine to come online.";
    showWake(true);
    renderNodeSelect();
    try {
      await api(`/api/v1/nodes/${encodeURIComponent(target.id)}/wake`, { method: "POST", body: "{}" });
    } catch (error) {
      if (state.wake !== attempt) return false;
      return await finishWake(false, error.message);
    }
    const deadline = Date.now() + WAKE_TIMEOUT_MS;
    let nextProbe = 0;
    while (state.wake === attempt && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, WAKE_POLL_MS));
      if (state.wake !== attempt) return;
      if (Date.now() < nextProbe) continue;
      nextProbe = Date.now() + 5000;
      const node = await probeNode(target.id);
      if (state.wake !== attempt) return;
      if (node?.online) {
        return await finishWake(true);
      }
    }
    if (state.wake === attempt) {
      return await finishWake(false, `${target.name} did not come online.`);
    }
    return false;
  }

  async function finishWake(success, detail = "", kind = "bad", title = "Could not wake machine") {
    const attempt = state.wake;
    if (!attempt) return;
    state.wake = null;
    showWake(false);
    if (success) {
      toast("Machine awake", `${attempt.name} is online.`, "ok");
      return applyNodeSelection(attempt.node);
    }
    renderNodeSelect();
    const machine = state.nodes.find((node) => node.id === state.node);
    toast(title, detail || `Staying on ${machine?.name || "this machine"}.`, kind);
    return false;
  }

  $("cancelWake").addEventListener("click", () => {
    const attempt = state.wake;
    if (!attempt) return;
    const machine = currentNode();
    finishWake(false, `Staying on ${machine?.name || "this machine"}.`, "", "Wake cancelled");
  });

  $("nodeButton").addEventListener("click", (event) => {
    event.stopPropagation();
    setNodeMenu($("nodeMenu").hidden);
  });
  $("nodeMenu").addEventListener("click", async (event) => {
    event.stopPropagation();
    const item = event.target.closest("[data-node-id]");
    if (!item) return;
    setNodeMenu(false);
    if (state.wake) return;
    let target = state.nodes.find((node) => node.id === item.dataset.nodeId);
    if (!target) {
      renderNodeSelect();
      return;
    }
    if (!target.online) {
      cancelSwitch();
      const controller = new AbortController();
      pendingSwitch = controller;
      target = await probeNode(target.id, controller.signal);
      if (controller.signal.aborted) return;
      pendingSwitch = null;
      if (!target) {
        renderNodeSelect();
        return;
      }
      if (target.online) {
        await applyNodeSelection(target.id);
        return;
      }
      if (target.wake) {
        await wakeAndSelect(target);
        return;
      }
      toast("Machine offline", `No wake-on-LAN available for ${target.name}.`, "bad");
      renderNodeSelect();
      return;
    }
    if (target.id === state.node && !state.modulesError) return cancelSwitch();
    await applyNodeSelection(target.id);
  });
  $("nodeMenu").addEventListener("keydown", (event) => {
    const items = [...$("nodeMenu").querySelectorAll(".machine-menu-item")];
    const index = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown"
        ? Math.min(items.length - 1, index + 1)
        : Math.max(0, index - 1);
      items[next]?.focus();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setNodeMenu(false);
      $("nodeButton").focus();
    }
  });
  window.addEventListener("resize", () => {
    if (!$("nodeMenu").hidden) positionNodeMenu();
  });
  $("railToggle").addEventListener("click", toggleRail);
  $("mobileMenuButton").addEventListener("click", (event) => {
    event.stopPropagation();
    toggleMobileMenu();
  });
  $("mobileMenu").addEventListener("click", (event) => event.stopPropagation());
  document.addEventListener("click", () => {
    setMobileMenu(false);
    setNodeMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setMobileMenu(false);
      setNodeMenu(false);
      if (state.overviewEditing) setOverviewEditing(false);
    }
  });
  const mobileViewport = window.matchMedia("(max-width: 680px)");
  mobileViewport.addEventListener("change", (event) => {
    if (!event.matches) setMobileMenu(false);
  });

  function renderCore() {
    const view = state.view;
    if (view === "build") return renderBuild();
    if (view === "settings") return renderSettings();
    if (dashboardIdFromView(view)) return renderDashboard();
    return Ecosystem.render();
  }

  function permissionTitle(permission) {
    if (permission === "node.metrics") return "Reads CPU and memory use, running processes, disks and network statistics";
    if (permission === "nodes.read") return "Lists this computer and other connected machines";
    if (permission === "agent") return "Runs your chosen coding agent, which can read and change files as you";
    if (permission === "backend") return "Runs the module’s background program on the selected machine";
    if (permission === "downloads") return "Saves files from this module's sidecar to your device";
    if (permission === "app.open") return "Opens a full app surface in a dedicated window";
    if (permission === "mcp") return "Exposes this module's declared tools to Orqella MCP clients";
    if (permission.startsWith("node.proxy.manage:")) {
      return `Changes the upstream URL for the ${permission.slice("node.proxy.manage:".length)} app proxy`;
    }
    if (permission.startsWith("node.proxy:")) {
      return `Uses the ${permission.slice("node.proxy:".length)} app proxy`;
    }
    return "";
  }

  function modulesForNode(node) {
    return (node || "local") === "local" ? state.localModules : state.modules;
  }

  function openPermissions(id, node = "local") {
    const module = modulesForNode(node).find((entry) => entry.id === id);
    if (!module) return;
    const unsandboxed = module.backend === "sidecar"
      && (module.backend_sandbox_effective ?? module.backend_sandbox) === false;
    $("permissionTitle").textContent = module.name;
    const targetName = state.nodes?.find((entry) => entry.id === node)?.name || node;
    const targetPrefix = (node || "local") === "local" ? "" : `${targetName}: `;
    $("permissionIntro").textContent = targetPrefix + (module.pending_permissions?.length
      ? "Choose what this module can do. Leave a permission unchecked to deny it. You can change this later in Settings → Modules."
      : "Choose which capabilities this module may use.");
    $("permissionList").innerHTML = (module.permissions || []).map((permission) => {
      const granted = (module.granted_permissions || []).includes(permission);
      const pending = (module.pending_permissions || []).includes(permission);
      const warning = unsandboxed && permission === "backend"
        ? `<small class="permission-warning">This sidecar runs unsandboxed as your logged-in user, outside the module sandbox. Granting backend accepts that; only do so if you trust ${esc(module.name)}.</small>`
        : "";
      return `<label class="permission-row"><input type="checkbox" data-permission="${esc(permission)}" ${granted ? "checked" : ""}><span class="perm" title="${esc(permissionTitle(permission))}">${esc(permission)}</span><span>${pending ? "not granted" : granted ? "already granted" : "declared by module"}${permissionTitle(permission) ? ` · ${esc(permissionTitle(permission))}` : ""}${warning}</span></label>`;
    }).join("") || `<div class="empty">This module declares no host permissions.</div>`;
    const mcpTools = module.mcp?.enabled ? (module.mcp.tools || []) : [];
    const mcpBox = $("permissionMcpTools");
    mcpBox.hidden = mcpTools.length === 0;
    mcpBox.innerHTML = mcpTools.length
      ? `<b>Agent tools</b><p class="small muted" style="margin:6px 0 8px">Granting <span class="mono">mcp</span> exposes these tools to connected MCP clients. Mutating tools also require the dev profile.</p>${mcpTools.map((tool) => `<div class="permission-row"><span class="perm">module.${esc(module.id)}.${esc(tool.name)}</span><span>${esc(tool.description)} · ${tool.mutating ? "changes state" : "read-only"}</span></div>`).join("")}`
      : "";
    $("permissionModal").hidden = false;
    $("permissionModal").dataset.module = id;
    $("permissionModal").dataset.node = node || "local";
  }
  function closePermissions() { $("permissionModal").hidden = true; }
  $("closePermissions").onclick = closePermissions;
  $("cancelPermissions").onclick = closePermissions;
  let permissionBackdropPress = false;
  $("permissionModal").addEventListener("pointerdown", (event) => {
    permissionBackdropPress = event.target === $("permissionModal");
  });
  $("permissionModal").addEventListener("pointercancel", () => {
    permissionBackdropPress = false;
  });
  $("permissionModal").addEventListener("click", (event) => {
    const shouldClose = permissionBackdropPress && event.target === $("permissionModal");
    permissionBackdropPress = false;
    if (shouldClose) closePermissions();
  });
  $("grantPermissions").onclick = async () => {
    const id = $("permissionModal").dataset.module;
    const node = $("permissionModal").dataset.node || "local";
    const module = modulesForNode(node).find((entry) => entry.id === id);
    const permissions = [...$("permissionList").querySelectorAll("[data-permission]")].filter((box) => box.checked).map((box) => box.dataset.permission);
    const unsandboxedBackend = Boolean(
      module
      && module.backend === "sidecar"
      && (module.backend_sandbox_effective ?? module.backend_sandbox) === false
      && permissions.includes("backend")
    );
    // Checking `backend` accepts the unsandboxed warning shown in that
    // permission's description. The API still requires the explicit flag.
    const sandboxAcknowledged = unsandboxedBackend;
    try {
      await api(`/api/v1/nodes/${encodeURIComponent(node)}/modules/${encodeURIComponent(id)}/permissions`, { method: "POST", body: JSON.stringify({ permissions, sandbox_acknowledged: sandboxAcknowledged }) });
      closePermissions();
      await refresh();
      toast("Permissions saved", id, "ok");
    } catch (error) { toast("Could not save permissions", error.message, "bad"); }
  };

  // Native shells own the pull-to-refresh gesture: the dashboard's scroll
  // surface contains cross-origin module frames, so touches that start in a
  // card never reach this document. The shell watches the gesture and renders
  // the indicator; this page only reports whether a refresh is sensible and
  // whether the main scroller is already at the top. Browsers keep their own
  // pull-to-refresh, and the desktop app never sees this bridge.
  function installNativePullRefresh() {
    const native = window.OrqellaNative;
    const coreView = $("coreView");
    if (!coreView || typeof native?.setPullToRefresh !== "function") return;
    const blockers = [
      "onboarding",
      "permissionModal",
      "wakeModal",
      "pickDirModal",
      "mobileMenu",
      "nodeMenu",
    ].map((id) => $(id)).filter(Boolean);
    let scheduled = false;
    let lastState = "";
    const textInputTypes = new Set([
      "text", "search", "email", "url", "tel", "password", "number",
    ]);
    const typedIntoField = () => {
      const active = document.activeElement;
      if (!active || active === document.body) return false;
      if (active.isContentEditable) return true;
      if (active.tagName === "TEXTAREA" || active.tagName === "SELECT") return true;
      return active.tagName === "INPUT"
        && textInputTypes.has(String(active.type || "text").toLowerCase());
    };
    // Module pages are just as refreshable as the home page: the page frame
    // reports its scroll position (daemon src/assets/sdk.js), and the shell
    // reloads whatever surface is active.
    const moduleHost = $("moduleHost");
    const moduleActive = () => Boolean(moduleHost && !moduleHost.hidden);
    const refreshable = () => {
      if (state.overviewEditing || state.app) return false;
      if (!coreView.offsetParent && !moduleActive()) return false;
      if (blockers.some((element) => !element.hidden)) return false;
      return !typedIntoField();
    };
    const sync = () => {
      scheduled = false;
      const allowed = refreshable();
      const atTop = allowed
        && (moduleActive() ? state.moduleAtTop !== false : (coreView.scrollTop || 0) <= 1);
      const key = allowed ? (atTop ? "top" : "scrolled") : "off";
      if (key === lastState) return;
      lastState = key;
      try {
        native.setPullToRefresh({ refreshable: allowed, atTop });
      } catch (_) {}
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(sync);
      } else {
        setTimeout(sync, 16);
      }
    };
    coreView.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("orqella:pull-refresh-sync", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    const observer = new MutationObserver(schedule);
    observer.observe(coreView, {
      childList: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    for (const element of [$("moduleHost"), $("appSurface"), ...blockers]) {
      if (element) observer.observe(element, { attributes: true, attributeFilter: ["hidden"] });
    }
    schedule();
  }

  (async () => {
    if (!(await bootstrapSession())) return showLockedShell();
    window.__orqellaSessionReady = true;
    window.__orqellaCheckSession = checkSessionExpiry;
    $("sessionBanner").hidden = true;
    $("app").hidden = false;
    applyRail();
    installNativePullRefresh();
    window.addEventListener("focus", () => checkSessionExpiry().catch(() => {}));
    await boot();
  })();
})();
