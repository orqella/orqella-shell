(function (global) {
  "use strict";

  global.OrqellaPersistence = function ({ state, $, api, toast, activateDashboard, ensureDashboardPageOrder,
    saveDashboards, savePageOrder, saveViewState, onChange }) {
    const Store = window.OrqellaStore;
    const {
      loadPagePrefs,
      loadPageOrder,
      normalizeDesktopLayout,
      normalizeMobileLayout,
      loadViewState,
      loadDashboards,
      sharedDashboards,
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
    const dirtyProfiles = new Map();
    let shelf, writer, record, recovered, durable;
    let orders, applyingOrder;
    const tabOnlyOrders = new Set();
    const tabKey = "orqella.official.writer";
    const layoutKey = (id, profile) => `${id}\u0000${profile}`;

    function checkpoint() {
      if (!draft && !dirtyProfiles.size) {
        if (record) shelf.clear(record);
        if (recovered) shelf.clear(recovered);
        recovered = null;
        record = null;
        return true;
      }
      // The shared display cache may already have been refreshed by another
      // tab. Always persist the actual unsent geometry with its original base.
      const data = { draft, dirty: [...dirtyProfiles.values()], dashboards: state.dashboards,
        baseline, revision: dashboardsRevision, revisions: layoutRevisions };
      ({ record, durable } = shelf.save(writer, data));
      if (recovered && durable) {
        shelf.clear(recovered);
        recovered = null;
      }
      Store.tab().setItem(tabKey, writer);
      return durable;
    }

    function recover(item) {
      const data = item.data;
      draft = data.draft;
      baseline = data.baseline;
      dashboardsRevision = data.revision;
      layoutRevisions = data.revisions;
      state.dashboards = data.dashboards;
      dirtyProfiles.clear();
      for (const entry of data.dirty) dirtyProfiles.set(layoutKey(entry.id, entry.profile), entry);
      // A duplicated tab can inherit sessionStorage. Keep this document's
      // own writer key; acknowledge only the snapshot it actually adopted.
      recovered = record = item;
      durable = true;
    }

    function otherDrafts(container) {
      for (const item of shelf.list()) {
        if (item.id === writer || item.token === recovered?.token) continue;
        const row = document.createElement("article");
        row.className = "card";
        row.textContent = `Unconfirmed dashboard edits from another tab · ${new Date(item.at).toLocaleString()} `;
        const download = document.createElement("button");
        download.className = "button ghost small-button";
        download.textContent = "Download private draft";
        download.onclick = () => global.OrqellaWorkspace.downloadDraft(item);
        const retry = document.createElement("button");
        retry.className = "button small-button";
        retry.textContent = "Recover edits";
        retry.onclick = async () => {
          if (draft || dirtyProfiles.size || dashboardsPushInFlight || layoutPushRunning) {
            return toast("Save pending", "Finish the edits in this tab first.", "bad");
          }
          if (!confirm("Recover this draft on the current hub? Close its original tab first.")) return;
          if (shelf.get(item.id)?.token !== item.token) return onChange();
          recover(item);
          activateDashboard(state.dashboardId);
          syncGeneration++;
          row.remove();
          await loadSharedDashboards({ quiet: false });
          onChange();
        };
        row.append(download, " ", retry);
        container.append(row);
      }
    }

    function restoreHubState(createPreferences) {
      const hub = state.info.config?.machine_id;
      const installation = global.OrqellaShell?.installation || "official";
      Store.useHub(createPreferences, hub, installation);
      writer = newDashboardId();
      const scope = { hub: hub || writer, product: "io.orqella.shell", installation };
      shelf = global.OrqellaWorkspace.draftShelf({ ...scope, target: "local" });
      orders = global.OrqellaWorkspace.draftShelf({ ...scope, target: "dashboard-order" });
      state.node = Store.storage().getItem("orqella.node") || "local";
      const navigation = performance.getEntriesByType("navigation")[0]?.type;
      const home = Store.loadStartupMode() === "home" && !["reload", "back_forward"].includes(navigation);
      Object.assign(state, home ? { node: "local", view: "home", module: null, modulePath: "" } : loadViewState(),
        { pagePrefs: loadPagePrefs(), pageOrder: loadPageOrder() });
      draft = Store.pending();
      const cached = loadDashboards();
      baseline = draft?.base || sharedDashboards(cached);
      layoutRevisions = draft?.layouts || {};
      dashboardsRevision = draft?.revision ?? null;
      state.dashboards = draft ? mergeSharedDashboards(cached, draft.dashboards) : cached;
      const migrated = Store.pendingLayoutEntries();
      for (const entry of migrated) dirtyProfiles.set(layoutKey(entry.id, entry.profile), entry);
      if (draft || migrated.length) {
        if (checkpoint()) {
          Store.persist(null);
          for (const entry of migrated) Store.clearPendingLayout(entry.id, entry.profile);
        }
      } else {
        try {
          const last = Store.tab().getItem(tabKey);
          if (last && performance.getEntriesByType("navigation")[0]?.type === "reload") {
            const item = shelf.get(last);
            if (item) recover(item);
          }
        } catch {}
      }
      const selected = state.dashboards.find(d => d.id === dashboardIdFromView(state.view)) || state.dashboards[0];
      if (selected) activateDashboard(selected.id);
    }
    let dashboardsLoaded = false;
    let dashboardsPushInFlight = false;
    let dashboardsPushAgain = false;
    let layoutsRevision = 0;
    let layoutsLoaded = false;
    let layoutPushRunning = false;
    const pendingLayoutPushes = new Map();

    function stageDefinitions(dashboards) {
      draft = { revision: dashboardsRevision, base: baseline, dashboards, layouts: layoutRevisions };
      syncGeneration++;
      return checkpoint();
    }

    function saveSharedDashboards(message = "", initialId) {
      saveDashboards();
      savedMessage = message;
      stageDefinitions(sharedDashboards(state.dashboards));
      if (initialId) {
        for (const profile of ["desktop", "mobile"]) queueDashboardLayoutPush(initialId, profile);
      }
      if (layoutPushRunning) dashboardsPushAgain = true;
      else void pushSharedDashboards();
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
        if (record) {
          const download = document.createElement("button");
          download.className = "button ghost small-button";
          download.textContent = "Download private draft";
          download.onclick = () => global.OrqellaWorkspace.downloadDraft(record);
          status.append(" ", download);
        }
      }
    }

    function reviewOrder() {
      if (!dashboardsLoaded || draft || dirtyProfiles.size) return;
      const status = $("dashboardSync");
      syncStatus("");
      for (const item of orders.list()) {
        let proposed;
        try { proposed = global.OrqellaWorkspace.orderDashboards(baseline, item.data); }
        catch { continue; }
        if (proposed.every((d, i) => d.id === baseline[i].id)) {
          orders.clear(item);
          continue;
        }
        const revision = dashboardsRevision;
        status.hidden = false;
        status.textContent = "Dashboard order changed on another device. Kept the hub order.";
        if (tabOnlyOrders.has(item.token)) status.append(" Your order is only in this tab.");
        const preview = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Compare orders";
        preview.append(summary);
        for (const [label, list] of [["Hub", baseline], ["Mine", proposed]]) {
          const line = document.createElement("p");
          line.textContent = `${label}: ${list.map(d => d.name).join(" → ")}`;
          preview.append(line);
        }
        const apply = document.createElement("button");
        apply.className = "button small-button";
        apply.textContent = "Apply my order";
        apply.onclick = () => {
          if (pendingSaves()) return toast("Save pending", "Finish saving your changes first.", "bad");
          if (revision !== dashboardsRevision || orders.get(item.id)?.token !== item.token) return reviewOrder();
          applyingOrder = item;
          applySharedDashboards(proposed);
          saveSharedDashboards("Dashboard order updated");
        };
        const dismiss = document.createElement("button");
        dismiss.className = "button ghost small-button";
        dismiss.textContent = "Dismiss";
        dismiss.onclick = () => {
          orders.clear(item);
          reviewOrder();
        };
        status.append(preview, apply, " ", dismiss);
        break;
      }
    }

    function confirmSaved() {
      if (draft || layoutPushRunning || pendingLayoutPushes.size || pendingLayoutTargets().length) return;
      if (applyingOrder) {
        orders.clear(applyingOrder);
        applyingOrder = null;
      }
      reviewOrder();
      if (savedMessage) toast(savedMessage, "Saved on this hub", "ok");
      savedMessage = "";
    }

    function forgetLayouts(id) {
      for (const profile of ["desktop", "mobile"]) {
        pendingLayoutPushes.delete(`${id}\u0000${profile}`);
        dirtyProfiles.delete(layoutKey(id, profile));
      }
    }

    async function putSharedDashboards(dashboards, { quiet = false } = {}) {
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
            if (dashboardsRevision === null || (!attempt && dashboards.length > 50)) {
              throw Object.assign(new Error("Refresh required"), { status: 409 });
            }
            if (dashboards.length > 50) throw new Error("The hub has 50 dashboards. Free space and retry.");
            const initialLayouts = {};
            for (const { id, profile } of pendingLayoutTargets()) {
              if (!baseline.some(d => d.id === id) && dashboards.some(d => d.id === id)) {
                if (!state.info.platform?.features?.includes("dashboards.initial-layouts")) {
                  throw new Error("Update this hub to save a new dashboard with layouts.");
                }
                initialLayouts[id] = { ...initialLayouts[id], [profile]: structuredClone(dashboardLayout(id, profile)) };
              }
            }
            saved = await api("/api/v1/dashboards", {
              method: "PUT",
              body: JSON.stringify({ dashboards, revision: dashboardsRevision,
                ...(Object.keys(initialLayouts).length ? { initialLayouts } : {}) }),
            });
            if (!validDocument(saved)) {
              throw new Error("The hub did not confirm the dashboard save.");
            }
            for (const [id, profiles] of Object.entries(initialLayouts)) {
              for (const [profile, layout] of Object.entries(profiles)) {
                const key = layoutKey(id, profile);
                const next = saved.layoutRevisions?.[id]?.[profile];
                if (!Number.isSafeInteger(next) || next <= 0) throw new Error("The hub did not confirm initial layouts.");
                if (!dirtyProfiles.has(key)) continue;
                layoutRevisions[id] = { ...layoutRevisions[id], [profile]: next };
                if (stableJson(layout) === stableJson(dashboardLayout(id, profile))) {
                  dirtyProfiles.delete(key);
                  pendingLayoutPushes.delete(key);
                } else dirtyProfiles.set(key, { id, profile, revision: next });
              }
            }
            break;
          } catch (error) {
            if (![409, 428].includes(error.status) || attempt >= 3) throw error;
            const latest = await api("/api/v1/dashboards", { cache: "no-store" });
            if (!validDocument(latest)) throw new Error("Refresh before saving dashboards.");
            const changed = baseline.filter(({ id }) =>
              stableJson(layoutRevisions[id]) !== stableJson(latest.layoutRevisions?.[id])).map(d => d.id);
            const pending = pendingLayoutTargets();
            const merged = global.OrqellaWorkspace.mergeDashboards(
              baseline, draft.dashboards, latest.dashboards, changed, pending.map(d => d.id), newDashboardId);
            baseline = latest.dashboards;
            dashboardsRevision = latest.revision;
            dashboards = merged.dashboards;
            dashboardsPushAgain = false;
            if (merged.orderConflict) {
              if (!applyingOrder) {
                const savedOrder = orders.save(writer, merged.orderConflict);
                if (!savedOrder.durable) tabOnlyOrders.add(savedOrder.record.token);
              }
              applyingOrder = null;
              savedMessage = "";
            }
            for (const conflict of merged.conflicts) {
              if (conflict.deleted) {
                savedMessage = "";
                toast("Deletion paused", `${conflict.name} changed on another device. Review before deleting.`, "bad");
              } else {
                duplicateLayout(conflict.id, conflict.copy);
                forgetLayouts(conflict.id);
                savedMessage = `Local changes in ${conflict.copy.name}`;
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
            applySharedDashboards(dashboards, { layouts });
            stageDefinitions(dashboards);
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
          checkpoint();
          confirmSaved();
        }
        return true;
      } catch (error) {
        const persisted = checkpoint();
        syncStatus(`${persisted && draft ? "Saved on this device only" : "Only in this tab. Download before leaving"}. ${error.message}`, () => pushSharedDashboards());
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
      const key = layoutKey(id, profile);
      if (pending) {
        dirtyProfiles.set(key, { id, profile, revision: layoutRevisions[id]?.[profile] || 0 });
        checkpoint();
      }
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
            const next = saved?.layoutRevisions?.[entry.id]?.[entry.profile];
            if (!Number.isSafeInteger(next) || next <= 0) throw new Error("The hub did not confirm the layout save.");
            layoutRevisions = { ...layoutRevisions, [entry.id]: { ...layoutRevisions[entry.id], [entry.profile]: next } };
            if (!pendingLayoutPushes.has(key)) {
              dirtyProfiles.delete(key);
            } else dirtyProfiles.set(key, { id: entry.id, profile: entry.profile, revision: next });
            checkpoint();
          } catch (error) {
            if ([404, 409].includes(error.status)) {
              const source = state.dashboards.find(d => d.id === entry.id);
              if (source) {
                const copy = { ...source, id: newDashboardId(), name: global.OrqellaWorkspace.copyName(source.name, state.dashboards) };
                duplicateLayout(entry.id, copy);
                forgetLayouts(entry.id);
                saveSharedDashboards(`Layout conflict · your layout is in ${copy.name}`);
                onChange();
              }
              forgetLayouts(entry.id);
            } else {
              if (!draft) syncStatus(`Layout not synced. ${durable ? "Saved on this device only." : "Only in this tab. Download before leaving."} ${error.message}`, () => queuePendingLayoutTargets(pendingLayoutTargets()));
              if (!entry.quiet) toast("Layout not synced", `${error.message}. Retrying automatically.`, "bad");
            }
          }
        }
      } finally {
        layoutPushRunning = false;
        if (dashboardsPushAgain) {
          dashboardsPushAgain = false;
          void pushSharedDashboards();
        } else if (!draft && pendingLayoutPushes.size) void flushDashboardLayoutPushes();
        confirmSaved();
      }
    }

    function pendingLayoutTargets() {
      const targets = [];
      for (const entry of dirtyProfiles.values()) {
        if (!dashboardLayout(entry.id, entry.profile)) {
          dirtyProfiles.delete(layoutKey(entry.id, entry.profile));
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
      if (!layoutsLoaded || draft || !global.__orqellaSessionReady) return;
      for (const entry of pendingLayoutTargets()) {
        const layout = dashboardLayout(entry.id, entry.profile);
        if (layout) global.OrqellaApi.flushLayout(entry.id, entry.profile, entry.revision, layout);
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
        const entry = layouts[dashboard.id] || {};
        if (!dirtyProfiles.has(layoutKey(dashboard.id, "desktop"))) {
          const next = normalizeDesktopLayout(entry.desktop);
          if (stableJson(next) !== stableJson(dashboard.layout.profiles.desktop)) {
            dashboard.layout.profiles.desktop = next;
            changed = true;
          }
        }
        if (!dirtyProfiles.has(layoutKey(dashboard.id, "mobile"))) {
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

    function validDocument(doc) {
      return doc?.version === 3 && Number.isSafeInteger(doc.revision) && doc.revision >= 0 &&
        Array.isArray(doc.dashboards) && doc.layouts && typeof doc.layouts === "object";
    }

    function pendingSaves() {
      return !!(draft || dashboardsPushInFlight || layoutPushRunning || pendingLayoutPushes.size || dirtyProfiles.size);
    }

    async function syncDashboard(id, previous, template = false, copy = null) {
      if (!state.info.platform?.features?.includes("dashboards.sync.checked")) {
        throw new Error("Update this hub before syncing dashboards.");
      }
      const busy = () => !dashboardsLoaded || pendingSaves();
      if (busy()) throw new Error("Finish saving your changes before syncing.");
      const latest = await api("/api/v1/dashboards");
      const current = baseline.find(item => item.id === id);
      if (previous && previous.revision !== latest?.revision) {
        throw Object.assign(new Error("Dashboards changed. Review the changes and start a new Sync."), { status: 409 });
      }
      if (!validDocument(latest) || busy() || !current ||
          stableJson(latest.dashboards.find(item => item.id === id)) !== stableJson(current) ||
          stableJson(latest.layoutRevisions?.[id]) !== stableJson(layoutRevisions[id])) {
        throw new Error("Dashboard changed. Refresh and review before syncing.");
      }
      const hub = { describe: () => state.info, request: global.OrqellaApi.request };
      if (copy) {
        if (!state.info.platform.features.includes("dashboards.copy.review")) throw new Error("Reviewed copies unavailable.");
        const result = await hub.request(`/api/v1/dashboards/${encodeURIComponent(id)}/copy`, {
          method: "POST", body: { node: copy.node, revision: latest.revision, template, action: copy.action }, timeoutMs: 60000,
        });
        const preview = copy.action === "preview";
        if (result?.preview !== preview || !result.destination || result.destination !== result.review?.destination ||
            !Array.isArray(result.review.matching) || !Array.isArray(result.review.cards) ||
            !Array.isArray(result.review.omitted) || !Number.isSafeInteger(result.review.revision) ||
            (!preview && result.destination !== copy.destination)) throw new Error("Unconfirmed. Check the destination before trying again.");
        return { ...result, revision: latest.revision };
      }
      if (!previous && !template) {
        if (!state.info.platform.features.includes("dashboards.sync.fleet")) {
          throw new Error("Update this hub to sync machine assignments.");
        }
        // The pinned kit predates fleet sync. Use the separate route so
        // an older hub can never silently project a fleet into a template.
        const result = await hub.request(`/api/v1/dashboards/${encodeURIComponent(id)}/sync/fleet`, {
          method: "POST", body: { revision: latest.revision }, timeoutMs: 60000,
        });
        if (result?.local?.ok !== true || result.revision !== latest.revision || !Array.isArray(result.peers)
          || result.peers.some(peer => typeof peer?.id !== "string" || typeof peer.ok !== "boolean")) {
          throw new Error("Unconfirmed sync. Check destination machines.");
        }
        return result;
      }
      return previous
        ? global.OrqellaWorkspace.retryDashboardSync(hub, id, previous)
        : global.OrqellaWorkspace.syncDashboard(hub, latest, id);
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
      if (!validDocument(remote) || generation !== syncGeneration || draft || layoutPushRunning) return false;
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
      const server = remote.dashboards;
      // A layout write bumps the shared revision, so our own push can hide a
      // profile another device saved just before it. Compare the actual payloads
      // as well as the revision instead of trusting the counter alone.
      const remoteLayoutsChanged = dashboardLayoutsChanged(remote.layouts);
      const applyLayouts = !dashboardsLoaded || revision !== layoutsRevision || remoteLayoutsChanged;
      const refreshDefinitions = !dashboardsLoaded
        || revision !== dashboardsRevision
        || sharedDashboardsChanged(server);
      if (!applyLayouts && !refreshDefinitions) {
        return false;
      }
      dashboardsRevision = revision;
      dashboardsLoaded = true;
      if (applyLayouts) layoutsRevision = revision;
      applySharedDashboards(server, {
        rerender,
        layouts: applyLayouts ? remote.layouts : null,
      });
      reviewOrder();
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
      saveSharedDashboardOrder, syncDashboard, otherDrafts, pendingSaves };
  };
})(window);
