(function (global) {
  "use strict";

  let state;
  let $;
  let esc;
  let selectModule;
  let saveDashboards;
  let saveSharedDashboards;
  let saveSharedDashboardOrder;
  let savePageOrder;
  let savePagePrefs;
  let toast;
  let activeDashboard;
  let moduleKey;
  let clampInt;
  let moduleIconUrl;
  let mountCard;
  let wakeCard;
  let moduleUsable;
  let renderNav;
  let dashboardIdFromView;
  let dashboardPageKey;
  let defaultDesktopLayout;
  let overviewProfile;
  let resolveOverviewColumns;
  let projectOverviewSpan;
  let saveDashboardLayout;
  let loadSharedDashboards;
  let api;
  let refresh;
  let OVERVIEW_DEFAULT_COLUMNS;
  let OVERVIEW_MAX_COLUMNS;
  let OVERVIEW_MAX_ROWS;
  let OVERVIEW_ROW_UNIT;
  let OVERVIEW_MOBILE_QUERY;
  let cancelGesture;

  function install(ctx) {
    ({
      state, $, esc, selectModule, saveDashboards, saveSharedDashboards,
      saveSharedDashboardOrder, savePageOrder, savePagePrefs, toast,
      activeDashboard, moduleKey, clampInt, renderNav, dashboardIdFromView, dashboardPageKey, api, refresh,
      mountCard, wakeCard, moduleUsable, moduleIconUrl,
      defaultDesktopLayout, overviewProfile,
      resolveOverviewColumns, projectOverviewSpan, saveDashboardLayout,
      loadSharedDashboards,
      OVERVIEW_DEFAULT_COLUMNS, OVERVIEW_MOBILE_QUERY,
      OVERVIEW_MAX_COLUMNS, OVERVIEW_MAX_ROWS, OVERVIEW_ROW_UNIT,
    } = ctx);
    installCompactWatcher();
  }

  function overviewCompact() {
    if (state.overviewCompactWatcher) return state.overviewCompactWatcher.matches;
    return typeof window.matchMedia === "function"
      && window.matchMedia(OVERVIEW_MOBILE_QUERY).matches;
  }

  function activeOverviewProfile() {
    return overviewProfile(state.overviewLayout, overviewCompact());
  }

  function installCompactWatcher() {
    if (typeof window.matchMedia !== "function" || state.overviewCompactWatcher) return;
    const query = window.matchMedia(OVERVIEW_MOBILE_QUERY);
    let compact = query.matches;
    const onChange = (event) => {
      if (event.matches === compact) return;
      compact = event.matches;
      if (!state.app && dashboardIdFromView(state.view)) renderDashboard();
    };
    if (typeof query.addEventListener === "function") query.addEventListener("change", onChange);
    else if (typeof query.addListener === "function") query.addListener(onChange);
    state.overviewCompactWatcher = query;
  }

  function overviewVisible(module) {
    const preference = state.overviewPrefs[moduleKey(module)];
    if (typeof preference === "boolean") return preference;
    return !module.remote_node && activeDashboard()?.defaultVisible === true && module.overview_default !== false;
  }

  function setOverviewVisible(id, visible) {
    state.overviewPrefs[id] = visible;
    saveSharedDashboards();
  }

  function saveOverviewLayout() {
    const dashboard = activeDashboard();
    if (!dashboard) return;
    dashboard.layout = state.overviewLayout;
    saveDashboards();
    saveDashboardLayout(dashboard.id, overviewCompact() ? "mobile" : "desktop");
  }

  function orderedOverviewModules(modules, profile = activeOverviewProfile()) {
    const order = Array.isArray(profile?.order) ? profile.order : [];
    const rank = new Map(order.map((id, index) => [id, index]));
    return modules
      .map((module, index) => ({ module, index, rank: rank.get(module.id) ?? Infinity }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((entry) => entry.module);
  }

  function overviewCardSize(module, profile = activeOverviewProfile(), compact = overviewCompact()) {
    const fallbackHeight = clampInt(module.overview_height, 1, OVERVIEW_MAX_ROWS, 3);
    if (compact) {
      const stored = profile?.sizes?.[module.id] || {};
      return {
        full: true,
        width: 1,
        height: clampInt(stored.height, 1, OVERVIEW_MAX_ROWS, fallbackHeight),
      };
    }
    const columns = profile?.columns || OVERVIEW_DEFAULT_COLUMNS;
    const stored = profile?.sizes?.[module.id] || {};
    const storedWidth = stored.width ?? module.overview_width;
    const storedHeight = Object.prototype.hasOwnProperty.call(stored, "height") ? stored.height : module.overview_height;
    const full = storedWidth === 0 || storedWidth === "full";
    return {
      full,
      width: full ? columns : clampInt(storedWidth, 1, columns, Math.min(2, columns)),
      height: clampInt(storedHeight, 1, OVERVIEW_MAX_ROWS, 3),
    };
  }

  function overviewCellsOverlap(a, b) {
    return a.x < b.x + b.width
      && a.x + a.width > b.x
      && a.y < b.y + b.height
      && a.y + a.height > b.y;
  }

  function overviewCardPosition(module, profile = activeOverviewProfile(), compact = overviewCompact()) {
    if (compact) return { x: 0, y: 0 };
    const stored = profile?.positions?.[module.id];
    if (stored && Number.isInteger(stored.x) && Number.isInteger(stored.y) && stored.x >= 0 && stored.y >= 0) {
      return { x: stored.x, y: stored.y };
    }
    return { x: 0, y: 0 };
  }

  function findOverviewSlot(placed, width, height, columns) {
    // A free span first becomes available where an existing card ends.
    // A large board folded to one column can easily exceed 200 rows.
    const rows = new Set([0, ...placed.map(entry => entry.y + entry.height)]);
    for (const y of [...rows].sort((a, b) => a - b)) {
      for (let x = 0; x <= columns - width; x += 1) {
        const candidate = { x, y, width, height };
        if (!placed.some((entry) => overviewCellsOverlap(candidate, entry))) {
          return { x, y };
        }
      }
    }
    return { x: 0, y: 0 };
  }

  function ensureOverviewPositions(modules, profile = activeOverviewProfile(), compact = overviewCompact(), priorityId = "") {
    if (compact) return false;
    const columns = profile?.columns || OVERVIEW_DEFAULT_COLUMNS;
    const positions = profile.positions || {};
    const placed = [];
    let changed = false;
    const priority = priorityId
      ? modules.find((module) => module.id === priorityId)
      : null;
    const ordered = priority
      ? [priority, ...modules.filter((module) => module.id !== priorityId)]
      : modules;
    ordered.forEach((module) => {
      const size = overviewCardSize(module, profile, false);
      const stored = positions[module.id];
      const candidate = stored
        && Number.isInteger(stored.x)
        && Number.isInteger(stored.y)
        && stored.x >= 0
        && stored.y >= 0
        ? { id: module.id, x: stored.x, y: stored.y, width: size.width, height: size.height }
        : null;
      if (candidate && candidate.x + candidate.width <= columns
        && !placed.some((entry) => overviewCellsOverlap(candidate, entry))) {
        placed.push(candidate);
        return;
      }
      const slot = findOverviewSlot(placed, size.width, size.height, columns);
      positions[module.id] = { ...stored, ...slot };
      placed.push({ id: module.id, ...slot, width: size.width, height: size.height });
      changed = true;
    });
    profile.positions = positions;
    return changed;
  }

  function resolveOverviewPlacements(modules, columns, profile) {
    const authored = profile?.columns || OVERVIEW_DEFAULT_COLUMNS;
    const placed = [];
    const byId = new Map();
    modules.forEach((module) => {
      const size = overviewCardSize(module, profile, false);
      const position = overviewCardPosition(module, profile, false);
      const width = columns === authored
        ? size.width
        : projectOverviewSpan(size.width, authored, columns, 1);
      let x = columns === authored
        ? position.x
        : projectOverviewSpan(position.x, authored, columns, 0);
      x = Math.min(Math.max(0, x), Math.max(0, columns - width));
      let placement = { id: module.id, x, y: position.y, width, height: size.height };
      if (placed.some((entry) => overviewCellsOverlap(placement, entry))) {
        const slot = findOverviewSlot(placed, width, size.height, columns);
        placement = { id: module.id, ...slot, width, height: size.height };
      }
      placed.push(placement);
      byId.set(module.id, placement);
    });
    return byId;
  }

  function commitOverviewCardSize(self, width, height, renderedColumns) {
    const { id } = self;
    const key = id;
    const compact = overviewCompact();
    const profile = activeOverviewProfile();
    if (compact) {
      profile.sizes[key] = { ...profile.sizes[key], height: clampInt(height, 1, OVERVIEW_MAX_ROWS, 3) };
      saveOverviewLayout();
      return;
    }
    const columns = profile.columns;
    // A vertical resize on a folded grid must not quantize the authored width.
    const authoredWidth = width === self.width && renderedColumns !== columns
      ? overviewCardSize(visibleOverviewModules(profile).find(module => module.id === id), profile, false).width
      : projectOverviewSpan(width, renderedColumns, columns, 1);
    profile.sizes[key] = {
      ...profile.sizes[key],
      width: authoredWidth >= columns ? 0 : authoredWidth,
      height: clampInt(height, 1, OVERVIEW_MAX_ROWS, 3),
    };
    ensureOverviewPositions(visibleOverviewModules(profile), profile, false);
    saveOverviewLayout();
  }

  function setOverviewColumns(value) {
    const profile = state.overviewLayout.profiles.desktop;
    const columns = clampInt(value, 1, OVERVIEW_MAX_COLUMNS, OVERVIEW_DEFAULT_COLUMNS);
    const input = $("overviewEditColumns");
    if (input) input.value = columns;
    if (columns === profile.columns) return;
    profile.columns = columns;
    for (const module of visibleOverviewModules(profile)) delete profile.positions[module.id];
    reflowOverview();
  }

  function reflowOverview() {
    cancelGesture?.();
    const profile = activeOverviewProfile();
    ensureOverviewPositions(visibleOverviewModules(profile), profile);
    saveOverviewLayout();
    if (dashboardIdFromView(state.view)) {
      bindOverviewGridResize($("coreView").querySelector(".overview-grid"), profile, overviewCompact());
    }
  }

  function resetOverviewLayout() {
    const dashboard = activeDashboard();
    if (!dashboard) return;
    const profile = activeOverviewProfile();
    const keys = new Set(visibleOverviewModules(profile).map(module => module.id));
    profile.order = profile.order.filter(key => !keys.has(key));
    for (const key of keys) {
      delete profile.sizes[key];
      if (!overviewCompact()) delete profile.positions[key];
    }
    if (!overviewCompact()) {
      profile.columns = defaultDesktopLayout().columns;
      const input = $("overviewEditColumns");
      if (input) input.value = state.overviewLayout.profiles.desktop.columns;
    }
    reflowOverview();
  }

  function setOverviewEditing(editing) {
    state.overviewEditing = !!editing;
    renderNav();
    renderDashboard();
    if (!editing) {
      $("overviewEditToggle")?.focus({ preventScroll: true });
      void loadSharedDashboards({ quiet: true });
    }
  }

  function pageVisible(module) {
    const preference = state.pagePrefs[moduleKey(module)];
    return typeof preference === "boolean" ? preference : module.page_default !== false;
  }

  function setPageVisible(id, visible) {
    state.pagePrefs[id] = visible;
    savePagePrefs(state);
  }

  function pageRank(key) {
    const index = state.pageOrder.indexOf(key);
    return index >= 0 ? index : Number.POSITIVE_INFINITY;
  }

  function orderedPageEntries() {
    const dashboards = state.dashboards.slice();
    const entries = [
      ...dashboards.map((dashboard, index) => ({
        kind: "dashboard",
        dashboard,
        key: dashboardPageKey(dashboard.id),
        fallback: index,
      })),
      ...state.modules
        .filter((module) => module.has_page && module.enabled && pageVisible(module))
        .map((module, index) => ({
          kind: "module",
          module,
          key: moduleKey(module),
          fallback: dashboards.length + index,
        })),
    ];
    return entries.sort((a, b) => pageRank(a.key) - pageRank(b.key) || a.fallback - b.fallback);
  }

  function allPageKeys() {
    const dashboards = state.dashboards.slice();
    const entries = [
      ...dashboards.map((dashboard, index) => ({
        key: dashboardPageKey(dashboard.id),
        fallback: index,
      })),
      ...state.modules
        .filter((module) => module.has_page && module.enabled)
        .map((module, index) => ({
          key: moduleKey(module),
          fallback: dashboards.length + index,
        })),
    ];
    return entries
      .sort((a, b) => pageRank(a.key) - pageRank(b.key) || a.fallback - b.fallback)
      .map((entry) => entry.key);
  }

  function mergeVisiblePageOrder(visibleKeys) {
    const allKeys = allPageKeys();
    const visible = new Set(visibleKeys);
    const queue = [...visibleKeys];
    const merged = allKeys.map((key) => (visible.has(key) ? queue.shift() : key));
    state.pageOrder = merged.concat(queue);
    savePageOrder();
    saveSharedDashboardOrder();
  }

  function moveAdjacent(keys, key, step) {
    const index = keys.indexOf(key);
    const next = index + step;
    if (index < 0 || next < 0 || next >= keys.length) return false;
    [keys[index], keys[next]] = [keys[next], keys[index]];
    return true;
  }

  function bindPageReorder(container) {
    if (!state.overviewEditing) return;
    // The grip is decorative inside a native page button. Keep Enter/Space
    // for navigation and bind reordering to that same tab stop.
    const pages = () => [...container.querySelectorAll("[data-page-key]")];
    pages().forEach((item) => {
      const key = item.dataset.pageKey;
      item.setAttribute("aria-label", item.title);
      item.setAttribute("aria-keyshortcuts", "Shift+ArrowUp Shift+ArrowDown");
      item.setAttribute("aria-describedby", "overviewEditHint");
      item.title += " · Shift+Up/Down to reorder";
      item.addEventListener("keydown", (event) => {
        if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const keys = pages().map((node) => node.dataset.pageKey);
        if (!moveAdjacent(keys, key, event.key === "ArrowUp" ? -1 : 1)) return;
        mergeVisiblePageOrder(keys);
        renderNav();
        pages().find((node) => node.dataset.pageKey === key)?.focus();
      });
    });
    container.querySelectorAll("[data-page-drag]").forEach((handle) => {
      handle.onclick = (event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      handle.addEventListener("pointerdown", (event) => startPageReorder(event, handle));
    });
  }

  // Pointer moves can arrive faster than paint. Snapshot geometry before any
  // preview writes; scroll is the only offset that changes during a gesture.
  function trackGesture(event, scroller, update, finish) {
    event.preventDefault();
    event.stopPropagation();
    const { target, pointerId, clientX, clientY } = event;
    const profile = activeOverviewProfile();
    const bounds = scroller.getBoundingClientRect();
    const startScroll = scroller.scrollTop;
    // The absolute drag preview can extend the scrollable overflow. Don't
    // chase it indefinitely; only a real resize should grow the scroll range.
    const limit = target.closest("[data-overview-resize]") ? Infinity : scroller.scrollHeight - scroller.clientHeight;
    const controller = new AbortController();
    const { signal } = controller;
    let pointer = event;
    let active = false;
    let pending = 0;
    const valid = () => target.isConnected && state.overviewEditing && activeOverviewProfile() === profile;
    const paint = (released = false) => {
      if (!valid()) return cancel();
      const dx = pointer.clientX - clientX;
      const dy = pointer.clientY - clientY;
      if (!active && Math.hypot(dx, dy) < 5) return;
      active = true;
      const scroll = scroller.scrollTop;
      if (!released) {
        // A finger held at an edge should be able to reach offscreen cards.
        // The scroll event schedules another paint only if we actually moved.
        const edge = 48;
        const speed = Math.max(0, pointer.clientY - bounds.bottom + edge)
          - Math.max(0, bounds.top + edge - pointer.clientY);
        if (speed) scroller.scrollTop = Math.min(limit, scroll + Math.max(-16, Math.min(16, speed / 3)));
      }
      update(dx, dy, scroll - startScroll);
    };
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(() => {
        pending = 0;
        paint();
      });
    };
    const end = (commit) => {
      controller.abort();
      cancelAnimationFrame(pending);
      cancelGesture = null;
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      finish(commit && active);
      if (deferredRefresh) {
        deferredRefresh = false;
        queueMicrotask(refreshCards);
      }
    };
    const cancel = () => end(false);
    cancelGesture = cancel;
    // Untrusted synthetic pointer events have no active pointer to capture.
    if (event.isTrusted) target.setPointerCapture(pointerId);
    document.addEventListener("pointermove", (next) => {
      if (next.pointerId !== pointerId) return;
      pointer = next;
      schedule();
    }, { signal });
    document.addEventListener("pointerup", (next) => {
      if (next.pointerId !== pointerId) return;
      if (!valid()) return cancel();
      pointer = next;
      paint(true);
      end(true);
    }, { signal });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      document.addEventListener(type, (next) => {
        if (next.pointerId === pointerId) cancel();
      }, { signal });
    }
    document.addEventListener("keydown", (key) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    }, { capture: true, signal });
    scroller.addEventListener("scroll", schedule, { signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("resize", cancel, { signal });
    window.addEventListener("pagehide", cancel, { signal });
  }

  function startPageReorder(event, handle) {
    if (cancelGesture || event.button !== 0 || !event.isPrimary) return;
    const item = handle.closest("[data-page-key]");
    const pages = [...item.parentElement.querySelectorAll("[data-page-key]")];
    const original = pages.indexOf(item);
    pages.splice(original, 1);
    if (!pages.length) return;
    const centers = pages.map((node) => {
      const rect = node.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    let index = original;
    let marker;
    trackGesture(event, item.closest(".rail, .mobile-menu"), (_, dy, scroll) => {
      const next = centers.filter((center) => center < event.clientY + dy + scroll).length;
      if (next === index) return;
      index = next;
      item.classList.toggle("page-dragging", index !== original);
      marker?.classList.remove("page-drop-before", "page-drop-after");
      if (index === original) return;
      marker = pages[index] || pages.at(-1);
      marker.classList.add(pages[index] ? "page-drop-before" : "page-drop-after");
    }, (commit) => {
      item.classList.remove("page-dragging");
      marker?.classList.remove("page-drop-before", "page-drop-after");
      if (!commit || index === original) return;
      pages.splice(index, 0, item);
      mergeVisiblePageOrder(pages.map((node) => node.dataset.pageKey));
      renderNav();
    });
  }

  const inventories = new Map();
  const mounted = new Map();
  const pending = new Map();
  const failed = new Set();
  const stale = new Set();
  let filter = "";
  let deferredRefresh = false;
  let localSeed;

  function refreshCards() {
    if (state.app || !dashboardIdFromView(state.view) || !global.__orqellaSessionReady) return;
    if (cancelGesture) deferredRefresh = true;
    else renderDashboard();
  }

  // Fetch only referenced machines until the picker opens. Bound parallel
  // requests and forget outstanding reads when leaving the workspace.
  function loadInventories() {
    if (localSeed !== state.localModules) {
      localSeed = state.localModules;
      inventories.set("local", localSeed);
      stale.delete("local");
      pending.get("local")?.abort();
      pending.delete("local");
    }
    const wanted = new Set(Object.keys(state.overviewPrefs).filter(key =>
      state.overviewPrefs[key] && key.includes(":")).map(key => key.split(":")[0]));
    for (const node of state.nodes) {
      const id = node.id;
      if (node.access_denied || node.online === false) continue;
      if ((id !== "local" && !state.overviewEditing && !wanted.has(id)) || (inventories.has(id) && !stale.has(id)) ||
          pending.has(id) || pending.size >= 4 || failed.has(id)) continue;
      const request = new AbortController();
      pending.set(id, request);
      global.OrqellaApi.target(id).modules(request.signal).then(items => {
        if (request.signal.aborted) return;
        inventories.set(id, items);
        stale.delete(id);
      }, () => {
        if (!request.signal.aborted) failed.add(id);
      }).finally(() => {
        if (pending.get(id) !== request) return;
        pending.delete(id);
        refreshCards();
      });
    }
  }

  function nodesChanged(previous) {
    const signature = nodes => JSON.stringify(nodes.map(n => [n.id, n.name, n.online, n.access_denied, !!n.wake]));
    const changed = signature(previous) !== signature(state.nodes);
    // An explicitly referenced module can be installed or re-enabled
    // without the machine itself changing online state. Keep the remaining
    // inventory while revalidating so implicit local cards retain their DOM.
    for (const card of visibleOverviewModules()) {
      if (card.module || card.node.missing || card.node.online === false || card.node.access_denied) continue;
      if (!pending.has(card.node.id)) stale.add(card.node.id);
    }
    const retry = failed.size !== 0 || stale.size !== 0;
    failed.clear();
    if (changed || retry) refreshCards();
  }

  function sourceName(node) {
    return node.name && state.nodes.some(n => n.id !== node.id && n.name === node.name)
      ? `${node.name} (${node.id})` : node.name || node.id;
  }

  // Only the grid sees a qualified `id`. Keep the transport module untouched.
  function cardGroups() {
    const groups = new Map();
    for (const node of state.nodes) {
      const group = { node, cards: new Map() };
      groups.set(node.id, group);
      if (node.access_denied || node.online === false) continue;
      for (const module of inventories.get(node.id) || []) {
        if (!module.enabled || !module.has_overview || !moduleUsable(module) ||
            (module.remote_node || "local") !== node.id) continue;
        const id = moduleKey(module);
        group.cards.set(id, { id, module, node, name: module.name, shown: overviewVisible(module),
          overview_height: module.overview_height, overview_width: module.overview_width });
      }
    }
    for (const [id, shown] of Object.entries(state.overviewPrefs)) {
      if (!shown) continue;
      const [owner, name] = id.includes(":") ? id.split(":") : ["local", id];
      if (!groups.has(owner)) groups.set(owner, { node: { id: owner, name: owner, missing: true }, cards: new Map() });
      const { cards, node } = groups.get(owner);
      if (cards.has(id)) continue;
      const reason = node.missing ? "Machine not connected" : node.access_denied ? "Access denied"
        : node.online === false ? "Machine offline" : pending.has(owner) ? "Connecting…"
        : failed.has(owner) ? "Inventory unavailable" : "Card unavailable";
      const previous = mounted.get(id)?.module;
      cards.set(id, { id, name: previous?.name || name, node, shown: true, reason,
        overview_width: previous?.overview_width, overview_height: previous?.overview_height });
    }
    return [...groups.values()];
  }

  function overviewEditorTools() {
    const groups = cardGroups().map(({ node, cards }) => {
      const status = node.access_denied ? "Access denied" : node.online === false ? "Offline"
        : node.missing ? "Not connected" : failed.has(node.id) ? "Unavailable" : !inventories.has(node.id) ? "Connecting…" : "";
      const picks = orderedOverviewModules([...cards.values()]).map(card =>
        `<label class="overview-pick"><input type="checkbox" data-overview-toggle="${esc(card.id)}" ${card.shown ? "checked" : ""}><span>${esc(card.name)}</span></label>`).join("");
      return `<section class="overview-machine"><b title="${esc(node.id)}">${esc(sourceName(node))}</b>
        <span class="small muted">${esc(status || (!picks ? "No enabled cards" : ""))}</span>
        <div class="overview-picker">${picks}</div></section>`;
    }).join("");
    return `<div class="overview-editor"><input class="field" type="search" id="overviewFilter" placeholder="Search cards and machines" aria-label="Search cards and machines">
      <div class="overview-groups">${groups}</div></div>`;
  }

  function overviewCardElements(grid) {
    return new Map(
      [...grid.querySelectorAll("[data-overview-card]")]
        .map((card) => [card.dataset.overviewCard, card]),
    );
  }

  function visibleOverviewModules(profile = activeOverviewProfile()) {
    return orderedOverviewModules(cardGroups().flatMap(group =>
      [...group.cards.values()].filter(card => card.shown)), profile);
  }

  function paintCardSize(card, width, height, compact) {
    card.style.setProperty("--overview-card-width", width);
    card.style.setProperty("--overview-card-height", height);
    const badge = card.querySelector("[data-overview-size]");
    const label = compact ? `${height} rows` : `${width} × ${height}`;
    if (badge && badge.textContent !== label) badge.textContent = label;
  }

  // A committed step only changes grid coordinates/order. Keep the controls,
  // focus and live iframe documents attached, including during key repeat.
  function positionOverviewGrid(grid, columns = Number(grid.dataset.overviewColumns)) {
    const compact = overviewCompact();
    const profile = activeOverviewProfile();
    const modules = visibleOverviewModules(profile);
    const placements = compact ? null : resolveOverviewPlacements(modules, columns, profile);
    if (Number(grid.dataset.overviewColumns) !== columns) {
      grid.style.setProperty("--overview-columns", columns);
      grid.dataset.overviewColumns = String(columns);
    }
    const cards = overviewCardElements(grid);
    modules.forEach((module, index) => {
      const card = cards.get(module.id);
      if (!card) return;
      // insertBefore/append would reload every moved iframe. Older WebViews
      // can still reorder the grid visually without disturbing the document.
      if (!grid.moveBefore) card.style.order = index;
      else if (grid.children[index] !== card) grid.moveBefore(card, grid.children[index]);
      const placement = placements?.get(module.id) || overviewCardSize(module, profile, true);
      card.style.setProperty("--overview-x", placement.x ?? 0);
      card.style.setProperty("--overview-y", placement.y ?? 0);
      paintCardSize(card, placement.width, placement.height, compact);
    });
  }

  function bindOverviewGridResize(grid, profile, compact) {
    if (state.overviewResizeHandler) {
      window.removeEventListener("resize", state.overviewResizeHandler);
      state.overviewResizeHandler = null;
    }
    state.overviewResizeObserver?.disconnect?.();
    state.overviewResizeObserver = null;
    if (!grid) return;
    if (compact) return positionOverviewGrid(grid, 1);
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 13;
    let width = grid.getBoundingClientRect().width;
    positionOverviewGrid(grid, resolveOverviewColumns(profile.columns, width, gap));
    const resize = (nextWidth) => {
      // Ignore height-only notifications from the live resize preview.
      if (nextWidth === width || !grid.isConnected || !nextWidth || overviewCompact()) return;
      width = nextWidth;
      const columns = resolveOverviewColumns(profile.columns, width, gap);
      if (columns !== Number(grid.dataset.overviewColumns)) {
        cancelGesture?.();
        positionOverviewGrid(grid, columns);
      }
    };
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(([entry]) => resize(entry.contentRect.width));
      observer.observe(grid);
      state.overviewResizeObserver = observer;
      return;
    }
    const handler = () => resize(grid.getBoundingClientRect().width);
    window.addEventListener("resize", handler);
    state.overviewResizeHandler = handler;
  }

  const gridViews = new WeakMap();

  function createOverviewCard(grid, item) {
    const card = document.createElement("article");
    card.className = "overview-card";
    card.dataset.overviewCard = item.id;
    card.innerHTML = `<div class="overview-card-head"></div><div class="module-disconnected" role="status" hidden></div>`;
    grid.appendChild(card);
    return card;
  }

  function retire(id) {
    const view = mounted.get(id);
    mounted.delete(id);
    view?.dispose();
  }

  function updateTheme(theme) {
    for (const view of mounted.values()) view.update({ theme });
  }

  function reconcileCard(card, item) {
    const { id, module, node } = item;
    const notice = card.querySelector("[role=status]");
    function status(text, action, run) {
      notice.hidden = !text;
      notice.textContent = text;
      if (!action) return;
      const button = document.createElement("button");
      button.className = "button small-button";
      button.textContent = action;
      button.onclick = async () => {
        button.disabled = true;
        try { await run(); }
        catch (error) { toast("Could not open card", error.message, "bad"); }
        finally { button.disabled = false; }
      };
      notice.append(" ", button);
    }
    // On transient loss leave the document and its edits attached. The kit
    // pauses its channels and verifies grants before resuming.
    if (node.access_denied || node.missing) retire(id);
    if (mounted.has(id)) return;
    if (!module) {
      const wake = node.online === false && !node.access_denied && node.wake;
      status(item.reason, wake ? "Wake" : null, async () => {
        if (await wakeCard(node)) refreshCards();
      });
      return;
    }
    status("");
    try {
      const view = mountCard(card, node, module, id, event => {
        if (!card.isConnected) return;
        if (event.type === "paused") {
          status("Connection interrupted. Access paused.", node.wake && "Wake", () => wakeCard(node));
        } else if (event.type === "resumed" || event.type === "ready") status("");
        else if (event.type === "timeout" || event.type === "error") {
          status("Card did not start.", "Retry", () => {
            if (confirm("Restart this card? Unsaved work will be lost.")) view.navigate("/");
          });
        } else if (event.type === "unavailable") {
          mounted.delete(id);
          pending.get(node.id)?.abort();
          pending.delete(node.id);
          if (event.withdrawal) inventories.delete(node.id);
          else if (inventories.has(node.id)) {
            inventories.set(node.id, inventories.get(node.id).filter(item => item.id !== module.id));
          }
          if (!event.withdrawal) stale.add(node.id);
          failed.add(node.id);
          status(event.withdrawal ? "Machine access ended." : "Card disabled or removed.");
          queueMicrotask(refreshCards);
        } else if (event.type === "replaced") {
          status(`Disconnected · ${event.version} available. Copy any unsaved work.`, "Reopen", async () => {
            if (!confirm("Reopen this card? Unsaved work will be lost.")) return;
            const next = await event.review();
            if (mounted.get(id)?.frame !== view.frame || moduleKey(next) !== id) return;
            const items = inventories.get(node.id);
            const index = items?.findIndex(m => m.id === next.id) ?? -1;
            if (index < 0) throw new Error("Refresh the module list first.");
            items[index] = next;
            retire(id);
            refreshCards();
          });
        }
      });
      view.frame.dataset.overviewFrame = id;
      view.frame.scrolling = "no";
      mounted.set(id, { ...view, module });
    } catch {
      status("Card unavailable on this client.");
    }
  }

  function clearCards() {
    for (const id of mounted.keys()) retire(id);
  }

  function unmount() {
    cancelGesture?.();
    bindOverviewGridResize(null);
    clearCards();
    for (const request of pending.values()) request.abort();
    pending.clear();
    inventories.clear();
    localSeed = undefined;
    deferredRefresh = false;
    failed.clear();
    stale.clear();
    filter = "";
    state.overviewEditing = false;
  }

  function renderDashboard() {
    cancelGesture?.();
    const root = $("coreView");
    const scrollTop = root.scrollTop;
    const dashboard = activeDashboard();
    let grid = root.querySelector(".overview-grid");
    const view = gridViews.get(grid);
    const focused = document.activeElement;
    const focusId = focused?.id;
    const focusedKey = focused?.dataset.overviewToggle;
    const pickerScroll = root.querySelector(".overview-groups")?.scrollTop || 0;
    for (const owner of new Set([...pending.keys(), ...inventories.keys(), ...stale])) {
      const node = state.nodes.find(n => n.id === owner);
      if (node && !node.access_denied && node.online !== false) continue;
      pending.get(owner)?.abort();
      pending.delete(owner);
      inventories.delete(owner);
      stale.delete(owner);
    }
    if (dashboard) loadInventories();
    const modules = dashboard ? visibleOverviewModules() : [];
    const reuse = modules.length > 0 && view?.dashboardId === dashboard.id;
    if (!reuse) {
      clearCards();
    } else {
      const keep = new Set(modules.map((module) => module.id));
      for (const [id, card] of overviewCardElements(grid)) {
        if (keep.has(id)) continue;
        retire(id);
        card.remove();
      }
    }
    if (!dashboard) {
      bindOverviewGridResize(null);
      state.overviewEditing = false;
      root.innerHTML = `<div class="stack"><div class="empty"><h2>No boards yet</h2><p>Create one in <b>Settings → Boards</b> to arrange app cards alongside Home.</p></div></div>`;
      return;
    }
    const editing = state.overviewEditing;
    const compact = overviewCompact();
    const profile = activeOverviewProfile();
    const dashboardName = dashboard.name || "Dashboard";
    const hasOptions = state.nodes.length > 1 || modules.length || cardGroups().some(group => group.cards.size);
    if (editing) ensureOverviewPositions(modules, profile, compact);
    const authoredColumns = state.overviewLayout.profiles.desktop.columns;
    const arrows = compact ? "Up/Down" : "arrow keys";
    const shortcuts = compact ? "ArrowUp ArrowDown" : "ArrowUp ArrowDown ArrowLeft ArrowRight";
    const empty = state.modulesError
      ? `<div class="empty"><h2>Modules unavailable</h2><p>${esc(state.modulesError)}</p></div>`
      : hasOptions
        ? `<div class="empty"><h2>No cards shown</h2><p>Choose cards while editing ${esc(dashboardName)}.</p></div>`
        : `<div class="empty"><h2>No overview cards</h2><p>No enabled module defines an overview card.</p></div>`;
    const editbar = editing
      ? `<div class="overview-editbar" role="toolbar" aria-label="Edit ${esc(dashboardName)} layout"><span class="overview-edit-hint" id="overviewEditHint">Drag or use ${arrows} on a card grip to move or corner to resize · Drag page tabs or use Shift+Up/Down to reorder · Esc to finish</span><div class="overview-edit-actions"><label class="overview-columns">Columns <input type="number" min="1" max="${OVERVIEW_MAX_COLUMNS}" value="${authoredColumns}" id="overviewEditColumns" aria-label="Dashboard grid columns"></label><button type="button" class="button ghost small-button" id="overviewEditReset">Reset</button><button type="button" class="button small-button" id="overviewEditDone">Done</button></div></div>`
      : "";
    const editToggle = hasOptions && !editing
      ? `<div class="overview-toolbar"><button type="button" class="overview-edit-button" id="overviewEditToggle" aria-label="Edit ${esc(dashboardName)} layout" title="Edit ${esc(dashboardName)} layout">✎ Edit</button></div>`
      : "";
    const editor = editing ? overviewEditorTools() : "";
    // Done focuses Edit, then loads shared layouts. Leave that focused button
    // in place when the response only changes the grid.
    const keepToggle = reuse && editToggle && view.editToggle === editToggle;
    if (!reuse) {
      root.innerHTML = `<div class="stack overview-stack">${modules.length ? `<div class="overview-grid"></div>` : empty}</div>`;
      grid = root.querySelector(".overview-grid");
      if (grid) bindOverviewEditing(root);
    } else if (!keepToggle) {
      while (grid.nextElementSibling) grid.nextElementSibling.remove();
    }
    if (!keepToggle) root.firstElementChild.insertAdjacentHTML("beforeend", editbar + editor + editToggle);
    if (grid) gridViews.set(grid, { dashboardId: dashboard.id, editing, compact, editToggle });
    const cards = grid && overviewCardElements(grid);
    modules.forEach((module) => {
      const card = cards.get(module.id) || createOverviewCard(grid, module);
      reconcileCard(card, module);
      const frame = mounted.get(module.id)?.frame;
      card.classList.toggle("is-editing", editing);
      if (editing && frame) frame.tabIndex = -1;
      else frame?.removeAttribute("tabindex");
      if (cards.has(module.id) && editing && view.editing && compact === view.compact && card.contains(focused)) return;
      const source = sourceName(module.node);
      const label = `${module.name} · ${source}`;
      const icon = module.module && moduleIconUrl(module.module);
      card.querySelector(".overview-card-head").innerHTML = `
        <div class="overview-card-name" title="${esc(label)} (${esc(module.node.id)})">${editing ? `<button type="button" class="overview-drag-handle" aria-label="Move ${esc(label)}" aria-keyshortcuts="${shortcuts}" aria-describedby="overviewEditHint" title="Drag or use ${arrows} to move">⠿</button>` : ""}<span class="overview-glyph">${icon ? `<img src="${esc(icon)}" alt="">` : "◇"}</span><b>${esc(module.name)}</b><span class="overview-source">${esc(source)}</span></div>
        <div class="overview-card-actions">${editing ? `<span class="overview-size-badge" data-overview-size></span>` : (module.module?.has_page && pageVisible(module.module) ? `<button class="overview-open" aria-label="Open ${esc(label)}" data-open-module="${esc(module.id)}">Open</button>` : "")}</div>`;
      const open = card.querySelector("[data-open-module]");
      if (open) open.onclick = () => selectModule(module.module).catch(error => toast("Could not open module", error.message, "bad"));
      card.querySelector("[data-overview-resize]")?.remove();
      if (editing) card.insertAdjacentHTML("beforeend", `<button type="button" class="overview-resize-handle" data-overview-resize="${esc(module.id)}" aria-label="Resize ${esc(label)}" aria-keyshortcuts="${shortcuts}" aria-describedby="overviewEditHint" title="Drag or use ${arrows} to resize">⌟</button>`);
    });
    if (editing) {
      const search = $("overviewFilter");
      search.value = filter;
      search.oninput = () => {
        filter = search.value;
        const query = filter.trim().toLowerCase();
        for (const group of root.querySelectorAll(".overview-machine")) {
          const title = group.querySelector("b");
          const match = `${title.textContent} ${title.title}`.toLowerCase().includes(query);
          for (const pick of group.querySelectorAll(".overview-pick")) {
            pick.hidden = !match && !`${pick.textContent} ${pick.firstChild.dataset.overviewToggle}`.toLowerCase().includes(query);
          }
          group.hidden = !match && !group.querySelector(".overview-pick:not([hidden])");
        }
      };
      search.oninput();
      root.querySelector(".overview-groups").scrollTop = pickerScroll;
      if (focusId === search.id) {
        search.focus({ preventScroll: true });
        search.setSelectionRange(focused.selectionStart, focused.selectionEnd);
      }
    } else filter = "";
    root.querySelectorAll("[data-overview-toggle]").forEach((input) => input.onchange = () => {
      const id = input.dataset.overviewToggle;
      setOverviewVisible(id, input.checked);
      renderDashboard();
      const replacement = [...root.querySelectorAll("[data-overview-toggle]")].find((node) => node.dataset.overviewToggle === id);
      replacement?.focus({ preventScroll: true });
    });
    if (focusedKey) [...root.querySelectorAll("[data-overview-toggle]")].find(input =>
      input.dataset.overviewToggle === focusedKey)?.focus({ preventScroll: true });
    if (!keepToggle) $("overviewEditToggle")?.addEventListener("click", (event) => {
      setOverviewEditing(true);
      if (!event.detail) root.querySelector(".overview-drag-handle, [data-overview-toggle]")?.focus();
    });
    $("overviewEditDone")?.addEventListener("click", () => setOverviewEditing(false));
    $("overviewEditReset")?.addEventListener("click", resetOverviewLayout);
    $("overviewEditColumns")?.addEventListener("change", (event) => setOverviewColumns(event.target.value));
    bindOverviewGridResize(grid, profile, compact);
    root.scrollTop = scrollTop;
  }

  function bindOverviewEditing(root) {
    const grid = root.querySelector(".overview-grid");
    if (!grid) return;
    grid.addEventListener("keydown", (event) => {
      if (state.overviewEditing && !cancelGesture) editCardByKey(event, grid);
    });
    grid.addEventListener("pointerdown", (event) => {
      if (!state.overviewEditing || cancelGesture || event.button !== 0 || !event.isPrimary) return;
      const handle = event.target.closest(".overview-card-head, [data-overview-resize]");
      if (!handle) return;
      const id = handle.closest("[data-overview-card]").dataset.overviewCard;
      const start = handle.matches("[data-overview-resize]") ? startCardResize : startCardDrag;
      start(event, id, grid);
    });
  }

  function editCardByKey(event, grid) {
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const resize = event.target.matches("[data-overview-resize]");
    if (!resize && !event.target.matches(".overview-drag-handle")) return;
    const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
    const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
    const compact = overviewCompact();
    if (!dy && (!dx || compact)) return;
    event.preventDefault();

    const id = event.target.closest("[data-overview-card]").dataset.overviewCard;
    const placements = overviewVisiblePlacements(grid);
    const self = placements.find((entry) => entry.id === id);
    const profile = activeOverviewProfile();
    const columns = Number(grid.dataset.overviewColumns);
    if (resize) {
      const width = self.width + dx;
      const height = self.height + dy;
      if (height < 1 || height > OVERVIEW_MAX_ROWS) return;
      if (!compact && !overviewCanPlace(placements, id, self.x, self.y, width, height, columns)) return;
      commitOverviewCardSize(self, width, height, columns);
    } else if (compact) {
      const ids = placements.map((entry) => entry.id);
      if (!moveAdjacent(ids, id, dy)) return;
      overviewMergeVisibleOrder(ids);
      saveOverviewLayout();
    } else {
      const target = { x: self.x + dx, y: self.y + dy };
      if (target.x < 0 || target.x + self.width > columns || target.y < 0) return;
      const drop = overviewDropPlacement(placements, id, target, self.width, self.height, self, columns);
      commitOverviewDrop(id, drop, profile, overviewCardPosition({ id }, profile, false), columns);
    }
    positionOverviewGrid(grid);
    event.target.scrollIntoView({ block: "nearest" });
  }

  function overviewVisiblePlacements(grid) {
    const cards = [...grid.querySelectorAll("[data-overview-card]")];
    if (!grid.moveBefore) cards.sort((a, b) => Number(a.style.order) - Number(b.style.order));
    return cards.map((card) => ({
      id: card.dataset.overviewCard,
      x: Number(card.style.getPropertyValue("--overview-x")) || 0,
      y: Number(card.style.getPropertyValue("--overview-y")) || 0,
      width: Number(card.style.getPropertyValue("--overview-card-width")) || 1,
      height: Number(card.style.getPropertyValue("--overview-card-height")) || 3,
      card,
    }));
  }

  function overviewGridMetrics(grid) {
    const columns = Number(grid.dataset.overviewColumns)
      || Number(grid.style.getPropertyValue("--overview-columns"))
      || OVERVIEW_DEFAULT_COLUMNS;
    const style = getComputedStyle(grid);
    const gapX = parseFloat(style.columnGap) || 13;
    const gapY = parseFloat(style.rowGap) || 13;
    const rect = grid.getBoundingClientRect();
    const columnWidth = (rect.width - gapX * (columns - 1)) / columns;
    const rowHeight = parseFloat(style.gridAutoRows) || OVERVIEW_ROW_UNIT;
    return { columns, gapX, gapY, rect, columnWidth, rowHeight };
  }

  function overviewIntersectionArea(a, b) {
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return width > 0 && height > 0 ? width * height : 0;
  }

  function overviewCanPlace(placements, id, x, y, width, height, columns) {
    if (x < 0 || y < 0 || width < 1 || height < 1) return false;
    if (x + width > columns) return false;
    const candidate = { x, y, width, height };
    return !placements.some((entry) => entry.id !== id && overviewCellsOverlap(candidate, entry));
  }

  function overviewMaxWidth(placements, id, x, y, proposed, height, columns) {
    for (let width = proposed; width >= 1; width -= 1) {
      if (overviewCanPlace(placements, id, x, y, width, height, columns)) return width;
    }
    return 1;
  }

  function overviewMaxHeight(placements, id, x, y, width, proposed, columns) {
    for (let height = proposed; height >= 1; height -= 1) {
      if (overviewCanPlace(placements, id, x, y, width, height, columns)) return height;
    }
    return 1;
  }

  function overviewDropPlacement(placements, id, target, width, height, original, columns) {
    const candidate = { x: target.x, y: target.y, width, height };
    const overlaps = placements.filter((entry) => entry.id !== id && overviewCellsOverlap(candidate, entry));
    if (!overlaps.length) return { kind: "move", target };
    const other = overlaps.sort((a, b) =>
      overviewIntersectionArea(b, candidate) - overviewIntersectionArea(a, candidate)
    )[0];
    const others = placements.filter((entry) => entry.id !== id && entry.id !== other.id);
    const fits = overviewCanPlace(others, id, other.x, other.y, width, height, columns)
      && overviewCanPlace(others, other.id, original.x, original.y, other.width, other.height, columns);
    if (fits) return { kind: "swap", target: { x: other.x, y: other.y }, other };
    // A larger card can legitimately overlap several cards. Keep the drop as
    // a push: the dragged card lands at the pointer, and ensureOverviewPositions
    // moves the displaced cards to the next free slots.
    return { kind: "push", target, displaced: overlaps.map((entry) => entry.id) };
  }

  function overviewMergeVisibleOrder(visibleIds) {
    const profile = activeOverviewProfile();
    profile.order = global.OrqellaWorkspace.reorderCards(profile.order, visibleIds);
  }

  function overviewSyncOrderFromPositions() {
    const profile = state.overviewLayout.profiles.desktop;
    const visible = visibleOverviewModules(profile)
      .sort((a, b) => {
        const pa = overviewCardPosition(a, profile, false);
        const pb = overviewCardPosition(b, profile, false);
        return pa.y - pb.y || pa.x - pb.x;
      });
    overviewMergeVisibleOrder(visible.map((module) => module.id));
  }

  function startCardDrag(event, id, grid) {
    const placements = overviewVisiblePlacements(grid);
    const self = placements.find((entry) => entry.id === id);
    const compact = overviewCompact();
    if (!self || (compact && placements.length === 1)) return;
    const { card } = self;
    const profile = activeOverviewProfile();
    const originalAuthored = overviewCardPosition({ id }, profile, compact);
    const metrics = overviewGridMetrics(grid);
    const stepX = metrics.columnWidth + metrics.gapX;
    const stepY = metrics.rowHeight + metrics.gapY;
    const rect = card.getBoundingClientRect();
    const others = compact ? placements.filter((entry) => entry !== self).map((entry) => ({
      id: entry.id, rect: entry.card.getBoundingClientRect(),
    })) : [];
    const originalIndex = placements.indexOf(self);
    let index = originalIndex;
    const clone = document.createElement("div");
    clone.className = "overview-card overview-drag-clone";
    clone.inert = true;
    clone.appendChild(card.querySelector(".overview-card-head").cloneNode(true));
    clone.style.left = `${rect.left}px`;
    clone.style.top = `${rect.top}px`;
    clone.style.width = `${rect.width}px`;
    const preview = document.createElement("div");
    preview.className = compact ? "overview-drop-line" : "overview-drop-preview";
    if (!compact) {
      clone.style.height = `${rect.height}px`;
      preview.style.width = `${rect.width}px`;
      preview.style.height = `${rect.height}px`;
    }
    let swapCard = null;
    let dropPlacement = null;
    const clearSwap = () => {
      if (!swapCard) return;
      swapCard.classList.remove("overview-swap-target");
      swapCard.style.transform = "";
      swapCard = null;
    };
    let lastX, lastY;
    trackGesture(event, $("coreView"), (dx, dy, scroll) => {
      if (!clone.isConnected) {
        document.body.appendChild(clone);
        card.classList.add("overview-dragging");
        grid.appendChild(preview);
      }
      clone.style.transform = `translate3d(${compact ? 0 : dx}px, ${dy}px, 0)`;
      if (compact) {
        const y = event.clientY + dy + scroll;
        index = others.filter(({ rect }) => rect.top + rect.height / 2 < y).length;
        const line = others[index]?.rect.top ?? others.at(-1).rect.bottom;
        preview.hidden = index === originalIndex;
        preview.style.transform = `translateY(${line - metrics.rect.top}px)`;
        return;
      }
      const x = clampInt(self.x + Math.round(dx / stepX), 0, metrics.columns - self.width, 0);
      const y = Math.max(0, self.y + Math.round((dy + scroll) / stepY));
      if (x === lastX && y === lastY) return;
      lastX = x;
      lastY = y;
      dropPlacement = overviewDropPlacement(placements, id, { x, y }, self.width, self.height, self, metrics.columns);
      const { other, target } = dropPlacement;
      if (other?.card !== swapCard) {
        clearSwap();
        if (other) {
          swapCard = other.card;
          swapCard.classList.add("overview-swap-target");
          swapCard.style.transform = `translate(${(self.x - other.x) * stepX}px, ${(self.y - other.y) * stepY}px)`;
        }
      }
      preview.style.transform = `translate(${target.x * stepX}px, ${target.y * stepY}px)`;
    }, (commit) => {
      clone.remove();
      preview.remove();
      card.classList.remove("overview-dragging");
      clearSwap();
      if (!commit) return;
      if (compact) {
        if (index === originalIndex) return;
        const ordered = others.map((entry) => entry.id);
        ordered.splice(index, 0, id);
        overviewMergeVisibleOrder(ordered);
        saveOverviewLayout();
      } else {
        if (dropPlacement.target.x === self.x && dropPlacement.target.y === self.y) return;
        commitOverviewDrop(id, dropPlacement, profile, originalAuthored, metrics.columns);
      }
      positionOverviewGrid(grid);
    });
  }

  // Both pointer drops and keyboard steps use the rendered grid. Save the
  // authored position and resolve any displaced cards before syncing order.
  function commitOverviewDrop(id, dropPlacement, profile, originalAuthored, renderedColumns) {
    const authoredColumns = profile.columns;
    const positions = profile.positions || {};
    if (dropPlacement.kind === "swap") {
      const other = dropPlacement.other.id;
      positions[other] = { ...positions[other], ...originalAuthored };
    }
    const size = overviewCardSize(
      visibleOverviewModules(profile).find((module) => module.id === id) || { id },
      profile,
      false,
    );
    const targetX = projectOverviewSpan(dropPlacement.target.x, renderedColumns, authoredColumns, 0);
    positions[id] = {
      ...positions[id],
      x: Math.min(targetX, Math.max(0, authoredColumns - size.width)),
      y: dropPlacement.target.y,
    };
    profile.positions = positions;
    ensureOverviewPositions(visibleOverviewModules(profile), profile, false, id);
    overviewSyncOrderFromPositions();
    saveOverviewLayout();
  }

  function startCardResize(event, id, grid) {
    const compact = overviewCompact();
    const metrics = overviewGridMetrics(grid);
    const columns = metrics.columns;
    const placements = overviewVisiblePlacements(grid);
    const self = placements.find((entry) => entry.id === id);
    if (!self || !Number.isFinite(metrics.columnWidth) || metrics.columnWidth <= 0) return;
    const { card, width: startWidth, height: startHeight } = self;
    let width = startWidth;
    let height = startHeight;
    trackGesture(event, $("coreView"), (dx, dy, scroll) => {
      let proposedWidth = compact
        ? startWidth
        : clampInt(startWidth + Math.round(dx / (metrics.columnWidth + metrics.gapX)), 1, columns, startWidth);
      let proposedHeight = clampInt(startHeight + Math.round((dy + scroll) / (metrics.rowHeight + metrics.gapY)), 1, OVERVIEW_MAX_ROWS, startHeight);
      if (!compact) {
        proposedWidth = overviewMaxWidth(placements, id, self.x, self.y, proposedWidth, startHeight, columns);
        proposedHeight = overviewMaxHeight(placements, id, self.x, self.y, proposedWidth, proposedHeight, columns);
      }
      if (width === proposedWidth && height === proposedHeight) return;
      width = proposedWidth;
      height = proposedHeight;
      card.classList.add("overview-resizing");
      paintCardSize(card, width, height, compact);
    }, (commit) => {
      card.classList.remove("overview-resizing");
      if (width === startWidth && height === startHeight) return;
      if (!commit) return paintCardSize(card, startWidth, startHeight, compact);
      commitOverviewCardSize(self, width, height, columns);
      positionOverviewGrid(grid);
    });
  }

  async function toggleModule(id, enabled) {
    const node = state.node || "local";
    try {
      const { moduleAdmin } = await import("./admin.js");
      const result = await moduleAdmin(window.OrqellaApi, node).setEnabled(id, enabled);
      await refresh();
      if (result.sidecar_error) return toast("Module enabled · needs attention", result.sidecar_error, "bad");
      toast(enabled ? "Module enabled" : "Module disabled", id, "ok");
    } catch (error) { toast("Could not update module", error.message, "bad"); }
  }

  function sortedSettingsModules() {
    const modules = state.node === "local" ? state.localModules : state.modules;
    return [...(Array.isArray(modules) ? modules : [])]
      .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
  }

  function ensureSelectedSettingsModule() {
    const modules = sortedSettingsModules();
    if (!modules.some((module) => module.id === state.settingsModule)) {
      state.settingsModule = modules[0]?.id || null;
    }
    return modules;
  }

  global.OrqellaDashboard = {
    install,
    nodesChanged,
    updateTheme,
    unmount,
    renderDashboard,
    bindOverviewEditing,
    bindPageReorder,
    toggleModule,
    sortedSettingsModules,
    ensureSelectedSettingsModule,
    overviewVisible,
    setOverviewVisible,
    saveOverviewLayout,
    orderedOverviewModules,
    overviewCardSize,
    overviewCardPosition,
    overviewDropPlacement,
    ensureOverviewPositions,
    setOverviewColumns,
    resetOverviewLayout,
    setOverviewEditing,
    pageVisible,
    setPageVisible,
    savePageOrder,
    allPageKeys,
    orderedPageEntries,
  };
})(typeof window !== "undefined" ? window : globalThis);
