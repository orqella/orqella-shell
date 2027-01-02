(function (global) {
  "use strict";

  const OVERVIEW_DEFAULT_COLUMNS = 4;
  const OVERVIEW_MAX_COLUMNS = 12;
  const OVERVIEW_MAX_ROWS = 24;
  const OVERVIEW_ROW_UNIT = 90;
  const OVERVIEW_MIN_COLUMN_WIDTH = 96;
  const OVERVIEW_MOBILE_QUERY = "(max-width: 680px)";
  // The fresh-install dashboard seeded by the daemon. Its cards follow the
  // module's overview_default until the user hides them explicitly.
  const DEFAULT_DASHBOARD_ID = "dashboard-default";
  const DASHBOARDS_KEY = "orqella.dashboards.v1";
  const DRAFT_KEY = "orqella.dashboards.pending.v2";
  const LAYOUT_PENDING_KEY = "orqella.layout.pending.v1";
  const VIEW_KEY = "orqella.view.v1";
  const STARTUP_KEY = "orqella.startup.v1";
  const settingsPages = new Set(["index", "general", "appearance", "computers", "access",
    "agents", "dashboards", "modules", "updates", "interfaces", "fleet", "backups", "advanced", "about"]);
  const identifier = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value);

  // Only migrate stock data whose previous owner is known. Never assign
  // unowned offline writes to the first machine using a shared origin.
  let preferences, tab;
  function close() {
    preferences?.close();
    tab?.close();
  }
  function useHub(createPreferences, id, installation = global.OrqellaShell?.installation || "official") {
    close();
    const scope = { product: "io.orqella.shell", hub: id, installation };
    preferences = createPreferences(scope, global);
    tab = createPreferences({ ...scope, area: "session" }, global);
    if (!id || installation !== "official") return;
    try {
      const store = global.localStorage;
      const owner = store.getItem("orqella.storage.owner.v1");
      const pins = ["orqella.ecosystem.pins.v1", "orqella.ecosystem.pins.synced.v1",
        "orqella.ecosystem.pins.pending.v1", "orqella.ecosystem.pins.changes.v2"];
      if (!owner) {
        for (const key of [DASHBOARDS_KEY, DRAFT_KEY, LAYOUT_PENDING_KEY, "orqella.dashboards.shared.v1", ...pins]) {
          store.removeItem(key);
        }
      }
      const old = owner === id ? "" : `orqella.hub.${id}:`;
      for (const key of [DASHBOARDS_KEY, DRAFT_KEY, LAYOUT_PENDING_KEY, VIEW_KEY, "orqella.node",
        "orqella.page.order", "orqella.page.visible", "orqella.rail.collapsed", "orqella.build.follow",
        "orqella.home.grouped", "orqella.ecosystem.cache.v1", ...pins]) {
        const value = store.getItem(old + key);
        if (value === null) continue;
        if (preferences.getItem(key) === null && !preferences.setItem(key, value)) continue;
        store.removeItem(old + key);
      }
    } catch { /* Storage may be unavailable. Keep current edits in memory. */ }
  }

  function storage() {
    return preferences;
  }

  function loadPagePrefs() {
    try { return JSON.parse(storage().getItem("orqella.page.visible") || "{}") || {}; }
    catch { return {}; }
  }

  function loadPageOrder() {
    try {
      const value = JSON.parse(storage().getItem("orqella.page.order") || "[]");
      return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
    } catch { return []; }
  }

  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
  }

  function defaultDesktopLayout() {
    return { columns: OVERVIEW_DEFAULT_COLUMNS, order: [], sizes: {}, positions: {}, fullWidth: [] };
  }

  function defaultMobileLayout(seedOrder = []) {
    return { order: Array.isArray(seedOrder) ? [...seedOrder] : [], sizes: {} };
  }

  function defaultDashboardLayout() {
    return { profiles: { desktop: defaultDesktopLayout(), mobile: defaultMobileLayout() } };
  }

  function normalizeOrder(value) {
    return Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];
  }

  function normalizeObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function migrateV1Sizes(value) {
    const sizes = new Map(Object.entries(normalizeObject(value?.sizes)));
    for (const id of normalizeOrder(value?.fullWidth)) {
      sizes.set(id, { width: 0, ...sizes.get(id) });
    }
    return Object.fromEntries(sizes);
  }

  function normalizeDesktopLayout(value) {
    return {
      ...normalizeObject(value),
      columns: clampInt(value?.columns, 1, OVERVIEW_MAX_COLUMNS, OVERVIEW_DEFAULT_COLUMNS),
      order: normalizeOrder(value?.order),
      sizes: migrateV1Sizes(value),
      positions: { ...normalizeObject(value?.positions) },
      fullWidth: [],
    };
  }

  function normalizeMobileLayout(value, seedOrder = []) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : null;
    // The mobile profile is deliberately independent after migration. Seed
    // its order from desktop only when the profile does not exist yet.
    const order = source ? normalizeOrder(source.order) : [...seedOrder];
    return { ...source, order, sizes: { ...normalizeObject(source?.sizes) } };
  }

  function normalizeDashboardLayout(value) {
    const profiles = value?.profiles;
    if (profiles && typeof profiles === "object" && !Array.isArray(profiles)) {
      const desktop = normalizeDesktopLayout(profiles.desktop);
      return {
        profiles: {
          desktop,
          mobile: normalizeMobileLayout(profiles.mobile, desktop.order),
        },
      };
    }
    if (value && typeof value === "object" && !Array.isArray(value)
      && ("columns" in value || "order" in value || "positions" in value
        || "sizes" in value || "fullWidth" in value)) {
      // Pre-profile layouts were the desktop layout. Copy their order once
      // into a new mobile profile so existing phones keep their card order.
      const desktop = normalizeDesktopLayout(value);
      return {
        profiles: {
          desktop,
          mobile: normalizeMobileLayout(null, desktop.order),
        },
      };
    }
    return defaultDashboardLayout();
  }

  function overviewProfile(layout, compact) {
    return compact ? layout?.profiles?.mobile : layout?.profiles?.desktop;
  }

  function resolveOverviewColumns(authored, width, gap = 13, minColumnWidth = OVERVIEW_MIN_COLUMN_WIDTH) {
    const columns = clampInt(authored, 1, OVERVIEW_MAX_COLUMNS, OVERVIEW_DEFAULT_COLUMNS);
    const available = Number(width);
    if (!Number.isFinite(available) || available <= 0) return columns;
    const spacing = Number.isFinite(Number(gap)) ? Math.max(0, Number(gap)) : 13;
    const minimum = Math.max(1, Number(minColumnWidth) || OVERVIEW_MIN_COLUMN_WIDTH);
    const fit = Math.floor((available + spacing) / (minimum + spacing));
    return Math.max(1, Math.min(columns, fit));
  }

  function projectOverviewSpan(value, authored, rendered, min = 1) {
    const from = Math.max(1, Number(authored) || 1);
    const to = Math.max(1, Number(rendered) || 1);
    return clampInt(Math.round((Number(value) || 0) * to / from), min, to, min);
  }

  function normalizeDashboardVisible(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, visible]) => typeof visible === "boolean"));
  }

  function dashboardPageKey(id) {
    return `dashboard:${id}`;
  }

  // The shell's `home` view is the built-in Ecosystem page, not a dashboard.
  function dashboardView(id) {
    return dashboardPageKey(id);
  }

  function dashboardIdFromView(view) {
    return view.startsWith("dashboard:") ? view.slice("dashboard:".length) : null;
  }

  function loadViewState() {
    const fallback = { view: "home", module: null, modulePath: "" };
    try {
      const stored = JSON.parse(storage().getItem(VIEW_KEY) || "null");
      if (!stored || typeof stored.view !== "string") return fallback;
      const view = stored.view;
      if (view === "settings" && stored.settings) {
        const saved = stored.settings;
        const validTarget = identifier(saved.hub) && saved.hub !== "local" &&
          identifier(saved.node) && identifier(saved.machine) && saved.machine !== "local" &&
          !(saved.node === "local" && saved.machine !== saved.hub);
        if (saved.page === "catalog") {
          if (!validTarget) return fallback;
          return { ...fallback, catalogResume: {
            app: "apps", hub: saved.hub, node: saved.node, machine: saved.machine,
          } };
        }
        if (!settingsPages.has(saved.page) || !validTarget ||
            (saved.app != null && !identifier(saved.app))) return fallback;
        // Restore through the ordinary checked settings route after fresh
        // inventory. Do not mount a remembered target's controls beforehand.
        return { ...fallback, settingsResume: {
          page: saved.page, hub: saved.hub, node: saved.node, machine: saved.machine,
          ...(saved.app && { app: saved.app }),
        } };
      }
      if (view === "catalog" && stored.catalog) {
        const saved = stored.catalog;
        if (saved.app !== "apps" || !identifier(saved.hub) || saved.hub === "local" ||
            !identifier(saved.node) || !identifier(saved.machine) || saved.machine === "local" ||
            (saved.node === "local" && saved.machine !== saved.hub)) return fallback;
        // Restore through the validated browse route after fresh inventory.
        return { ...fallback, catalogResume: {
          app: "apps", hub: saved.hub, node: saved.node, machine: saved.machine,
        } };
      }
      if ((view === "app-return" || view === "module-return") && typeof stored.launcher?.node === "string" &&
          typeof stored.launcher?.id === "string") {
        return { ...fallback, node: stored.launcher.node, view,
          returnLauncher: { node: stored.launcher.node, id: stored.launcher.id } };
      }
      const valid = view === "home"
        || view === "build"
        || view === "settings"
        || view.startsWith("dashboard:")
        || (view.startsWith("module:") && view.length > "module:".length);
      if (!valid) return fallback;
      const module = view.startsWith("module:") ? view.slice("module:".length) : null;
      if (!module) return { ...fallback, view };
      const node = stored.node || storage().getItem("orqella.node") || "local";
      // Discard private routes left by older releases before any peer lookup.
      if (stored.modulePath && stored.modulePath !== "/") {
        const launcher = { node, id: module };
        storage().setItem(VIEW_KEY, JSON.stringify({ view: "module-return", launcher }));
        return { ...fallback, node, view: "module-return", returnLauncher: launcher };
      }
      return { ...fallback, node, view, module };
    } catch {
      return fallback;
    }
  }

  function loadStartupMode() {
    try { return storage()?.getItem(STARTUP_KEY) === "home" ? "home" : "resume"; }
    catch { return "resume"; }
  }

  function saveStartupMode(mode) {
    if (!["resume", "home"].includes(mode)) return false;
    const target = storage();
    if (!target) return false;
    let previous;
    try {
      previous = target.getItem(STARTUP_KEY);
      if (target.setItem(STARTUP_KEY, mode) === true) return true;
    } catch { /* Restore even a tab-only overlay after an unsuccessful save. */ }
    if (previous !== undefined) try {
      if (previous === null) target.removeItem(STARTUP_KEY);
      else target.setItem(STARTUP_KEY, previous);
    } catch {}
    return false;
  }

  function saveViewState(state) {
    try {
      let { view, node } = state;
      if (view === "catalog") {
        const hub = state.info?.config?.machine_id;
        const target = state.nodes?.find(item => item.id === node);
        const machine = node === "local" ? hub : target?.machine_id || target?.id;
        if (identifier(hub) && hub !== "local" && identifier(node) && identifier(machine) &&
            machine !== "local" && !(node === "local" && machine !== hub)) {
          storage().setItem(VIEW_KEY, JSON.stringify({ view, catalog: { app: "apps", hub, node, machine } }));
          return;
        }
      }
      if (view === "settings") {
        const hub = state.info?.config?.machine_id;
        const target = state.nodes?.find(item => item.id === node);
        const machine = node === "local" ? hub : target?.machine_id || target?.id;
        if (identifier(hub) && hub !== "local" && identifier(node) && identifier(machine) &&
            machine !== "local" && settingsPages.has(state.settingsTab)) {
          storage().setItem(VIEW_KEY, JSON.stringify({ view, settings: {
            page: state.settingsTab, hub, node, machine,
            ...(state.settingsTab === "modules" && identifier(state.settingsModule) && { app: state.settingsModule }),
          } }));
          return;
        }
      }
      let launcher;
      if (view.startsWith("module:")) {
        if (state.app || (state.modulePath && state.modulePath !== "/")) {
          view = state.app ? "app-return" : "module-return";
          launcher = { node, id: state.module };
        }
      } else if (view === "app-return" || view === "module-return") {
        launcher = state.returnLauncher;
      }
      storage().setItem(VIEW_KEY, JSON.stringify(launcher ? { view, launcher } :
        view.startsWith("module:") ? { view, node } : { view }));
    } catch {}
  }

  function newDashboardId() {
    return `dashboard-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function loadDashboards() {
    try {
      const stored = JSON.parse(storage().getItem(DASHBOARDS_KEY) || "null");
      if (stored && Array.isArray(stored.dashboards)) {
        const seen = new Set();
        return stored.dashboards.flatMap((dashboard, index) => {
          if (!dashboard || typeof dashboard.id !== "string" || !dashboard.id || seen.has(dashboard.id)) return [];
          seen.add(dashboard.id);
          return [{
            ...dashboard,
            id: dashboard.id,
            name: typeof dashboard.name === "string" && dashboard.name.trim()
              ? Array.from(dashboard.name.trim()).slice(0, 60).join("")
              : `Dashboard ${index + 1}`,
            defaultVisible: dashboard.id === DEFAULT_DASHBOARD_ID && dashboard.fixedCards !== true,
            layout: normalizeDashboardLayout(dashboard.layout),
            visible: normalizeDashboardVisible(dashboard.visible),
          }];
        });
      }
    } catch {}
    return [];
  }

  function saveDashboards(state) {
    try {
      storage().setItem(DASHBOARDS_KEY, JSON.stringify({ version: 1, dashboards: state.dashboards }));
    } catch {}
  }

  // Custom dashboard definitions are shared by every client of this daemon.
  // Geometry is daemon-owned too, but travels through the per-profile layout
  // endpoint so a phone write cannot replace the desktop profile.
  function sharedDashboards(dashboards) {
    return (Array.isArray(dashboards) ? dashboards : [])
      .filter((dashboard) => dashboard && typeof dashboard.id === "string" && dashboard.id)
      .map(({ layout, profiles, protected: retired, defaultVisible, ...dashboard }) => ({
        ...dashboard,
        id: dashboard.id,
        name: Array.from(String(dashboard.name || "").trim()).slice(0, 60).join(""),
        visible: normalizeDashboardVisible(dashboard.visible),
      }));
  }

  function pending() {
    try {
      const value = JSON.parse(storage().getItem(DRAFT_KEY));
      if (Array.isArray(value?.base) && Array.isArray(value?.dashboards)) return value;
    } catch {}
    return null;
  }

  function persist(value) {
    return value ? storage().setItem(DRAFT_KEY, JSON.stringify(value)) : storage().removeItem(DRAFT_KEY);
  }

  function mergeSharedDashboards(local, shared) {
    const localById = new Map(
      (Array.isArray(local) ? local : [])
        .filter((dashboard) => dashboard?.id)
        .map((dashboard) => [dashboard.id, dashboard]),
    );
    const seen = new Set();
    const dashboards = [];
    for (const entry of Array.isArray(shared) ? shared : []) {
      if (!entry || typeof entry.id !== "string" || !entry.id || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const name = typeof entry.name === "string" && entry.name.trim()
        ? Array.from(entry.name.trim()).slice(0, 60).join("")
        : `Dashboard ${dashboards.length + 1}`;
      dashboards.push({
        ...entry,
        id: entry.id,
        name,
        defaultVisible: entry.id === DEFAULT_DASHBOARD_ID && entry.fixedCards !== true,
        layout: normalizeDashboardLayout(localById.get(entry.id)?.layout),
        visible: normalizeDashboardVisible(entry.visible),
      });
    }
    return dashboards;
  }

  function savePageOrder(state) {
    try { storage().setItem("orqella.page.order", JSON.stringify(state.pageOrder)); } catch {}
  }

  function savePagePrefs(state) {
    try { storage().setItem("orqella.page.visible", JSON.stringify(state.pagePrefs)); } catch {}
  }

  // A layout write is asynchronous. Mark a dashboard/profile dirty before the
  // daemon acknowledges it so an immediate reload, crash, or failed request
  // does not replace the user's newer local layout with an older server copy.
  function loadPendingLayouts() {
    try {
      const parsed = JSON.parse(storage().getItem(LAYOUT_PENDING_KEY) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function savePendingLayouts(value) {
    try { storage().setItem(LAYOUT_PENDING_KEY, JSON.stringify(value)); } catch {}
  }

  function pendingLayoutKey(id, profile) {
    return `${id}\u0000${profile}`;
  }

  function markPendingLayout(id, profile, revision = 0) {
    if (!id || (profile !== "desktop" && profile !== "mobile")) return;
    const pending = loadPendingLayouts();
    pending[pendingLayoutKey(id, profile)] = { revision };
    savePendingLayouts(pending);
  }

  function clearPendingLayout(id, profile) {
    const pending = loadPendingLayouts();
    const key = pendingLayoutKey(id, profile);
    if (!Object.prototype.hasOwnProperty.call(pending, key)) return;
    delete pending[key];
    savePendingLayouts(pending);
  }

  function pendingLayoutEntries() {
    const pending = loadPendingLayouts();
    return Object.keys(pending).flatMap((key) => {
      const split = key.indexOf("\u0000");
      if (split <= 0) return [];
      const id = key.slice(0, split);
      const profile = key.slice(split + 1);
      if (profile !== "desktop" && profile !== "mobile") return [];
      return [{ id, profile, ...(pending[key]?.revision ? { revision: pending[key].revision } : {}) }];
    });
  }

  global.OrqellaStore = {
    useHub, storage, close, tab: () => tab,
    OVERVIEW_DEFAULT_COLUMNS,
    OVERVIEW_MAX_COLUMNS,
    OVERVIEW_MAX_ROWS,
    OVERVIEW_ROW_UNIT,
    OVERVIEW_MIN_COLUMN_WIDTH,
    OVERVIEW_MOBILE_QUERY,
    DEFAULT_DASHBOARD_ID,
    DASHBOARDS_KEY,
    LAYOUT_PENDING_KEY,
    VIEW_KEY,
    clampInt,
    loadPagePrefs,
    loadPageOrder,
    defaultDesktopLayout,
    defaultMobileLayout,
    defaultDashboardLayout,
    normalizeDesktopLayout,
    normalizeMobileLayout,
    normalizeDashboardLayout,
    normalizeDashboardVisible,
    overviewProfile,
    resolveOverviewColumns,
    projectOverviewSpan,
    dashboardPageKey,
    dashboardView,
    dashboardIdFromView,
    loadViewState,
    saveViewState,
    loadStartupMode,
    saveStartupMode,
    newDashboardId,
    loadDashboards,
    saveDashboards,
    sharedDashboards,
    pending,
    persist,
    mergeSharedDashboards,
    savePageOrder,
    savePagePrefs,
    loadPendingLayouts,
    markPendingLayout,
    clearPendingLayout,
    pendingLayoutEntries,
  };
})(typeof window !== "undefined" ? window : globalThis);
