(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
  // Must match package.json. The daemon refuses bundles outside its API range;
  // this is the shell's own half of the same contract.
  const SHELL_VERSION = "0.10.3";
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
    settingsFrames: new Map(),
    readyFrames: new Set(),
    framePorts: new Map(),
    frameMessage: null,
    settingsTab: "general",
    settingsModule: null,
    wake: null,
    railCollapsed: false,
  };

  let settingsRoutingReady = false;
  let restoringSettingsRoute = false;
  let settingsRouteGeneration = 0;
  const settingsRouteKeys = ["settings", "settingsHub", "settingsNode", "settingsMachine", "settingsApp"];
  const browseRouteKeys = ["browse", "browseHub", "browseNode", "browseMachine"];
  const shellRouteKeys = [...settingsRouteKeys, ...browseRouteKeys];

  function machineIdentity(nodeId = state.node) {
    if (nodeId === "local") return state.info?.config?.machine_id;
    const target = state.nodes.find(node => node.id === nodeId);
    return target?.machine_id || target?.id;
  }

  function routedUrl(previous = new URL(location.href)) {
    const url = new URL(previous.href);
    for (const key of shellRouteKeys) url.searchParams.delete(key);
    if (state.view === "settings") {
      url.searchParams.set("settings", state.settingsTab);
      url.searchParams.set("settingsHub", state.info.config.machine_id);
      url.searchParams.set("settingsNode", state.node);
      const machine = machineIdentity();
      if (machine) url.searchParams.set("settingsMachine", machine);
      if (state.settingsTab === "modules" && state.settingsModule) url.searchParams.set("settingsApp", state.settingsModule);
    } else if (state.view === "catalog") {
      url.searchParams.set("browse", "apps");
      url.searchParams.set("browseHub", state.info.config.machine_id);
      url.searchParams.set("browseNode", state.node);
      const machine = machineIdentity();
      if (machine) url.searchParams.set("browseMachine", machine);
    }
    return url;
  }

  function saveViewState() {
    Store.saveViewState(state);
    syncSettingsRoute();
  }

  function syncSettingsRoute(replace = false) {
    if (!settingsRoutingReady || restoringSettingsRoute || state.app ||
        state.view === "settings-unavailable" || state.view === "browse-unavailable") return;
    const current = new URL(location.href);
    const active = state.view === "settings" || state.view === "catalog";
    if (!active && !shellRouteKeys.some(key => current.searchParams.has(key))) return;
    const url = active ? routedUrl(current) : (() => {
      for (const key of shellRouteKeys) current.searchParams.delete(key);
      return current;
    })();
    const entry = { ...history.state, orqellaSettingsRoute: true };
    if (replace || url.href === location.href) history.replaceState(entry, "", url);
    else history.pushState(entry, "", url);
  }

  function routeInventoryError(kind) {
    return Object.assign(new Error(kind === "catalog"
      ? "Could not refresh computers for this Browse apps link. Check your connection, then try again."
      : "Could not refresh computers for this settings link. Check your connection, then try again."),
    { retryable: true });
  }

  function retrySettingsRoute() {
    const url = new URL(location.href);
    if (url.searchParams.has("settings") || url.searchParams.has("browse")) {
      void restoreSettingsRoute(url);
    } else {
      selectView("home");
    }
  }

  async function restoreSettingsRoute(url) {
    const generation = ++settingsRouteGeneration;
    // A new navigation owns the target switch; older in-flight switches must
    // not land after this route resolves or changes its machine.
    cancelSwitch();
    const settingsRequested = url.searchParams.get("settings");
    const browseRequested = url.searchParams.get("browse");
    const legacyCatalog = settingsRequested === "catalog";
    const browseRoute = browseRequested !== null;
    const kind = browseRoute || legacyCatalog ? "catalog" : "settings";
    const requested = kind === "catalog" ? "apps" : settingsRequested;
    const current = () => window.__orqellaSessionReady && location.href === url.href &&
      generation === settingsRouteGeneration;
    try {
      await loadSettings();
      if (!current()) return;
      if (settingsRoutingReady) {
        let freshNodes;
        try {
          freshNodes = await window.OrqellaApi.nodes();
        } catch {
          if (!current()) return;
          throw routeInventoryError(kind);
        }
        if (!current()) return;
        state.nodes = freshNodes;
        renderNodeSelect();
      }
      if (kind === "catalog" && browseRoute && browseRequested !== "apps") {
        throw new Error("This Browse apps link is not available.");
      }
      const prefix = kind === "catalog" && browseRoute ? "browse" : "settings";
      const hub = url.searchParams.get(`${prefix}Hub`);
      const node = url.searchParams.get(`${prefix}Node`) || state.node;
      const machine = url.searchParams.get(`${prefix}Machine`);
      if (hub && hub !== state.info.config.machine_id) {
        throw new Error(kind === "catalog"
          ? "This Browse apps link belongs to another hub."
          : "This settings link belongs to another hub.");
      }
      const target = state.nodes.find(item => item.id === node);
      const identity = machineIdentity(node);
      if (!target || target.access_denied || (machine && machine !== identity)) {
        throw new Error(kind === "catalog"
          ? "The computer in this Browse apps link is unavailable or its identity has changed."
          : "The computer in this settings link is unavailable or its identity has changed.");
      }
      if (node !== state.node) {
        const switched = await switchNode(node);
        if (!current()) return;
        if (!switched) {
          throw new Error(kind === "catalog"
            ? "This computer is offline. Reconnect before opening Browse apps."
            : "This computer is offline. Reconnect before opening its settings.");
        }
      }
      if (!current()) return;
      let app = null;
      if (kind === "settings") {
        app = url.searchParams.get("settingsApp");
        if (app && !state.modules.some(item => item.id === app)) {
          throw new Error("This app is no longer installed on the selected computer.");
        }
      }
      restoringSettingsRoute = true;
      if (kind === "catalog") {
        state.browseRouteError = "";
        state.browseRouteRetry = false;
        selectView("catalog");
        const canonical = routedUrl(new URL(location.href));
        history.replaceState({ ...history.state, orqellaSettingsRoute: true }, "", canonical);
        Settings.focusCatalogPage();
      } else {
        state.settingsRouteError = "";
        state.settingsRouteRetry = false;
        if (app) state.settingsModule = app;
        selectView("settings", Settings.pageForTask(requested));
        Settings.focusPage(requested);
      }
    } catch (error) {
      if (!current()) return;
      if (error.code === "settings_draft") {
        syncSettingsRoute(true);
        return;
      }
      restoringSettingsRoute = true;
      if (kind === "catalog") {
        state.browseRouteError = error.message;
        state.browseRouteRetry = error.retryable === true;
        selectView("browse-unavailable");
      } else {
        state.settingsRouteError = error.message;
        state.settingsRouteRetry = error.retryable === true;
        selectView("settings-unavailable");
      }
    } finally {
      restoringSettingsRoute = false;
    }
  }

  window.addEventListener("popstate", () => {
    // The app controller owns its opaque history marker and private return.
    if (!settingsRoutingReady || state.app || history.state?.orqellaApp) return;
    rememberedNavigationChanged();
    const url = new URL(location.href);
    if (url.searchParams.has("settings") || url.searchParams.has("browse")) {
      void restoreSettingsRoute(url);
    } else if (history.state?.orqellaSettingsRoute || state.view === "settings" ||
        state.view === "settings-unavailable" || state.view === "catalog" || state.view === "browse-unavailable") {
      settingsRouteGeneration++;
      restoringSettingsRoute = true;
      selectView("home");
      restoringSettingsRoute = false;
    }
  });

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
    return ["android", "ios"].includes(window.OrqellaClient?.client);
  }

  function nativeDisconnect() {
    const adapter = window.OrqellaClient;
    return adapter?.disconnect ? async () => {
      await window.OrqellaBuild?.clearSaved?.();
      return adapter.disconnect();
    } : null;
  }

  // Native shells that opt in expose a `keepScreenOn` getter and a
  // `setKeepScreenOn(enabled)` command on the same bridge. Older shells do
  // not, so the dashboard hides the control instead of guessing.
  function nativeKeepScreenOn() {
    const native = window.OrqellaClient;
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
    const native = window.OrqellaClient;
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

  function rememberedNavigationChanged() {
    window.OrqellaRemembered?.abortReads?.("navigation");
    window.dispatchEvent(new Event("orqella:navigation"));
  }

  let fullscreen;
  // app.open uses a permission lease, not the signal that owns fullscreen.
  const fullscreenOwners = new WeakMap();
  async function leaveLauncherFullscreen(frame) {
    const signal = fullscreenOwners.get(frame);
    if (window.OrqellaClient?.appWindows && signal && !signal.aborted) {
      await fullscreen.request({ enabled: false }, { signal });
    }
  }

  document.documentElement.classList.toggle("native-shell", nativeShell());

  const { api, read } = window.OrqellaApi;
  const { bootstrapSession, showLockedShell, checkSessionExpiry, watchDashboard } = window.OrqellaSession({
    $, nativeDisconnect,
  });
  const { restoreHubState, saveSharedDashboards, saveDashboardLayout, loadSharedDashboards,
    saveSharedDashboardOrder, syncDashboard, otherDrafts, pendingSaves } = window.OrqellaPersistence({
    state, $, api, toast, activateDashboard, ensureDashboardPageOrder,
    saveDashboards, savePageOrder, saveViewState,
    onChange() {
      if (!state.app && state.view === "home" && !$("ecosystem")) return render();
      renderNav();
      if (state.app) return;
      if (state.view === "home") Ecosystem.render();
      else if (dashboardIdFromView(state.view)) renderDashboard();
      else if (state.view === "settings" && state.settingsTab === "dashboards") Settings?.renderSettingsDashboards();
    },
  });

  const currentModule = () => state.modules.find((module) => module.id === state.module);
  const currentNode = () => state.nodes.find((node) => node.id === state.node) || state.nodes[0] || { id: "local", name: "local" };
  const moduleKey = (module) => module?.remote_node ? `${module.remote_node}:${module.id}` : module?.id;
  const pageDragHandle = (key) => state.overviewEditing
    ? `<span class="page-drag-handle" data-page-drag="${esc(key)}" aria-hidden="true" title="Drag to reorder">⠿</span>`
    : "";

  const Frames = window.OrqellaFrames;
  let surfaceHost;
  let instanceTabs;
  let targetWithdrawal, createPreferences;
  let microphone;
  const {
    frameKey,
    setFrameNonce,
    frameNonceMatches,
    moduleFrameSrc,
    moduleFrameSandbox,
    moduleUsable,
    cleanModuleInnerPath,
    moduleMessageAllowed,
    configureModuleFrame,
    handleModuleTransport,
    sendContext,
    sendSettingsContext,
    sendThemeContext,
    openApp,
    unloadAppFrame,
    unloadModuleFrame,
    frameTarget,
  } = Frames;

  const Dashboard = window.OrqellaDashboard;
  const moduleIconUrl = module => surfaceHost.moduleIconUrl(module);
  Dashboard.install({
    state, $, esc, selectModule: openCard, saveDashboards, saveSharedDashboards,
    mountCard, wakeCard: node => wakeAndSelect(node, { deferSelection: true }),
    saveSharedDashboardOrder, savePageOrder, savePagePrefs, toast,
    activeDashboard, moduleKey, clampInt, renderNav, dashboardIdFromView, dashboardPageKey, api, refresh,
    moduleUsable, moduleIconUrl,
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
  } = Dashboard;

  const Ecosystem = window.OrqellaEcosystem;
  Ecosystem.install({ $, esc, openModuleOnNode, openCard: locateCard, state, selectView, wakeAndSelect, openPermissions, moduleIconUrl, machineLabel });

  let Settings, loadingSettings;
  const settingsContext = {
    dashboardVersion: SHELL_VERSION, focusAvailable: () => focusInstalled,
    state, $, esc, api, toast, render, renderNav, refresh, selectModule: chooseModule,
    saveViewState, renderDashboard, saveSharedDashboards, saveDashboardLayout, syncDashboard, otherDrafts,
    savePageOrder, dashboardIdFromView, selectDashboard,
    selectView, setPageVisible, dashboardPageKey, newDashboardId,
    defaultDashboardLayout, sendContext, sendSettingsContext, sendThemeContext,
    toggleModule, ensureSelectedSettingsModule,
    nativeDisconnect, nativeKeepScreenOn, nativeBackgroundKeepAlive,
    moduleKey, pageVisible, openPermissions, openCard: locateCard,
    moduleFrameSrc, moduleFrameSandbox, moduleUsable,
    sameModuleDocument: (previous, next) => surfaceHost.sameModuleDocument(previous, next),
  };

  function loadSettings() {
    return loadingSettings ??= Promise.all([
      import("./js/settings.js"), import("./js/fleet.js"),
      import("./js/recipes.js"), import("./js/history.js"), import("./js/approvals.js"),
    ]).then(() => {
      window.OrqellaSettings.install(settingsContext);
      Settings = window.OrqellaSettings;
    });
  }

  async function watchTheme() {
    if (!state.info?.theme_stamp || !state.info.platform?.features?.includes("config.theme.checked")) return;
    const { themeAdmin, themeCatalog } = await import("./js/admin.js");
    state.renderedTheme = themeCatalog(state.info);
    themeAdmin(window.OrqellaApi).watch(() => Settings?.themeBusy ? null : state.renderedTheme, async signal => {
      await loadSettings();
      if (!signal.aborted && !Settings.themeBusy) await Settings.refreshHubTheme(signal);
    });
  }

  const Build = window.OrqellaBuild;
  Build.install({ state, $, esc, toast, currentNode: () => ({ ...currentNode(), name: machineLabel(state.node) }), moduleIconUrl, openConversationPayload,
    moduleKey, selectView, selectModule: chooseModule, selectDashboard, dashboardLabel, saveSharedDashboards,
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

  function revealShell() {
    $("sessionBanner").hidden = true;
    $("app").hidden = false;
  }

  function showStartupError(title, details) {
    if (!window.__orqellaSessionReady) return;
    $("sessionTitle").textContent = title;
    $("sessionBannerText").textContent = details;
    $("sessionBanner").hidden = false;
    $("app").hidden = true;
    $("openLocal").hidden = $("copyUnlock").hidden = $("unlockCommand").hidden = true;
    $("sessionActions").hidden = $("retryUnlock").hidden = false;
    $("retryUnlock").onclick = () => location.reload();
    window.dispatchEvent(new Event("orqella:shell-ready"));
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
        return showStartupError("This shell does not support the daemon API",
          `The hub serves API ${incompatible}; this shell (v${SHELL_VERSION}) requires API ${SHELL_API_MIN}. ` +
          "On the hub, run orqella update check, review the release and run orqella update apply --review <review-id>, then reload.");
      }
      const { inventory, initial, error } = await documents;
      if (error) throw error;
      restoreHubState(createPreferences);
      state.railCollapsed = Store.storage().getItem("orqella.rail.collapsed") === "1";
      applyRail();
      const url = new URL(location.href);
      const requestedModule = url.searchParams.get("module");
      const requestedCard = url.searchParams.get("card");
      const explicitRoute = url.searchParams.has("settings") || url.searchParams.has("browse");
      const resume = state.settingsResume;
      const catalogResume = state.catalogResume;
      delete state.settingsResume;
      delete state.catalogResume;
      if (resume && !requestedModule && !requestedCard && !explicitRoute) {
        url.searchParams.set("settings", resume.page);
        url.searchParams.set("settingsHub", resume.hub);
        url.searchParams.set("settingsNode", resume.node);
        url.searchParams.set("settingsMachine", resume.machine);
        if (resume.app) url.searchParams.set("settingsApp", resume.app);
        history.replaceState(null, "", url);
        Object.assign(state, { node: "local", view: "home", module: null, modulePath: "" });
      }
      if (catalogResume && !requestedModule && !requestedCard && !explicitRoute) {
        url.searchParams.set("browse", "apps");
        url.searchParams.set("browseHub", catalogResume.hub);
        url.searchParams.set("browseNode", catalogResume.node);
        url.searchParams.set("browseMachine", catalogResume.machine);
        history.replaceState(null, "", url);
        Object.assign(state, { node: "local", view: "home", module: null, modulePath: "" });
      }
      const task = url.searchParams.get("settings");
      const browse = url.searchParams.get("browse");
      const routeRequested = url.searchParams.has("settings") || url.searchParams.has("browse");
      if (requestedModule || requestedCard) {
        url.searchParams.delete("module");
        url.searchParams.delete("card");
        history.replaceState(null, "", url);
        Object.assign(state, { node: "local", view: "home", module: null, modulePath: "" });
      }
      await Promise.all([
        loadSharedDashboards({ rerender: false, initial }),
        applyInventory(inventory, inventoryGeneration, true),
      ]);
      if (!window.__orqellaSessionReady) return;
      window.OrqellaSearch.init({ state, toast, machineLabel,
        openModule: (params, signal) => openModuleOnNode(params, signal, { rememberedLaunch: true }),
        openCard: locateCard, selectView,
        browseApps: () => browseApps(),
        selectNode: id => {
          const target = state.nodes.find(node => node.id === id);
          return target?.online === false ? wakeAndSelect(target) : switchNode(id);
        } });
      validateViewState();
      if (state.info?.onboarding?.completed === false) {
        await Promise.all([loadSettings(), import("./js/onboarding.js")]);
        if (!window.__orqellaSessionReady) return;
      }
      // Show navigation only once it can be bound in this same task.
      revealShell();
      if (routeRequested && !requestedModule && !requestedCard && !state.peerEnded) {
        await restoreSettingsRoute(url);
      } else if (requestedCard && !requestedModule) {
        showCard(requestedCard);
      } else if (!requestedModule || !selectModule(requestedModule)) {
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
      settingsRoutingReady = true;
      syncSettingsRoute(true);
      window.dispatchEvent(new Event("orqella:shell-ready"));
      watchDashboard(state.info, pendingSaves);
      if (state.info.platform?.features?.includes("shell.focus")) void discoverFocus();
      void watchTheme().catch(error => toast("Theme refresh unavailable", error.message, "bad"));
    } catch (error) {
      showStartupError("Could not open the dashboard", error.message);
    }
  }

  function readInventory() {
    return Promise.all([fetchModules("local"), window.OrqellaApi.nodes()]);
  }

  function fetchModules(node, signal) {
    return window.OrqellaApi.target(node).modules(signal);
  }

  let inventoryGeneration = 0;
  async function resumePeer(peer) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (!window.__orqellaSessionReady) return;
      $("sessionTitle").textContent = `Waiting for ${peer.name}`;
      $("sessionBannerText").textContent = "The hub is connected. You can keep waiting for this machine or open the hub now.";
      $("copyUnlock").hidden = $("retryUnlock").hidden = true;
      $("sessionActions").hidden = $("openLocal").hidden = false;
      $("openLocal").onclick = () => controller.abort();
      window.dispatchEvent(new Event("orqella:shell-ready"));
    }, 800);
    try {
      return await fetchModules(peer.id, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return null;
      throw error;
    } finally {
      clearTimeout(timer);
      $("openLocal").hidden = true;
      $("openLocal").onclick = null;
    }
  }

  async function applyInventory([local, nodes], generation, starting = false) {
    if (generation !== inventoryGeneration) return false;
    if (!starting && state.node !== "local") {
      const reason = targetWithdrawal(nodes, state.node);
      if (reason) {
        state.nodes = nodes;
        peerEnded(state.node, reason);
        return false;
      }
      // Reloading other data while a peer is offline must not discard edits.
      if (!nodes.some(n => n.id === state.node && n.online)) return false;
    }
    const selected = nodes.find(n => n.id === state.node && n.online);
    let node = selected?.id ?? "local";
    let modules = local;
    let modulesError = null;
    try {
      if (node !== "local") {
        modules = starting ? await resumePeer(selected) : await fetchModules(node);
        if (!modules) {
          node = "local";
          modules = local;
        }
      }
    } catch (error) {
      modules = [];
      modulesError = error.message;
    }
    if (generation !== inventoryGeneration || !window.__orqellaSessionReady) return false;
    // Never replay a saved peer URL (including its private path) on the hub.
    if (state.node !== node) {
      if (state.view.startsWith("module:") || state.view === "module-return" ||
          state.view === "app-return" || state.app) state.view = "home";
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
    rememberedNavigationChanged();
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

  function peerEnded(id, reason) {
    if (id === "local" || state.node !== id || !window.__orqellaSessionReady) return;
    rememberedNavigationChanged();
    inventoryGeneration++;
    if (permissionSheet?.target === id) closePermissions();
    if (state.wake) void finishWake(false, "Machine access ended.");
    const name = machineLabel(id);
    state.nodes = reason === "removed" ? state.nodes.filter(n => n.id !== id)
      : state.nodes.map(n => n.id === id ? { ...n, online: false, access_denied: true } : n);
    Object.assign(state, {
      node: "local", modules: state.localModules, modulesError: null, jobs: [], jobsUpdatedAt: null,
      returnLauncher: null, peerEnded: { name, reason },
    });
    Store.storage().setItem("orqella.node", "local");
    if (!state.app && dashboardIdFromView(state.view)) {
      render();
      saveViewState();
      return;
    }
    selectView("peer-ended");
  }

  let pollingNodes = false;
  async function refreshNodes() {
    if (document.hidden || pollingNodes || state.wake || pendingSwitch) return;
    pollingNodes = true;
    const generation = inventoryGeneration;
    try {
      const nodes = await window.OrqellaApi.nodes();
      if (state.wake || pendingSwitch || generation !== inventoryGeneration) return;
      const previous = state.nodes;
      state.nodes = nodes;
      renderNodeSelect();
      const reason = targetWithdrawal(nodes, state.node);
      if (reason) {
        peerEnded(state.node, reason);
      } else {
        const purged = Settings?.reconcileOwner?.();
        if (purged && (state.view === "settings" || state.view === "catalog")) {
          if (state.view === "settings") {
            state.settingsRouteError = "The computer in this settings link is unavailable or its identity has changed.";
            state.settingsRouteRetry = false;
            selectView("settings-unavailable");
          } else {
            state.browseRouteError = "The computer in this Browse apps link is unavailable or its identity has changed.";
            state.browseRouteRetry = false;
            selectView("browse-unavailable");
          }
          return;
        }
        if (state.view === "home" && !state.app) {
          Ecosystem.nodesChanged(previous);
        }
        if (!state.app && dashboardIdFromView(state.view)) Dashboard.nodesChanged(previous);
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
    Store.storage().setItem("orqella.rail.collapsed", state.railCollapsed ? "1" : "0");
    applyRail();
  }

  function setMobileMenu(open) {
    const menu = $("mobileMenu");
    const trigger = $("mobileMenuButton");
    const returnFocus = !open && menu.contains(document.activeElement);
    menu.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (returnFocus) trigger.focus({ preventScroll: true });
    if (open) menu.querySelector(".nav-item")?.focus();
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
      ...(canFocus() ? [["focus", "◎", "Open in Focus", false]] : []),
      ...(canAddPage() ? [["home-screen", "⊞", "Add to Home Screen", false]] : []),
      ...(state.module && !state.app ? [["edit-current", "✎", `Edit ${currentModule()?.name || "module"} with AI`, false]] : []),
      ["search", "⌕", "Search", false],
      ["build", "✦", Build.returning() ? "Back to build" : "Build", state.view === "build" && !state.app],
      ["settings", "⌘", "Settings", state.view === "settings" && !state.app],
    ].map(([view, glyph, label, active]) =>
      navItem(`data-mobile-view="${view}" title="${esc(label)}"`, glyph, label, active)
    ).join("");

    const html = `<div class="mobile-menu-section"><p class="mobile-menu-heading">Pages</p>${pages}</div><div class="mobile-menu-section"><p class="mobile-menu-heading">Dashboard</p>${utility}</div>`;
    if (html !== mobileMenuSignature) {
      const focused = menu.contains(document.activeElement) ? document.activeElement.dataset : null;
      mobileMenuSignature = html;
      menu.innerHTML = html;
      bindPageReorder(menu);
      if (!menu.hidden && (focused || document.activeElement === $("mobileMenuButton"))) {
        const items = [...menu.querySelectorAll(".nav-item")];
        const match = focused && items.find(item => focused.pageKey ?
          item.dataset.pageKey === focused.pageKey : item.dataset.mobileView === focused.mobileView);
        (match || items[0])?.focus();
      }
      menu.querySelectorAll("[data-mobile-view]").forEach((button) => {
        button.onclick = () => {
          setMobileMenu(false);
          if (button.dataset.mobileView === "search") return $("searchButton").click();
          if (button.dataset.mobileView === "focus") return openFocus();
          if (button.dataset.mobileView === "home-screen") return addPage();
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
          chooseModule(button.dataset.mobileModule);
        };
      });
    }
  }

  function releaseInactiveViews() {
    const core = $("corePage");
    const settingsActive = !state.app && state.view === "settings";
    const catalogActive = !state.app && state.view === "catalog";
    $("settingsView").hidden = !settingsActive;
    $("catalogView").hidden = !catalogActive;
    core.hidden = !state.app && (state.view === "settings" || state.view === "catalog");
    if (state.app || state.view !== "home") Ecosystem.unmount();
    if (state.app || !dashboardIdFromView(state.view)) Dashboard.unmount();
    Settings?.reconcileOwner();
    if (state.app || state.view !== "build") Build.unmount();
    // Cards are retired; retained settings/catalog documents explicitly pause access.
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
        $("corePage").innerHTML = `<div class="empty"><h2>Module origin unavailable</h2><p>This client requires an isolated module origin. Enable module origins and reload.</p></div>`;
        return;
      }
      if (module && module.has_page) {
        const frame = $("moduleFrame");
        const key = moduleKey(module);
        const path = state.modulePath || "";
        const suffix = path.startsWith("/") ? path.slice(1) : path;
        const moduleFrameKey = `${key}|${suffix}`;
        if (frame.dataset.module !== moduleFrameKey || !frame.dataset.frameNonce) {
          frame.dataset.module = moduleFrameKey;
          frame.title = module.name;
          state.moduleAtTop = true;
          const nonce = setFrameNonce(frame, "page", state.module);
          configureModuleFrame(frame, module);
          frame.src = moduleFrameSrc(module, "page", path, nonce);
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

  let focusInstalled = false;
  async function discoverFocus() {
    try {
      const registry = await read("/api/v1/shell/products");
      const client = window.OrqellaClient || { client: "browser" };
      if (registry.hub !== state.info.config.machine_id || !window.__orqellaSessionReady) return;
      focusInstalled = registry.products.filter(item => {
        const release = item.releases[0];
        return !item.revoked && (registry.overrides || item.key === registry.default) &&
          release?.approved && release.compatible && release.product.id === "io.orqella.focus" &&
          release.product.clients.includes(client.client) &&
          (!client.sharedOrigin || release.connect_attested);
      }).length === 1;
      if (focusInstalled) renderNav();
    } catch { /* Optional product. The chooser rechecks before opening. */ }
  }
  function canFocus() {
    const module = currentModule();
    return focusInstalled && !state.app && module?.enabled && module.has_page &&
      state.view === `module:${module.id}` && !pendingSwitch;
  }
  function openFocus() {
    if (!canFocus()) return;
    const focusNode = instanceTabs?.activeNode() || state.node;
    const query = new URLSearchParams({ focus: state.module, focusNode, focusHub: state.info.config.machine_id });
    if (pendingSaves()) return toast("Save pending", "Finish saving before opening Focus.", "bad");
    if (!window.confirm("Open this page in Orqella Focus? Unsaved work and application windows may be lost.")) return;
    const path = `/?${query}`;
    location.assign(window.OrqellaClient?.documentUrl?.(path) ?? path);
  }

  function canAddPage() {
    if (state.app || typeof window.OrqellaClient?.resolveApp !== "function" ||
        typeof window.OrqellaClient.openApp !== "function") return false;
    const dashboard = dashboardIdFromView(state.view);
    if (dashboard) return state.info?.platform?.features?.includes("dashboards.home") &&
      state.dashboards.some(d => d.id === dashboard);
    const module = currentModule();
    return module?.enabled && module.has_page && state.view === `module:${module.id}` &&
      state.info?.platform?.features?.includes("modules.home");
  }

  async function addPage() {
    if (!canAddPage()) return;
    const dashboard = dashboardIdFromView(state.view);
    if (dashboard && pendingSaves()) return toast("Save pending", "Finish saving this dashboard first.", "bad");
    try {
      const { node, module, view } = state;
      const machine = state.info.config.machine_id;
      const current = () => state.view === view && state.node === node && state.module === module &&
        state.info?.config?.machine_id === machine && canAddPage();
      const access = body => window.OrqellaApi.request(dashboard ? "/api/v1/dashboards/access" : "/api/v1/pages/access",
        { method: "POST", body, signal: AbortSignal.timeout(15000) });
      let mount = module;
      let grant;
      if (dashboard) {
        const review = await access({ machine, dashboard, review: true });
        if (!current() || pendingSaves()) return;
        if (!review.cards?.length || review.approved?.length !== review.cards.length ||
            !review.approved.every(id => /^[a-f0-9]{64}$/.test(id))) throw new Error();
        const cards = review.cards.map(c => `${c.key} — ${c.permissions.join(", ") || "no permissions"}`).join("\n");
        const note = review.limited ? "\nUnavailable cards are excluded." : "";
        if (!window.confirm(`Add “${review.title}” to your Home Screen?\n\nThese cards and their pages use their existing permissions:\n${cards}\n\nSaved layout changes appear automatically. New cards need approval.${note}`)) return;
        grant = await access({ machine, dashboard, approved: review.approved });
        if (grant.title !== review.title || grant.cards.length !== review.cards.length ||
            grant.approved.join(",") !== review.approved.join(",")) throw new Error();
        mount = `dashboard:${dashboard}:${review.approved.join(",")}`;
      } else if (currentModule()?.instances?.navigation === 1 && state.info.platform.features.includes("instances.home")) {
        const choice = await surfaceHost.reviewInstances(window.OrqellaApi.request, { machine, node, module }, AbortSignal.timeout(300000));
        if (!choice || !current()) return;
        if (choice === "single") grant = await access({ machine, node, module });
        else ({ grant, mount } = choice);
      } else grant = await access({ machine, node, module });
      if (!current()) return;
      const host = new URL(grant.origin).hostname;
      if (grant.origin !== `http://${host}` || !/^[a-f0-9]{48}\.pages\.orqella\.invalid$/.test(host) ||
          !/^[a-f0-9]{32}$/.test(grant.code)) throw new Error();
      const grouped = mount.startsWith("instances:");
      const base = await window.OrqellaClient.resolveApp({ host, node: dashboard || grouped ? "local" : node, mount }, AbortSignal.timeout(10000));
      if (!current()) return;
      if (!await window.OrqellaClient.openApp({ title: grouped ? currentModule().name : dashboard ? grant.title : `${grant.title} · ${node}`,
        url: `${base}/?__orqella_access=${grant.code}` })) throw new Error();
    } catch {
      toast("Could not open the Home Screen preview", dashboard
        ? "Save the dashboard with at least one available card, then try again."
        : "Check the machine and reopen the module.", "error");
    }
  }

  function machineLabel(id) {
    const node = state.nodes.find(item => item.id === id);
    if (!node?.name) return id;
    return state.nodes.some(other => other.id !== id && other.name === node.name)
      ? `${node.name} (${node.machine_id || node.id})` : node.name;
  }

  function updateTitle(tabNode) {
    const page = state.view.startsWith("module:") && currentModule();
    const board = state.dashboards.find(d => dashboardView(d.id) === state.view);
    const node = state.app?.node || (page ? tabNode || state.node : board || state.view === "home" ? "local" : state.node);
    const task = state.app?.title || page?.name || board?.name ||
      ({ home: "Home", settings: "Hub settings", catalog: "Browse apps", build: "Build" })[state.view] || "Orqella";
    document.title = `${task} · ${machineLabel(node)}${node === "local" ? "" : ` via ${machineLabel("local")}`}`;
  }

  function renderNav() {
    updateTitle(instanceTabs?.activeNode());
    $("focusModule").hidden = !canFocus();
    $("focusModule").onclick = openFocus;
    const homeScreen = $("homeScreenModule");
    homeScreen.hidden = !canAddPage();
    homeScreen.onclick = addPage;
    const edit = $("editCurrentModule");
    edit.hidden = !state.module || Boolean(state.app) || state.view !== `module:${state.module}`;
    edit.title = `Edit ${currentModule()?.name || "module"} with AI`;
    edit.onclick = () => Build.edit(state.module);
    Build.updateReturnLink();
    const nav = $("moduleNav");
    const items = orderedPageEntries().map((entry) => {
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
        button.addEventListener("click", () => chooseModule(button.dataset.module));
      });
    }
    document.querySelectorAll("[data-view]").forEach((button) => {
      if (button.classList.contains("nav-item")) {
        button.classList.toggle("active", button.dataset.view === state.view && !state.app);
      }
      button.onclick = event => {
        event.preventDefault();
        selectView(button.dataset.view);
      };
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
      const action = node.access_denied ? "access denied" : node.wake ? "offline · select to wake" : "offline · retry";
      const stateLabel = node.online ? "" : `<span class="machine-state">${action}${checked ? ` · ${esc(checked)}` : ""}</span>`;
      const title = `${node.name} (${node.machine_id || node.id})${checked ? ` · checked ${checked}` : ""}`;
      return `<button type="button" class="machine-menu-item" role="option" aria-selected="${selected}" data-node-id="${esc(node.id)}" title="${esc(title)}"><span class="status-dot ${node.online ? "online" : ""}"></span><span class="machine-name">${esc(machineLabel(node.id))}</span>${stateLabel}</button>`;
    }).join("");
    const signature = `${items}\u0000${selectedId}\u0000${Boolean(state.wake)}`;
    if (signature !== nodeMenuSignature) {
      nodeMenuSignature = signature;
      menu.innerHTML = items;
    }
    button.disabled = Boolean(state.wake);
    $("railNode").textContent = machineLabel(selectedId);
    const active = state.nodes.find((node) => node.id === state.node);
    $("railStatus").className = `status-dot ${active?.online ? "online" : ""}`;
    button.setAttribute("aria-label", `Switch machine (current: ${machineLabel(selectedId)})`);
  }

  function selectView(view, settingsTab) {
    if (!restoringSettingsRoute) settingsRouteGeneration++;
    rememberedNavigationChanged();
    cancelSwitch();
    $("cardReturn").hidden = true;
    microphone?.cancelAll();
    const dashboardId = dashboardIdFromView(view);
    if (dashboardId) {
      if (!state.dashboards.some((dashboard) => dashboard.id === dashboardId)) {
        view = "home";
      } else {
        activateDashboard(dashboardId);
        window.OrqellaSearch.record("dashboard", dashboardId, "local");
      }
    }
    state.view = view;
    state.app = null;
    state.module = null;
    state.modulePath = "";
    state.overviewEditing = false;
    if (view === "settings") state.settingsTab = settingsTab ||
      (window.matchMedia("(max-width: 680px)").matches ? "index" : "general");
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

  // Only an explicit selection can wake a machine. A CLI link is local.
  async function locateCard(node, id) {
    const target = state.nodes.find(n => n.id === node);
    if (!target || target.access_denied) throw new Error("Card access unavailable.");
    if (target.online === false) {
      if (!target.wake || !await wakeAndSelect(target)) return;
    } else if (!await switchNode(node)) return;
    if (state.node === node && window.__orqellaSessionReady) showCard(id);
  }

  function showCard(id) {
    const module = state.modules.find(m => m.id === id);
    if (!module || !module.enabled || !module.has_overview || !moduleUsable(module)) {
      state.settingsModule = module?.id;
      selectView("settings", "modules");
      toast("Card unavailable", "Check installation and access on the selected computer.", "bad");
      return;
    }
    const key = moduleKey(module);
    const board = state.dashboards.find(d => d.visible?.[key] ??
      (!module.remote_node && d.defaultVisible === true && module.overview_default !== false));
    if (!board) {
      if (state.dashboards.length) {
        selectDashboard(activeDashboard().id);
        setOverviewEditing(true);
        toast(`Add ${module.name}`, "Choose the card in this board’s editor or edit another board.");
      } else {
        selectView("settings", "dashboards");
        toast(`Add ${module.name}`, "Create a board, then choose Edit → Cards.");
      }
      return;
    }
    selectDashboard(board.id);
    const card = [...$("coreView").querySelectorAll("[data-overview-card]")].find(el => el.dataset.overviewCard === key);
    if (card) {
      card.tabIndex = -1;
      card.focus();
      card.scrollIntoView({ block: "nearest" });
    }
  }

  // Only use from dashboard controls. Restores and requests from a module
  // must not silently acquire a user's intent to wake another machine.
  function chooseModule(id) {
    const target = state.nodes.find(entry => entry.id === state.node);
    if (target?.online !== false) return selectModule(id);
    return openModuleOnNode({ node: target.id, module: id, wake: true }).catch(error => {
      toast("Could not open module", error.message, "bad");
      return false;
    });
  }

  function selectModule(id, path = "") {
    cancelSwitch();
    microphone?.cancelAll();
    state.overviewEditing = false;
    const module = state.modules.find((entry) => entry.id === id);
    if (module?.has_overview && !module.has_page && !path) {
      showCard(id);
      return true;
    }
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
    $("cardReturn").hidden = true;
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
      const nodes = await window.OrqellaApi.target(nodeId).probe(signal);
      if (signal?.aborted) return;
      state.nodes = nodes;
    } catch (error) {
      if (!signal?.aborted) toast("Could not check machine", error.message, "bad");
      return;
    }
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
  async function switchNode(nodeId, requiredPage = "", caller, reload = false, expected) {
    caller?.throwIfAborted();
    rememberedNavigationChanged();
    cancelSwitch();
    if (!reload && state.node === nodeId && !state.modulesError &&
        (!requiredPage || state.modules.some(m => m.id === requiredPage && m.enabled && m.has_page))) return true;
    if (nodeId !== "local" && !state.nodes.some(n => n.id === nodeId && n.online)) return false;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    caller?.addEventListener("abort", cancel, { once: true });
    pendingSwitch = controller;
    $("nodeButton").setAttribute("aria-busy", "true");
    try {
      const modules = await fetchModules(nodeId, controller.signal);
      if (controller.signal.aborted) return false;
      if (requiredPage && !modules.some(m => m.id === requiredPage && m.enabled && m.has_page &&
          (!expected || surfaceHost.matchesInstance(m, expected)))) {
        throw new Error("This app isn't available on the selected machine.");
      }
      if (Settings && !Settings.confirmTargetChange(nodeId)) {
        throw Object.assign(new Error("Machine switch cancelled. Your Settings drafts are unchanged."), { code: "settings_draft" });
      }
      inventoryGeneration++;
      microphone?.cancelAll();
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
      caller?.removeEventListener("abort", cancel);
      if (pendingSwitch === controller) {
        pendingSwitch = null;
        $("nodeButton").removeAttribute("aria-busy");
      }
    }
  }

  function returnFromApp(previous) {
    if (previous.node !== state.node) return selectView("home");
    if (!previous.view.startsWith("module:")) return selectView(previous.view, previous.settingsTab);
    state.returnLauncher = { node: previous.node, id: previous.module };
    selectView("app-return");
  }

  async function openModuleViewer(payload, signal) {
    if (!payload?.module) return false;
    if (payload.path && !cleanModuleInnerPath(payload.path)) throw new Error("Invalid module path");
    if (payload.node && payload.node !== state.node && !(await switchNode(payload.node, payload.module, signal))) {
      toast("Machine unavailable", `${payload.node} is offline.`, "bad");
      return false;
    }
    return selectModule(payload.module, payload.path || "");
  }

  async function openConversationPayload(open, signal, frame) {
    signal.throwIfAborted();
    if (!open) return false;
    if (open.external && open.url) {
      await openExternalUrl(open.url, signal, frame);
      return true;
    }
    if (open.module) {
      return openModuleViewer(open, signal);
    }
    if (open.app) {
      // The app grant scopes the remote destination. Keep the invoking
      // machine selected so Back returns to its own Build or launcher.
      await leaveLauncherFullscreen(frame);
      await openApp(open.app, { caller: signal });
      return true;
    }
    return false;
  }

  let pickDirRequest = null;
  let pickerGeneration = 0;
  async function directoryPicker(target, nonce, params, generation, signal) {
    const { frame, surface, id } = target;
    const { node, verify } = params;
    const owner = state.node;
    const key = frameKey(surface, id);
    const channel = state.framePorts.get(key);
    const current = () => !signal.aborted && !pendingSwitch && (surface === "overview"
      ? frame.isConnected && frame.closest("[data-overview-card]")?.dataset.overviewCard === id
      : state.node === owner && channel && state.framePorts.get(key) === channel && frameNonceMatches(frame, surface, id, nonce));
    const machine = state.nodes.find(entry => entry.id === node);
    if (!machine) throw new Error("Unknown machine.");
    if (generation !== pickerGeneration || !current()) return { cancelled: true };
    const result = await new Promise(resolve => {
      if (pickDirRequest) finishDirectoryPicker({ cancelled: true });
      const cancel = () => finishDirectoryPicker({ cancelled: true });
      signal.addEventListener("abort", cancel, { once: true });
      pickDirRequest = { resolve(value) {
        signal.removeEventListener("abort", cancel);
        resolve(value);
      }, node, id, surface, verify, current };
      $("pickDirMachine").textContent = `Folder · ${machine.name || node} (${node})`;
      $("pickDirTitle").textContent = typeof params.title === "string" && params.title || "Choose a folder";
      $("pickDirModal").hidden = false;
      loadPickerDirectory(params.start || "", true);
    });
    return current() ? result : { cancelled: true };
  }

  state.releasePicker = (surface, id) => {
    if (pickDirRequest?.surface === surface && pickDirRequest.id === id) {
      finishDirectoryPicker({ cancelled: true });
    }
  };

  async function loadPickerDirectory(path, alreadyVerified = false) {
    const request = pickDirRequest;
    if (!request) return;
    const { node } = request;
    request.load?.abort();
    const load = request.load = new AbortController();
    request.path = request.parent = null;
    $("pickDirChoose").disabled = $("pickDirUp").disabled = true;
    $("pickDirPath").textContent = "…";
    $("pickDirList").innerHTML = `<p class="small muted">Loading…</p>`;
    try {
      if (!alreadyVerified) await request.verify(load.signal);
      if (load.signal.aborted) return;
      if (!request.current()) return finishDirectoryPicker({ cancelled: true });
      const query = new URLSearchParams();
      if (path) query.set("path", path);
      const endpoint = node === "local"
        ? `/api/v1/fs/dirs?${query}`
        : `/api/v1/nodes/${encodeURIComponent(node)}/fs/dirs?${query}`;
      const result = await read(endpoint, { signal: load.signal });
      if (load.signal.aborted) return;
      request.path = result.path;
      request.parent = result.parent;
      $("pickDirChoose").disabled = !result.path;
      $("pickDirPath").textContent = result.path;
      $("pickDirList").innerHTML = result.entries?.length
        ? result.entries.map((entry) => `<button type="button" class="pick-dir-row" data-path="${esc(entry.path)}">${esc(entry.name)}</button>`).join("")
        : `<p class="small muted">No folders here.</p>`;
      $("pickDirList").querySelectorAll("[data-path]").forEach((button) => {
        button.onclick = () => loadPickerDirectory(button.dataset.path);
      });
      $("pickDirUp").disabled = !result.parent;
    } catch (error) {
      if (!load.signal.aborted) $("pickDirList").innerHTML = `<p class="small bad">${esc(error.message)}</p>`;
    }
  }

  function finishDirectoryPicker(result) {
    $("pickDirModal").hidden = true;
    if (pickDirRequest) {
      pickDirRequest.load?.abort();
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

  async function openModuleOnNode(params, signal = new AbortController().signal, { rememberedLaunch = false } = {}) {
    const moduleId = typeof params.module === "string" ? params.module : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(moduleId)) {
      throw new Error("invalid module id");
    }
    const node = params.node;
    const path = typeof params.path === "string" ? params.path : "";
    const wake = params.wake === true;
    if (path && !cleanModuleInnerPath(path)) {
      throw new Error("invalid module path");
    }
    // The public host has already translated peer-relative destinations.
    let target = state.nodes.find((entry) => entry.id === node);
    if (target?.online === false && !wake) target = await probeNode(node, signal);
    signal.throwIfAborted();
    if (!target || target.access_denied) throw new Error("Select an available machine manually.");
    let woke = params.woke === true;
    if (target.online === false) {
      if (!wake) throw new Error("machine unavailable");
      woke = await wakeAndSelect(target, { signal, deferSelection: true });
      if (!woke) throw new Error("machine did not come online");
    }
    if (!(await switchNode(node, moduleId, signal, woke || !!params.expected, params.expected))) {
      throw new Error("machine unavailable");
    }
    signal.throwIfAborted();
    const module = state.modules.find((entry) => entry.id === moduleId);
    if (!module) throw new Error("module is not installed on this machine");
    if (!module.has_page) throw new Error("this module only provides an overview card");
    if (!module.enabled) throw new Error("module is disabled");
    if (rememberedLaunch && node === "local" && state.node === "local" && !woke && (!path || path === "/") &&
        !module.remote_node && window.OrqellaRemembered?.localEligible(state)) {
      const remembered = await window.OrqellaRemembered.openLocalModule({ state, module, signal });
      if (remembered.handled) {
        return { ok: true, module: moduleId, node, path, woke, native: true, rememberedState: remembered.state };
      }
    }
    if (!selectModule(moduleId, path)) throw new Error("could not open the module page");
    return { ok: true, module: moduleId, node, path, woke };
  }

  let pendingLink;
  function openExternalUrl(value, signal, frame) {
    return surfaceHost.openExternal(value, { signal, frame, offer(prompt) {
      if (pendingLink) throw new Error("Dismiss the previous external link first.");
      pendingLink = prompt;
      const previous = frame || document.activeElement;
      const notice = document.createElement("div");
      notice.className = "toast stack external-link";
      notice.innerHTML = `<b>External link · ${esc(prompt.host)}</b><span hidden>Could not open the link. Check your browser settings.</span>
        <div class="row"><button type="button" class="button small-button">Open</button>
        <button type="button" class="button ghost small-button">Dismiss</button></div>`;
      const [open, dismiss] = notice.querySelectorAll("button");
      open.onclick = () => { if (!prompt.open()) notice.querySelector("span").hidden = false; };
      dismiss.onclick = prompt.dismiss;
      notice.onkeydown = event => { if (event.key === "Escape") prompt.dismiss(); };
      $("toasts").append(notice);
      return () => {
        pendingLink = null;
        const restore = notice.contains(document.activeElement);
        notice.remove();
        if (restore && !signal.aborted && previous?.isConnected) previous.focus({ preventScroll: true });
      };
    } });
  }

  function openCard(module, path = "", signal) {
    return openCardPage({ node: module.remote_node || "local", module: module.id, path }, signal);
  }

  async function openCardPage(link, signal) {
    const dashboard = dashboardIdFromView(state.view);
    const scroll = $("coreView").scrollTop;
    const result = await openModuleOnNode(link, signal);
    if (dashboard && result.ok) {
      const back = $("cardReturn");
      back.hidden = false;
      back.textContent = `‹ ${state.dashboards.find(item => item.id === dashboard)?.name || "Dashboard"}`;
      back.onclick = () => {
        selectDashboard(dashboard);
        $("coreView").scrollTop = scroll;
      };
    }
    return result;
  }

  // The kit owns the nonce, grant lease, broker and permission monitor for
  // each overview. Never dispatch these frames through the selected page.
  function mountCard(container, node, module, id, onEvent) {
    const target = { surface: "overview", id };
    const view = window.OrqellaApi.mountCard(surfaceHost, container, {
      node, module, microphone, theme: Frames.currentTheme(), onEvent,
      handlers: frameHandlers(target, module, () => target.frame?.isConnected, surfaceHost.createDownload()),
    });
    target.frame = view.frame;
    return view;
  }

  async function handleFrameRequest(target, message, signal) {
    if (message.type !== "orqella:request") return;
    if (!frameNonceMatches(target.frame, target.surface, target.id, message.nonce)
      || !state.readyFrames.has(frameKey(target.surface, target.id))) return;
    const module = Frames.frameModule(target.surface, target.id);
    const owner = module?.remote_node || "local";
    if (!module || owner !== state.node || pendingSwitch) throw new Error("Machine unavailable.");
    const current = () => !signal.aborted && !pendingSwitch && state.node === owner &&
      frameNonceMatches(target.frame, target.surface, target.id, message.nonce);
    const generation = message.method === "system.pick_directory" ? ++pickerGeneration : null;
    const download = message.method === "download.prepare" && surfaceHost.createDownload();
    return surfaceHost.dispatchModuleRequest({
      target: window.OrqellaApi.target(owner), module, request: message, signal, microphone,
      handlers: frameHandlers(target, module, current, download, message.nonce, generation),
    });
  }

  const instanceHosts = new WeakMap();
  function frameHandlers(target, module, current, download, nonce, generation) {
    const card = target.surface === "overview";
    let instances;
    if (target.surface === "page" && module.instances?.navigation === 1 && state.info?.platform?.features?.includes("modules.instances")) {
      instances = instanceHosts.get(target.frame);
      if (!instances) {
        instances = surfaceHost.createInstanceHost(window.OrqellaApi.request, (link, { signal }) => openModuleOnNode(link, signal));
        instanceHosts.set(target.frame, instances);
      }
    }
    return {
        instances,
        "system.pick_directory": (params, { signal }) => directoryPicker(target, nonce, params, generation ?? ++pickerGeneration, signal),
        "module.open": (params, { signal }) => card ? openCard(module, params.path, signal) : openModulePath(target.id, params),
        "modules.open": (params, { signal }) => card ? openCardPage(params, signal) : openModuleOnNode(params, signal),
        "modules.wake": ({ node, start }, { signal }) => {
          const destination = state.nodes.find(item => item.id === node);
          if (!destination?.wake) throw new Error("Select the destination machine manually.");
          return wakeAndSelect(destination, { start, signal, deferSelection: true });
        },
        "shell.fullscreen": (params, caller) => {
          fullscreenOwners.set(target.frame, caller.documentSignal);
          return fullscreen.request(params, caller);
        },
        "external.open": ({ url }, { signal }) => openExternalUrl(url, signal, target.frame),
        download: download ? (file, caller) => current() && download(file, caller) : undefined,
        "app.open": async (result, { signal }) => {
          await leaveLauncherFullscreen(target.frame);
          if (!current()) throw new Error("The launcher is no longer active.");
          const view = state.view;
          return openApp(result, {
            caller: signal,
            retry: () => card || !module.has_page ? selectView(view) : chooseModule(module.id),
          });
        },
        "hook.open": (payload, { signal }) => current() && (card && payload.module
          ? openCardPage({ ...payload, node: payload.node || module.remote_node || "local" }, signal)
          : openConversationPayload(payload, signal, target.frame)),
    };
  }

  state.frameMessage = (frame, surface, id, message, signal) =>
    handleFrameRequest({ frame, surface, id }, message, signal);

  $("closePickDir").onclick = () => finishDirectoryPicker({ cancelled: true });
  $("pickDirCancel").onclick = () => finishDirectoryPicker({ cancelled: true });
  $("pickDirUp").onclick = () => {
    if (pickDirRequest?.parent) loadPickerDirectory(pickDirRequest.parent);
  };
  $("pickDirChoose").onclick = () => {
    if (pickDirRequest?.path) finishDirectoryPicker({ path: pickDirRequest.path });
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("pickDirModal").hidden) {
      finishDirectoryPicker({ cancelled: true });
    }
  });

  window.addEventListener("message", (event) => {
    const target = frameTarget(event.source);
    if (!target) return;
    const module = Frames.frameModule(target.surface, target.id);
    if (!module) return;
    // Module frames are either opaque sandbox origins (legacy path) or the
    // isolated origin assigned to that module. Never trust a navigated frame.
    if (!moduleMessageAllowed(module, event.origin, target.nonce)) return;
    const message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "orqella:instance-tabs" && target.surface === "page") {
      const channel = state.framePorts.get(frameKey("page", target.id));
      if (!channel || channel.nonce !== message.nonce || !event.ports[0] ||
          !frameNonceMatches(target.frame, "page", target.id, message.nonce) ||
          module.instances?.navigation !== 1 || !state.info?.platform?.features?.includes("modules.instances")) return;
      instanceTabs.attach({
        updateTitle, machineName: machineLabel,
        frame: target.frame, channel, port: event.ports[0], host: surfaceHost,
        source: () => Frames.frameModule("page", target.id),
        node: id => state.nodes.find(item => item.id === id && item.online !== false),
        theme: Frames.currentTheme, toast, openExternalUrl,
        current: () => !pendingSwitch && state.node === (module.remote_node || "local") &&
          frameNonceMatches(target.frame, "page", target.id, message.nonce),
      });
      return;
    }
    if (message.type === "orqella:module-bootstrap" || message.type === "orqella:module-broker" ||
        message.type === "orqella:module-bootstrap-error") {
      handleModuleTransport(target, message, event.ports?.[0]);
      return;
    }
    if (message.type === "orqella:frame-height") {
      if (target.surface !== "settings") return;
      const frame = state.settingsFrames.get(target.id);
      const height = surfaceHost.settingsHeight(message, target.nonce);
      if (!frame || height === null) return;
      frame.style.height = `${height}px`;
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
        state.moduleAtTop = true;
        document.dispatchEvent(new Event("orqella:pull-refresh-sync"));
      }
      const key = frameKey(target.surface, target.id);
      // A new document must get a new private context port. Reusing a port
      // from the previous document silently loses host API responses.
      const existing = state.framePorts?.get(key);
      if (existing && message.documentId && target.frame.dataset.documentId === message.documentId) return;
      target.frame.dataset.documentId = message.documentId || "";
      if (existing) {
        state.releasePicker(target.surface, target.id);
        existing.close();
        state.framePorts?.delete(key);
      }
      state.readyFrames.add(key);
      if (target.surface === "settings") sendSettingsContext(target.id);
      else sendContext();
    }
  });

  async function browseApps(query = "") {
    try {
      await loadSettings();
      if (!window.__orqellaSessionReady) return;
      Settings.openModuleIndex(query, !!query);
    } catch (error) {
      toast("Could not open Browse apps", error.message, "bad");
    }
  }

  $("coreView").addEventListener("click", (event) => {
    const browse = event.target.closest("[data-browse-apps]");
    if (browse) void browseApps(browse.dataset.browseApps || "");
    if (event.target.closest("[data-setup-agent]")) selectView("settings", "agents");
  });

  async function applyNodeSelection(nodeId, reload = false) {
    settingsRouteGeneration++;
    const previousModule = currentModule();
    const preserveBuild = state.view === "build" && !state.app;
    const preserveCatalog = state.view === "catalog" && !state.app;
    const settingsTab = state.view === "settings" && !state.app ? state.settingsTab : null;
    const preserveModule = state.view.startsWith("module:") && !state.app && previousModule;
    try {
      if (!await switchNode(nodeId, "", undefined, reload)) return false;
    } catch (error) {
      toast("Could not load machine modules", error.message, "bad");
      return false;
    }
    if (preserveModule) {
      const match = state.modules.find(module => module.id === previousModule.id && module.enabled && module.has_page);
      if (match) return selectModule(match.id);
    }
    if (!state.app && dashboardIdFromView(state.view)) {
      render();
      saveViewState();
      return true;
    }
    selectView(settingsTab ? "settings" : preserveCatalog ? "catalog" : preserveBuild ? "build" : "home", settingsTab);
    return true;
  }

  function showWake(visible) {
    $("wakeModal").hidden = !visible;
  }

  async function wakeAndSelect(target, { start, signal, deferSelection = false } = {}) {
    signal?.throwIfAborted();
    if (state.wake) return false;
    if (target.access_denied) {
      toast("Access denied", `Check pairing or Tailscale access for ${target.name}.`, "bad");
      return false;
    }
    if (!target.wake) {
      toast("Machine offline", `No verified wake route for ${target.name}.`, "bad");
      return false;
    }
    cancelSwitch();
    const attempt = {
      controller: new AbortController(),
      deferSelection,
      node: target.id,
      name: target.name,
    };
    state.wake = attempt;
    const cancel = () => {
      if (state.wake === attempt) finishWake(false, "Launcher closed.", "", "Wake cancelled");
    };
    signal?.addEventListener("abort", cancel, { once: true });
    attempt.controller.signal.addEventListener("abort", () => signal?.removeEventListener("abort", cancel), { once: true });
    $("wakeTitle").textContent = `Waking ${target.name}…`;
    $("wakeHint").textContent = "Sending a wake request and waiting up to a minute for the machine to come online.";
    showWake(true);
    renderNodeSelect();
    try {
      const result = await (start || window.OrqellaApi.target(target.id).wake)(attempt.controller.signal);
      if (state.wake !== attempt) return false;
      if (!result?.ok || result.node !== target.id || result.online !== true) {
        return finishWake(false, `Could not verify ${target.name} came online.`);
      }
      const node = await probeNode(target.id, attempt.controller.signal);
      if (state.wake !== attempt) return false;
      if (node?.access_denied) return finishWake(false, `Check pairing or Tailscale access for ${target.name}.`, "bad", "Access denied");
      return finishWake(node?.online === true, `${target.name} did not come online.`);
    } catch (error) {
      if (state.wake !== attempt) return false;
      return await finishWake(false, error.message);
    }
  }

  async function finishWake(success, detail = "", kind = "bad", title = "Could not wake machine") {
    const attempt = state.wake;
    if (!attempt) return;
    attempt.controller.abort();
    state.wake = null;
    showWake(false);
    renderNodeSelect();
    if (success) {
      toast("Machine awake", `${attempt.name} is online.`, "ok");
      return attempt.deferSelection || applyNodeSelection(attempt.node, true);
    }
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
      if (target.access_denied || target.wake) {
        await wakeAndSelect(target);
        return;
      }
      toast("Machine offline", target.error || `No wake-on-LAN available for ${target.name}.`, "bad");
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
    if (view === "settings-unavailable") {
      const retry = state.settingsRouteRetry
        ? '<button class="button" id="settingsRetry" type="button">Try again</button>' : "";
      $("corePage").innerHTML = `<div class="empty"><h2>Settings unavailable</h2>
        <p>${esc(state.settingsRouteError)}</p><div class="row wrap">${retry}<button class="button${retry ? " ghost" : ""}" id="settingsHome" type="button">Open this hub</button></div></div>`;
      $("settingsRetry")?.addEventListener("click", retrySettingsRoute);
      $("settingsHome").onclick = () => selectView("home");
      ($("settingsRetry") || $("settingsHome")).focus();
      return;
    }
    if (view === "browse-unavailable") {
      const retry = state.browseRouteRetry
        ? '<button class="button" id="browseRetry" type="button">Try again</button>' : "";
      $("corePage").innerHTML = `<div class="empty"><h2>Browse apps unavailable</h2>
        <p>${esc(state.browseRouteError)}</p><div class="row wrap">${retry}<button class="button${retry ? " ghost" : ""}" id="browseHome" type="button">Open this hub</button></div></div>`;
      $("browseRetry")?.addEventListener("click", retrySettingsRoute);
      $("browseHome").onclick = () => selectView("home");
      ($("browseRetry") || $("browseHome")).focus();
      return;
    }
    if (view === "peer-ended") {
      const { name, reason } = state.peerEnded;
      $("corePage").innerHTML = `<div class="empty"><h2>Machine access ended</h2>
        <p>${esc(name)} ${reason === "denied" ? "denied access" : "was removed from this hub"}. Its views were closed.</p>
        <button class="button" id="peerHome">Open this hub</button></div>`;
      $("peerHome").onclick = () => selectView("home");
      $("peerHome").focus();
      return;
    }
    if (view === "app-return" || view === "module-return") {
      const source = state.returnLauncher;
      const launcher = source?.node === state.node && state.modules.find(entry =>
        entry.id === source.id && entry.enabled && entry.has_page);
      $("corePage").innerHTML = `<div class="empty"><h2>${view === "module-return"
        ? "The private page wasn’t saved" : "Application closed"}</h2>
        ${view === "module-return" ? `<p>${launcher
          ? `You can reopen ${esc(launcher.name)} at its start page.`
          : "The module is no longer available on this machine."}</p>` : ""}
        ${launcher && view === "app-return" ? `<p>${esc(launcher.name)} can open the application again.</p>` : ""}
        ${launcher ? `<button class="button" id="reopenModule">Reopen module</button>` : ""}
        <button class="button" id="appHome">Home</button></div>`;
      if (launcher) $("reopenModule").onclick = () => chooseModule(launcher.id);
      $("appHome").onclick = () => selectView("home");
      $("appHome").focus();
      return;
    }
    if (view === "build") return renderBuild();
    if (view === "catalog") {
      if (Settings) return Settings.renderSettingsCatalog();
      const pending = document.createElement("p");
      pending.id = "loadingCatalog";
      pending.setAttribute("role", "status");
      pending.textContent = "Loading Browse apps…";
      $("catalogView").replaceChildren(pending);
      loadSettings().then(() => {
        if (!pending.isConnected || !window.__orqellaSessionReady || state.view !== "catalog" || state.app) return;
        Settings.renderSettingsCatalog();
      }, () => {
        pending.textContent = "Browse apps couldn’t load. Save your work and reload the dashboard.";
      });
      return;
    }
    if (view === "settings") {
      if (Settings) return Settings.renderSettings();
      const pending = document.createElement("p");
      pending.id = "loadingSettings";
      pending.setAttribute("role", "status");
      pending.textContent = "Loading settings…";
      $("settingsView").replaceChildren(pending);
      loadSettings().then(() => {
        if (!pending.isConnected || !window.__orqellaSessionReady || state.view !== "settings" || state.app) return;
        Settings.renderSettings();
      }, () => {
        pending.textContent = "Settings couldn’t load. Save your work and reload the dashboard.";
      });
      return;
    }
    if (dashboardIdFromView(view)) return renderDashboard();
    return Ecosystem.render();
  }

  let permissionSheet;
  function modulesForNode(node) {
    return node === "local" ? state.localModules : state.node === node ? state.modules : [];
  }

  function openPermissions(id, node = "local") {
    const module = modulesForNode(node).find((entry) => entry.id === id);
    if (!module) return;
    const review = surfaceHost.permissionReview(window.OrqellaApi.target(node), module);
    permissionSheet = review;
    $("permissionError").textContent = "";
    $("grantPermissions").disabled = !!review.readOnly;
    $("permissionTitle").textContent = module.name;
    const targetName = state.nodes?.find((entry) => entry.id === node)?.name || node;
    $("permissionIntro").textContent = [
      `${targetName} (${node}) · ${id} ${module.version}.`,
      review.readOnly || "Choose what this module can do. Leave a permission unchecked to deny it.",
      review.removed.length && `Removed: ${review.removed.join(", ")}.`,
      review.policyChanged && "The backend policy changed. Review its access again.",
      review.backendNotice,
      review.command.length && `Command: ${review.command.join(" ")}.`,
      review.readPaths.length && `Read paths: ${review.readPaths.join(", ")}.`,
      review.networkRequested && "Network access requested.",
    ].filter(Boolean).join(" ");
    const system = module.id === "system" && module.source === "index:system";
    const purposes = system ? new Map([
      ["node.metrics", "CPU and memory"],
      ["backend", "Services, connections and extra GPU details"],
      ["instances.read", "Find other computers for storage comparison"],
      ["instances.query", `Read storage totals from other approved computers on ${targetName}`],
      ["instances.export:disk.summary.v1", `Share total and free disk space from ${targetName} with approved computers`],
    ]) : new Map();
    const agent = node === "local" && state.info.config?.agent?.preset;
    purposes.set("agent", `${agent || "Configured coding agent"} on ${targetName} · May send data to its provider`);
    $("permissionList").innerHTML = review.rows.map(({ name: permission, description, granted, added, unavailable }) => {
      const warning = review.unsandboxed && permission === "backend"
        ? `<small class="permission-warning">This sidecar runs unsandboxed as your logged-in user, outside the module sandbox. Granting backend accepts that; only do so if you trust ${esc(module.name)}.</small>`
        : "";
      const access = unavailable ? "Unavailable here" : granted ? "Currently on" : "Currently off";
      const purpose = purposes.get(permission);
      return `<label class="permission-row"><input type="checkbox" data-permission="${esc(permission)}" ${granted && !unavailable ? "checked" : ""} ${review.readOnly || unavailable ? "disabled" : ""}><span class="perm" title="${esc(description)}">${esc(permission)}</span><span><b>${access}${purpose ? ` · ${esc(purpose)}` : ""}</b>${added && !granted ? " · newly requested" : ""} · ${esc(description)}${warning}</span></label>`;
    }).join("") || `<div class="empty">This module declares no host permissions.</div>`;
    const mcpTools = review.tools;
    const mcpBox = $("permissionMcpTools");
    mcpBox.hidden = mcpTools.length === 0;
    mcpBox.innerHTML = mcpTools.length
      ? `<b>Agent tools</b><p class="small muted" style="margin:6px 0 8px">Granting <span class="mono">mcp</span> exposes these tools to connected MCP clients. Mutating tools also require the dev profile.</p>${mcpTools.map((tool) => `<div class="permission-row"><span class="perm">module.${esc(module.id)}.${esc(tool.name)}</span><span>${esc(tool.description)} · ${tool.mutating ? "changes state" : "read-only"}</span></div>`).join("")}`
      : "";
    $("permissionModal").hidden = false;
    $("permissionModal").dataset.module = id;
    $("permissionModal").dataset.node = node || "local";
  }
  function closePermissions() {
    permissionSheet = null;
    $("permissionModal").hidden = true;
  }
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
    const review = permissionSheet;
    if (!review || review.readOnly || $("permissionModal").hidden) return;
    const permissions = [...$("permissionList").querySelectorAll("[data-permission]")].filter((box) => box.checked).map((box) => box.dataset.permission);
    $("grantPermissions").disabled = true;
    try {
      const result = await review.save(permissions, { acknowledgeUnsandboxed: review.unsandboxed && permissions.includes("backend") });
      if (permissionSheet === review) closePermissions();
      if (result.sidecar_error) toast("Permissions saved · needs attention", result.sidecar_error, "bad");
      else toast("Permissions saved", review.id, "ok");
      if (review.target === state.node && result.module?.instance_id &&
          state.settingsFrames.has(review.id) && state.info.platform?.local?.features?.includes("modules.permissions.watch")) {
        // Keep the custom settings document and any in-progress form edits.
        // A grant notification can arrive before the sidecar is ready.
        const next = await fetchModules(review.target).then(items => items.find(item => item.id === review.id),
          error => { toast("Could not refresh permissions", error.message, "bad"); });
        if (review.target === state.node && next?.instance_id === result.module.instance_id) {
          const index = state.modules.findIndex(item => item.instance_id === next.instance_id);
          if (index >= 0) state.modules[index] = next;
          Settings?.refreshAccess(next);
        }
        return;
      }
    } catch (error) {
      if (permissionSheet === review) {
        $("permissionError").textContent = `Save unconfirmed. ${error.message} Close and review the current permissions before trying again.`;
        $("cancelPermissions").focus();
        $("permissionError").scrollIntoView({ block: "nearest" });
      } else toast("Check permissions", error.message, "bad");
    }
    try {
      await refresh();
    } catch (error) { toast("Could not refresh permissions", error.message, "bad"); }
  };

  // Native shells own the pull-to-refresh gesture: the dashboard's scroll
  // surface contains cross-origin module frames, so touches that start in a
  // card never reach this document. The shell watches the gesture and renders
  // the indicator; this page only reports whether a refresh is sensible and
  // whether the main scroller is already at the top. Browsers keep their own
  // pull-to-refresh, and the desktop app never sees this bridge.
  function installNativePullRefresh() {
    const native = window.OrqellaClient;
    const coreView = $("coreView");
    if (!coreView || typeof native?.setPullToRefresh !== "function") return;
    const blockers = [
      "onboarding",
      "permissionModal",
      "rememberedModal",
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
    let createInstanceTabs;
    [surfaceHost, window.OrqellaWorkspace, { targetWithdrawal, createPreferences }, { createInstanceTabs }] = await Promise.all([
      import("./js/surfaces.js"), import("./js/workspace.js"), import("./js/kit.js"),
      import("./js/instance-tabs.js"),
    ]);
    instanceTabs = createInstanceTabs();
    microphone = surfaceHost.createMicrophone();
    fullscreen = surfaceHost.createFullscreen({
      changed: enabled => document.documentElement.classList.toggle("shell-fullscreen", enabled),
    });
    Frames.install({ state, $, host: surfaceHost, instanceTabs, releaseInactiveViews, returnFromApp, peerEnded, updateTitle });
    window.__orqellaSessionReady = true;
    installNativePullRefresh();
    window.addEventListener("focus", () => checkSessionExpiry().catch(() => {}));
    await boot();
  })();
})();
