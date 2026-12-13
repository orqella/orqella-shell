(function (global) {
  "use strict";

  global.OrqellaPersistence = function ({ state, $, api, toast, activateDashboard, ensureDashboardPageOrder,
    saveDashboards, savePageOrder, saveViewState, onChange }) {
    const Store = window.OrqellaStore;
    const Sync = window.OrqellaSync;
    const {
      loadPagePrefs,
      loadPageOrder,
      normalizeDesktopLayout,
      normalizeMobileLayout,
      markPendingLayout,
      clearPendingLayout,
      pendingLayoutEntries,
      loadViewState,
      loadDashboards,
      sharedDashboards,
      sharedDashboardsMigrated,
      markSharedDashboardsMigrated,
      mergeSharedDashboards,
      dashboardIdFromView,
      newDashboardId,
      dashboardPageKey,
    } = Store;

    // Custom dashboard definitions and card visibility live in the daemon so
    // all clients see them. Layouts are daemon-owned too, split into independent
    // desktop and mobile profiles so one device never rewrites the other.
    let dashboardsRevision = null;

    let draft;
    let baseline;
    let layoutRevisions;
    let syncGeneration = 0;
    let savedMessage = "";
    function restoreHubState() {
      Store.useHub(state.info.config?.machine_id);
      state.node = Store.storage().getItem("orqella.node") || "local";
      const { view, module, modulePath } = loadViewState();
      Object.assign(state, { view, module, modulePath, pagePrefs: loadPagePrefs(), pageOrder: loadPageOrder() });
      draft = Sync.pending();
      const cached = loadDashboards();
      baseline = draft?.base || sharedDashboards(cached);
      layoutRevisions = draft?.layouts || {};
      dashboardsRevision = draft?.revision ?? null;
      state.dashboards = draft ? mergeSharedDashboards(cached, draft.dashboards) : cached;
      const selected = state.dashboards.find(d => d.id === dashboardIdFromView(view)) || state.dashboards[0];
      if (selected) activateDashboard(selected.id);
    }
    let dashboardsLoaded = false;
    let dashboardsPushInFlight = false;
    let dashboardsPushAgain = false;
    let layoutsRevision = 0;
    let layoutsInitialized = false;
    let layoutsLoaded = false;
    let layoutSeedPending = false;
    let layoutPushRunning = false;
    const pendingLayoutPushes = new Map();

    function stageDefinitions(dashboards) {
      draft = { revision: dashboardsRevision, base: baseline, dashboards, layouts: layoutRevisions };
      syncGeneration++;
      return Sync.persist(draft);
    }

    function saveSharedDashboards(message = "") {
      saveDashboards();
      savedMessage = message;
      stageDefinitions(sharedDashboards(state.dashboards));
      void pushSharedDashboards();
    }

    function syncStatus(text, retry) {
      const status = $("dashboardSync");
      status.hidden = !text;
      status.textContent = text;
      if (retry) {
        const button = document.createElement("button");
        button.className = "button small-button";
        button.textContent = "Retry";
        button.onclick = retry;
        status.append(" ", button);
      }
    }

    function confirmSaved() {
      if (draft || layoutPushRunning || pendingLayoutPushes.size || pendingLayoutTargets().length) return;
      syncStatus("");
      if (savedMessage) toast(savedMessage, "Saved on this hub", "ok");
      savedMessage = "";
    }

    function forgetLayouts(id) {
      for (const profile of ["desktop", "mobile"]) {
        pendingLayoutPushes.delete(`${id}\u0000${profile}`);
        clearPendingLayout(id, profile);
      }
    }

    async function putSharedDashboards(dashboards, { quiet = false, migrate = false } = {}) {
      if (dashboardsPushInFlight) {
        dashboardsPushAgain = true;
        return false;
      }
      if (!draft) stageDefinitions(dashboards);
      dashboardsPushInFlight = true;
      syncStatus("Saving dashboards…");
      try {
        let saved;
        for (let attempt = 0; ; attempt++) {
          try {
            // Revision zero is a real document, not a fallback for a failed GET.
            if (dashboardsRevision === null) throw Object.assign(new Error("Refresh required"), { status: 409 });
            saved = await api("/api/v1/dashboards", {
              method: "PUT",
              body: JSON.stringify({ dashboards, revision: dashboardsRevision }),
            });
            if (!Array.isArray(saved?.dashboards) || !Number.isSafeInteger(saved.revision)) {
              throw new Error("The hub did not confirm the dashboard save.");
            }
            break;
          } catch (error) {
            if (error.status !== 409 || attempt >= 3) throw error;
            const latest = await api("/api/v1/dashboards", { cache: "no-store" });
            const changed = baseline.filter(({ id }) =>
              stableJson(layoutRevisions[id]) !== stableJson(latest.layoutRevisions?.[id])).map(d => d.id);
            const pending = pendingLayoutTargets();
            const merged = Sync.merge(baseline, draft.dashboards, latest.dashboards, changed, pending.map(d => d.id));
            baseline = latest.dashboards;
            dashboardsRevision = latest.revision;
            dashboards = merged.dashboards;
            dashboardsPushAgain = false;
            for (const conflict of merged.conflicts) {
              if (conflict.deleted) {
                savedMessage = "";
                toast("Deletion paused", `${conflict.name} changed on another device. Review before deleting.`, "bad");
              } else {
                duplicateLayout(conflict.id, conflict.copy);
                forgetLayouts(conflict.id);
                toast("Both edits kept", `${conflict.name || "Remote deletion"} · local changes in ${conflict.copy.name}`);
              }
            }
            // Adopt the new geometry and its revision together. Keep every
            // unsent profile paired with the revision it was actually based on.
            const layouts = structuredClone(latest.layouts || {});
            const revisions = structuredClone(latest.layoutRevisions || {});
            for (const { id, profile, revision } of pendingLayoutTargets()) {
              if (layouts[id]) delete layouts[id][profile];
              revisions[id] = { ...revisions[id], [profile]: revision || 0 };
            }
            layoutRevisions = revisions;
            stageDefinitions(dashboards);
            applySharedDashboards(dashboards, { layouts });
            if (stableJson(dashboards) === stableJson(latest.dashboards)) {
              saved = latest;
              break;
            }
          }
        }
        dashboardsLoaded = true;
        baseline = sharedDashboards(saved.dashboards);
        const revision = Number(saved?.revision);
        if (Number.isFinite(revision)) {
          dashboardsRevision = revision;
        }
        if (dashboardsPushAgain) stageDefinitions(sharedDashboards(state.dashboards));
        else {
          draft = null;
          Sync.persist(null);
          confirmSaved();
        }
        if (migrate) markSharedDashboardsMigrated();
        return true;
      } catch (error) {
        const persisted = Sync.persist(draft);
        syncStatus(`${persisted && draft ? "Saved on this device only" : "Not saved on the hub"}. ${error.message}`, () => pushSharedDashboards());
        if (!quiet) toast("Could not sync dashboards", error.message, "bad");
        return false;
      } finally {
        dashboardsPushInFlight = false;
        if (dashboardsPushAgain) {
          dashboardsPushAgain = false;
          void pushSharedDashboards();
        } else if (!draft && pendingLayoutPushes.size) {
          void flushDashboardLayoutPushes();
        }
      }
    }

    async function pushSharedDashboards({ quiet = false } = {}) {
      return putSharedDashboards(draft?.dashboards || sharedDashboards(state.dashboards), { quiet });
    }

    function duplicateLayout(id, copy) {
      const source = state.dashboards.find(d => d.id === id);
      if (!source) return;
      state.dashboards.push({ ...copy, layout: structuredClone(source.layout) });
      for (const profile of ["desktop", "mobile"]) {
        queueDashboardLayoutPush(copy.id, profile);
      }
    }

    function dashboardLayout(id, profile) {
      const dashboard = state.dashboards.find((entry) => entry.id === id);
      if (!dashboard) return null;
      return profile === "mobile" ? dashboard.layout.profiles.mobile : dashboard.layout.profiles.desktop;
    }

    function queueDashboardLayoutPush(id, profile, { quiet = false, pending = true } = {}) {
      if (profile !== "desktop" && profile !== "mobile") return;
      if (!dashboardLayout(id, profile)) return;
      if (pending) markPendingLayout(id, profile, layoutRevisions[id]?.[profile] || 0);
      const key = `${id}\u0000${profile}`;
      const previous = pendingLayoutPushes.get(key);
      pendingLayoutPushes.set(key, {
        id,
        profile,
        quiet: previous ? previous.quiet && quiet : quiet,
      });
      if (!draft && !dashboardsPushInFlight && !dashboardsPushAgain) void flushDashboardLayoutPushes();
    }

    async function flushDashboardLayoutPushes() {
      if (layoutPushRunning) return;
      layoutPushRunning = true;
      try {
        while (!draft && pendingLayoutPushes.size) {
          const [key, entry] = pendingLayoutPushes.entries().next().value;
          pendingLayoutPushes.delete(key);
          const layout = dashboardLayout(entry.id, entry.profile);
          if (!layout) continue;
          const revision = layoutRevisions[entry.id]?.[entry.profile] || 0;
          syncGeneration++;
          try {
            const saved = await api(
              `/api/v1/dashboards/${encodeURIComponent(entry.id)}/layout/${encodeURIComponent(entry.profile)}`,
              { method: "PUT", body: JSON.stringify({ layout, revision }) },
            );
            const next = saved.layoutRevisions?.[entry.id]?.[entry.profile] || 0;
            layoutRevisions = { ...layoutRevisions, [entry.id]: { ...layoutRevisions[entry.id], [entry.profile]: next } };
            if (!pendingLayoutPushes.has(key)) {
              clearPendingLayout(entry.id, entry.profile);
            } else markPendingLayout(entry.id, entry.profile, next);
            layoutsInitialized = true;
          } catch (error) {
            if (!layoutsInitialized) layoutSeedPending = false;
            if ([404, 409].includes(error.status)) {
              const source = state.dashboards.find(d => d.id === entry.id);
              if (source) {
                const copy = { ...source, id: newDashboardId(), name: Sync.copyName(source.name, state.dashboards) };
                duplicateLayout(entry.id, copy);
                forgetLayouts(entry.id);
                saveSharedDashboards();
                toast("Layout conflict", `Kept your layout in ${copy.name}.`);
                onChange();
              }
              pendingLayoutPushes.delete(key);
              clearPendingLayout(entry.id, entry.profile);
            } else {
              if (!draft) syncStatus(`Layout not synced. ${error.message}`, () => queuePendingLayoutTargets(pendingLayoutTargets()));
              if (!entry.quiet) toast("Layout not synced", `${error.message}. Retrying automatically.`, "bad");
            }
          }
        }
      } finally {
        layoutPushRunning = false;
        if (!draft && pendingLayoutPushes.size) void flushDashboardLayoutPushes();
        else layoutSeedPending = false;
        confirmSaved();
      }
    }

    function pendingLayoutTargets() {
      const targets = [];
      for (const entry of pendingLayoutEntries()) {
        if (!dashboardLayout(entry.id, entry.profile)) {
          clearPendingLayout(entry.id, entry.profile);
          continue;
        }
        targets.push(entry);
      }
      return targets;
    }

    function queuePendingLayoutTargets(targets) {
      for (const entry of targets) {
        queueDashboardLayoutPush(entry.id, entry.profile, { quiet: true, pending: false });
      }
    }

    /// Last-chance write for a reload/close that happens before the normal queue
    /// acknowledges. The local pending marker is the durable fallback: the next
    /// boot resumes any write that this keepalive request does not complete.
    function flushPendingLayoutsKeepalive() {
      if (!layoutsLoaded) return;
      for (const entry of pendingLayoutTargets()) {
        const layout = dashboardLayout(entry.id, entry.profile);
        if (!layout) continue;
        try {
          void fetch(
            `/api/v1/dashboards/${encodeURIComponent(entry.id)}/layout/${encodeURIComponent(entry.profile)}`,
            {
              method: "PUT",
              keepalive: true,
              credentials: "same-origin",
              headers: { "Content-Type": "application/json", "X-Orqella": "1" },
              body: JSON.stringify({ layout, revision: entry.revision || 0 }),
            },
          ).catch(() => {});
        } catch {}
      }
    }

    window.addEventListener("pagehide", flushPendingLayoutsKeepalive);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) flushPendingLayoutsKeepalive();
    });

    function saveDashboardLayout(id, profile) {
      queueDashboardLayoutPush(id, profile);
    }

    function dashboardLayoutsChanged(layouts) {
      if (!layouts || typeof layouts !== "object" || Array.isArray(layouts)) return false;
      for (const dashboard of state.dashboards) {
        const entry = layouts[dashboard.id];
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        if (entry.desktop
          && stableJson(normalizeDesktopLayout(entry.desktop)) !== stableJson(dashboard.layout.profiles.desktop)) {
          return true;
        }
        if (entry.mobile
          && stableJson(normalizeMobileLayout(entry.mobile, dashboard.layout.profiles.desktop.order)) !== stableJson(dashboard.layout.profiles.mobile)) {
          return true;
        }
      }
      return false;
    }

    function applyDashboardLayouts(layouts) {
      if (!layouts || typeof layouts !== "object" || Array.isArray(layouts)) return false;
      let changed = false;
      for (const dashboard of state.dashboards) {
        const entry = layouts[dashboard.id];
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        if (entry.desktop) {
          const next = normalizeDesktopLayout(entry.desktop);
          if (stableJson(next) !== stableJson(dashboard.layout.profiles.desktop)) {
            dashboard.layout.profiles.desktop = next;
            changed = true;
          }
        }
        if (entry.mobile) {
          const next = normalizeMobileLayout(entry.mobile, dashboard.layout.profiles.desktop.order);
          if (stableJson(next) !== stableJson(dashboard.layout.profiles.mobile)) {
            dashboard.layout.profiles.mobile = next;
            changed = true;
          }
        }
      }
      return changed;
    }

    function stableJson(value) {
      if (Array.isArray(value)) return `[${value.map((entry) => stableJson(entry)).join(",")}]`;
      if (value && typeof value === "object") {
        return `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
          .join(",")}}`;
      }
      return JSON.stringify(value);
    }

    function sharedDashboardsChanged(server) {
      return stableJson(sharedDashboards(state.dashboards)) !== stableJson(server);
    }

    function seedDashboardState(remote) {
      if (!remote.layoutsInitialized && !layoutSeedPending) {
        layoutSeedPending = true;
        for (const dashboard of state.dashboards) {
          queueDashboardLayoutPush(dashboard.id, "desktop", { quiet: true });
          queueDashboardLayoutPush(dashboard.id, "mobile", { quiet: true });
        }
      }
    }

    async function loadSharedDashboards({ rerender = true, quiet = true, initial } = {}) {
      if (dashboardsPushInFlight || dashboardsPushAgain || layoutPushRunning) return false;
      if (draft) {
        layoutsLoaded = true;
        if (!await pushSharedDashboards({ quiet })) return false;
        // The startup read predates our recovered write.
        initial = undefined;
      }
      const generation = ++syncGeneration;
      let remote;
      try {
        remote = initial === undefined
          ? await window.OrqellaApi.read("/api/v1/dashboards", { cache: "no-store" })
          : initial;
      } catch (error) {
        if (!quiet) toast("Could not load dashboards", error.message, "bad");
        return false;
      }
      if (!remote || typeof remote !== "object" || generation !== syncGeneration || draft || layoutPushRunning) return false;
      layoutsLoaded = true;
      if (state.overviewEditing) return false;
      const revision = Number(remote.revision) || 0;
      // A newer local layout can be waiting for an acknowledgement that never
      // arrived (reload, crash, offline write). Resume it and do not let this
      // poll replace it with the older server copy.
      const pendingTargets = pendingLayoutTargets();
      const hasPendingLayouts = pendingTargets.length > 0;
      if (!hasPendingLayouts) layoutRevisions = remote.layoutRevisions || {};
      else {
        for (const {id, profile, revision} of pendingTargets) {
          layoutRevisions = { ...layoutRevisions, [id]: { ...layoutRevisions[id], [profile]: revision || 0 } };
        }
        queuePendingLayoutTargets(pendingTargets);
        return false;
      }
      baseline = sharedDashboards(remote.dashboards);
      const migrate = !sharedDashboardsMigrated();
      if (!remote.initialized) {
        dashboardsLoaded = true;
        dashboardsRevision = 0;
        layoutsRevision = 0;
        layoutsInitialized = false;
        const local = sharedDashboards(state.dashboards);
        if (local.length) {
          const saved = await putSharedDashboards(local, { quiet, migrate: true });
          if (saved) {
            seedDashboardState(remote);
            return true;
          }
          return false;
        }
        markSharedDashboardsMigrated();
        seedDashboardState(remote);
        return false;
      }
      const server = Array.isArray(remote.dashboards) ? remote.dashboards : [];
      if (migrate) {
        dashboardsRevision = revision;
        // One-time upgrade path: keep dashboards that only exist in this client's
        // pre-sync local storage. Server entries win when an id or name collides.
        const local = sharedDashboards(state.dashboards);
        const additions = Sync.migrateV1(local, server);
        if (additions.length) {
          const merged = [...server, ...additions];
          const saved = await putSharedDashboards(merged, { quiet, migrate: true });
          if (!saved) return false;
          layoutsInitialized = remote.layoutsInitialized === true;
          applySharedDashboards(baseline, {
            rerender,
            layouts: remote.layouts,
          });
          layoutsRevision = dashboardsRevision;
          seedDashboardState(remote);
          return true;
        }
        markSharedDashboardsMigrated();
      }
      layoutsInitialized = remote.layoutsInitialized === true;
      // A layout write bumps the shared revision, so our own push can hide a
      // profile another device saved just before it. Compare the actual payloads
      // as well as the revision instead of trusting the counter alone.
      const remoteLayoutsChanged = dashboardLayoutsChanged(remote.layouts);
      const applyLayouts = revision !== layoutsRevision || remoteLayoutsChanged;
      const refreshDefinitions = !dashboardsLoaded
        || revision !== dashboardsRevision
        || sharedDashboardsChanged(server);
      if (!applyLayouts && !refreshDefinitions) {
        seedDashboardState(remote);
        return false;
      }
      dashboardsRevision = revision;
      dashboardsLoaded = true;
      if (applyLayouts) layoutsRevision = revision;
      applySharedDashboards(server, {
        rerender,
        layouts: applyLayouts ? remote.layouts : null,
      });
      seedDashboardState(remote);
      return true;
    }

    function mergeSharedDashboardOrder(shared) {
      const keys = (Array.isArray(shared) ? shared : [])
        .filter((dashboard) => dashboard && typeof dashboard.id === "string" && dashboard.id)
        .map((dashboard) => dashboardPageKey(dashboard.id));
      const wanted = new Set(keys);
      const next = state.pageOrder.filter((key) => !key.startsWith("dashboard:") || wanted.has(key));
      const slots = [];
      next.forEach((key, index) => {
        if (key.startsWith("dashboard:")) slots.push(index);
      });
      // Fill the existing dashboard slots in daemon order, then insert any new
      // dashboards after the last slot so their relative order is preserved.
      const assigned = keys.slice(0, slots.length);
      slots.forEach((slot, index) => {
        if (assigned[index]) next[slot] = assigned[index];
      });
      let insertAt = slots.length ? slots[slots.length - 1] + 1 : next.length;
      for (const key of keys.slice(slots.length)) {
        next.splice(insertAt, 0, key);
        insertAt += 1;
      }
      if (next.join("\u0000") !== state.pageOrder.join("\u0000")) {
        state.pageOrder = next;
        savePageOrder();
      }
    }

    function applySharedDashboards(shared, { rerender = true, layouts = null } = {}) {
      state.dashboards = mergeSharedDashboards(state.dashboards, shared);
      applyDashboardLayouts(layouts);
      mergeSharedDashboardOrder(shared);
      const viewDashboardId = dashboardIdFromView(state.view);
      if (viewDashboardId && state.dashboards.some((dashboard) => dashboard.id === viewDashboardId)) {
        activateDashboard(viewDashboardId);
      } else if (viewDashboardId) {
        state.view = "home";
        state.module = null;
        state.modulePath = "";
        saveViewState();
      } else if (state.dashboardId && !state.dashboards.some((dashboard) => dashboard.id === state.dashboardId)) {
        state.dashboardId = state.dashboards[0]?.id || null;
        if (state.dashboardId) activateDashboard(state.dashboardId);
      } else if (state.dashboardId) {
        activateDashboard(state.dashboardId);
      }
      ensureDashboardPageOrder();
      saveDashboards();
      if (rerender) onChange();
    }

    function saveSharedDashboardOrder() {
      if (!dashboardsLoaded) return;
      const rank = new Map(state.pageOrder.map((key, index) => [key, index]));
      const ordered = state.dashboards.map((dashboard, index) => ({
        dashboard,
        index,
        rank: rank.has(dashboardPageKey(dashboard.id)) ? rank.get(dashboardPageKey(dashboard.id)) : Number.POSITIVE_INFINITY,
      }));
      const before = ordered.map((entry) => entry.dashboard.id).join("\u0000");
      ordered.sort((a, b) => a.rank - b.rank || a.index - b.index);
      state.dashboards = ordered.map((entry) => entry.dashboard);
      if (before !== state.dashboards.map((dashboard) => dashboard.id).join("\u0000")) {
        saveSharedDashboards();
      }
    }

    return { restoreHubState, saveSharedDashboards, saveDashboardLayout, loadSharedDashboards,
      saveSharedDashboardOrder };
  };
})(window);
