(function (global) {
  "use strict";

  let state;
  let $;
  let esc;
  let api;
  let toast;
  let render;
  let renderNav;
  let refresh;
  let selectModule;
  let saveViewState;
  let renderDashboard;
  let saveSharedDashboards;
  let saveDashboardLayout;
  let savePageOrder;
  let dashboardIdFromView;
  let selectDashboard;
  let selectView;
  let setPageVisible;
  let dashboardPageKey;
  let newDashboardId;
  let defaultDashboardLayout;
  let sendContext;
  let sendSettingsContext;
  let sendThemeContext;
  let toggleModule;
  let ensureSelectedSettingsModule;
  let nativeDisconnect;
  let nativeKeepScreenOn;
  let nativeBackgroundKeepAlive;
  let frameHash;
  let moduleKey;
  let pageVisible;
  let openPermissions;
  let moduleFrameSrc;
  let moduleFrameSandbox;
  let moduleUsable;
  let moduleOriginFor;
  let themeAgentJob = null;
  let themeAgentTimer = null;
  let moduleIndexData = null;
  let moduleIndexNode = null;
  const dashboardSyncBusy = new Set();
  function nodeApi(path, node = state.node) {
    return `/api/v1/nodes/${encodeURIComponent(node || "local")}${path}`;
  }

  function selectedModules() {
    const modules = state.node === "local" ? state.localModules : state.modules;
    return Array.isArray(modules) ? modules : [];
  }

  function adminModuleApi(id, suffix = "") {
    return nodeApi(`/modules/${encodeURIComponent(id)}${suffix}`);
  }

  function lifecycle(node, body) {
    // An older daemon must never treat a preview as an ordinary install.
    return api(nodeApi("/modules/lifecycle", node), { method: "POST", body: JSON.stringify(body) });
  }

  const changeLabels = {
    install: "Install", update: "Update", switch_source: "Switch source",
    customized: "Customized — compare", unavailable: "Unavailable", installed: "Installed",
  };

  async function previewChange(node, request, bulk = false) {
    let result;
    try {
      result = await lifecycle(node, { ...request, preview: true });
    } catch (error) {
      if (bulk || !/unsigned|not signed by a trusted publisher/i.test(error.message)) throw error;
      if (!window.confirm(`Untrusted signature on ${machineName(node)}. Review this unsigned code anyway? Only continue if you trust its source.`)) return null;
      request = { ...request, allow_unsigned: true };
      result = await lifecycle(node, { ...request, preview: true });
    }
    const plan = result?.plan;
    if (!plan?.confirmation) throw new Error("Update Orqella on the selected machine to review changes.");
    if (bulk && (plan.customized || plan.source_changed || plan.action !== "update")) return null;
    const lines = [
      `${request.action === "restore" ? "Restore code" : changeLabels[plan.action]} · ${plan.id} on ${machineName(node)}`,
      plan.previous_source && `From ${plan.previous_source} · v${plan.previous_version}`,
      `To ${plan.source} · v${plan.version} · ${plan.digest.slice(0, 12)}`,
      plan.customized && "Your customized code will be replaced.",
      plan.changed_files?.length && `File changes (+ added, − removed, ~ changed):\n${plan.changed_files.join("\n")}`,
      plan.source_changed && "Current data will be kept separately. Settings reset and permissions require review.",
      `Permissions added: ${plan.added_permissions.join(", ") || "none"} · removed: ${plan.removed_permissions.join(", ") || "none"}`,
      plan.pending_permissions.length && `Review after install: ${plan.pending_permissions.join(", ")}`,
      plan.rollback && `Code rollback point: v${plan.previous_version} · ${plan.rollback.slice(0, 12)}. Data migrations are not undone.`,
      request.allow_unsigned && "Publisher signature not verified.",
    ];
    return {
      text: lines.filter(Boolean).join("\n"),
      apply: () => lifecycle(node, { ...request, confirmation: plan.confirmation }),
    };
  }

  async function reviewChange(node, request) {
    const change = await previewChange(node, request);
    if (!change || !window.confirm(`${change.text}\n\nApply this change?`)) return null;
    return change.apply();
  }

  async function loadRecovery(node, panel) {
    panel.textContent = "Reading history…";
    try {
      const history = await lifecycle(node, { action: "history" });
      if (!panel.isConnected || state.node !== node) return;
      panel.replaceChildren();
      for (const [records, isCode] of [[history.code, true], [history.retained, false]]) {
        const section = document.createElement("section");
        section.className = "stack-sm";
        section.innerHTML = `<h3>${isCode ? "Previous code" : "Retained data"}</h3>${records.length ? "" : '<p class="small muted">No saved copies.</p>'}`;
        panel.append(section);
        for (const { id, snapshot, source, version, at } of records) {
          const target = selectedModules().find((entry) => entry.id === id);
          const row = document.createElement("div");
          row.className = "row wrap small";
          row.innerHTML = `<span><b>${esc(id)}</b> ${esc(version)} · ${esc(source)}<br>${esc(new Date(at).toLocaleString())} · ${esc(snapshot.slice(0, 8))}</span>`;
          section.append(row);
          function action(label, run, danger = false) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = `button small-button ${danger ? "danger" : "ghost"}`;
            button.textContent = label;
            row.append(button);
            button.onclick = async () => {
              button.disabled = true;
              try {
                const result = await run();
                if (!result) return;
                toast(result.sidecar_error ? "Installed · needs attention" : `${label} complete`, result.sidecar_error || `${id} · ${machineName(node)}`, result.sidecar_error ? "bad" : "ok");
                fleet.invalidate();
                await refresh();
                if (node === state.node && state.settingsTab === "modules") {
                  $("showModuleHistory")?.click();
                }
              } catch (error) {
                toast(`${label} failed`, error.message, "bad");
              } finally { button.disabled = false; }
            };
          }
          if (isCode) {
            action("Restore code", () => reviewChange(node, { action: "restore", id, snapshot }));
          } else {
            if (target?.source) {
              action("Restore data", () => {
                if (!window.confirm(`Give ${id} on ${machineName(node)} access to this saved runtime and host storage?\nFrom: ${source}\nTo: ${target.source}\n${source !== target.source ? "These sources differ. Only proceed if you trust the new source.\n" : ""}Current data will be kept separately.`)) return null;
                return lifecycle(node, { action: "restore_data", id, snapshot, source, target_source: target.source });
              });
            } else {
              row.insertAdjacentHTML("beforeend", '<span class="muted">Install or restore the code first.</span>');
            }
            action("Delete data", () => {
              if (!window.confirm(`Permanently delete the saved runtime and host storage for ${id} from ${source} on ${machineName(node)}?\nSaved ${at}. This cannot be undone.`)) return null;
              return lifecycle(node, { action: "delete_data", id, snapshot, source });
            }, true);
          }
        }
      }
    } catch (error) { panel.textContent = `History unavailable on ${machineName(node)}: ${error.message}`; }
  }

  let fleet;

  function install(ctx) {
    ({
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
    } = ctx);
    fleet = global.OrqellaFleet({ state, $, esc, api, toast, refresh, previewChange, machineName, checkedAge, FLEET_TAB });
    // Native shells push external changes (system Settings, native sheets)
    // back into the open Mobile card so the checkbox cannot go stale.
    window.addEventListener("orqella-keep-screen-on", (event) => {
      const toggle = document.getElementById("keepScreenOnToggle");
      if (toggle) toggle.checked = event.detail === true;
    });
    window.addEventListener("orqella-background-keep-alive", (event) => {
      const toggle = document.getElementById("backgroundKeepAliveToggle");
      if (toggle) toggle.checked = event.detail === true;
    });
  }

  // The first-party Agent Harness module is the interactive agent workspace.
  // Its settings live in Settings → Agents instead of the generic module page.
  const AGENT_HARNESS_ID = "agent-harness";
  const AGENTS_TAB = "agents";
  const FLEET_TAB = "fleet";

  function agentHarnessModule() {
    return state.localModules.find((module) => module.id === AGENT_HARNESS_ID) || null;
  }

  function migrateV1SettingsTab() {
    const settingsTabs = new Set(["general", "agents", "dashboards", "modules", FLEET_TAB]);
    if (!settingsTabs.has(state.settingsTab)) {
      const legacyModule = selectedModules().find((module) => module.id === state.settingsTab);
      if (legacyModule) {
        state.settingsModule = legacyModule.id;
        state.settingsTab = "modules";
      } else {
        state.settingsTab = "general";
      }
    }
  }

  function releaseSettingsFrames() {
    if (state.settingsFrames.size) global.OrqellaFrames.releaseSurface("settings");
  }

  function unmount() {
    releaseSettingsFrames();
    if (state.agentRegistryHandler) window.removeEventListener("message", state.agentRegistryHandler);
    state.agentRegistryHandler = null;
    state.agentRegistry = null;
    clearTimeout(state.agentRegistryTimer);
    state.agentRegistryTimer = null;
  }

  function renderSettings() {
    const root = $("coreView");
    unmount();
    migrateV1SettingsTab();
    const pending = selectedModules().reduce((total, module) => total + (module.pending_permissions?.length || 0), 0);
    const tabs = [
      { id: "general", label: "General" },
      { id: "agents", label: "Agents" },
      { id: "dashboards", label: "Dashboards" },
      { id: "modules", label: "Modules", pending },
      { id: FLEET_TAB, label: "Fleet" },
    ];
    root.innerHTML = `<div class="stack"><nav class="settings-tabs" aria-label="Settings sections">${tabs.map((tab) => `
      <button class="settings-tab" data-settings-tab="${esc(tab.id)}">${esc(tab.label)}${tab.pending ? `<span class="tab-count" aria-label="${tab.pending} pending permissions">${tab.pending}</span>` : ""}</button>`).join("")}</nav><div id="settingsPanel"></div></div>`;
    root.querySelectorAll("[data-settings-tab]").forEach((button) => button.onclick = () => {
      if (state.settingsTab !== button.dataset.settingsTab) showSettingsTab(button.dataset.settingsTab);
    });
    showSettingsTab(state.settingsTab);
  }

  function showSettingsTab(tab) {
    state.settingsTab = tab;
    const panel = $("settingsPanel");
    unmount();
    $("coreView").querySelectorAll("[data-settings-tab]").forEach((button) => {
      const active = button.dataset.settingsTab === tab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-current", active ? "page" : "false");
    });
    // Keep General's in-flight checks and drafts for this visit only. A full
    // inventory refresh or machine change builds a fresh Settings root.
    const general = $("generalPanel");
    if (general) {
      general.hidden = tab !== "general";
      if (general.hidden && panel.contains(general)) panel.before(general);
      else if (!general.hidden) panel.replaceChildren(general);
    }
    if (state.settingsTab === "general") {
      if (!general) renderSettingsGeneral();
      else updateThemeAgentUi();
    } else if (state.settingsTab === AGENTS_TAB) renderSettingsAgents();
    else if (state.settingsTab === "dashboards") renderSettingsDashboards();
    else if (state.settingsTab === FLEET_TAB) fleet.renderSettingsFleet();
    else renderSettingsModules();
  }

  function openModuleIndex(query = "") {
    if (state.settingsTab !== "general") showSettingsTab("general");
    const search = $("moduleSearch");
    search.value = query;
    renderModuleIndex();
    const section = $("moduleIndexSettings");
    // A prefilled result should be visible without opening the phone keyboard.
    const target = query ? section.querySelector("h2") : search;
    if (query) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
  }

  function renderSettingsModules() {
    const panel = $("settingsPanel");
    if (!panel) return;
    if (!state.settingsModule) {
      state.settingsModule = selectedModules().find((module) => module.pending_permissions?.length)?.id;
    }
    const modules = ensureSelectedSettingsModule();
    const options = modules.map((module) => {
      const pending = module.pending_permissions?.length || 0;
      return `<option value="${esc(module.id)}" ${module.id === state.settingsModule ? "selected" : ""}>${esc(module.name)}${pending ? ` · ${pending} pending` : ""}</option>`;
    }).join("");
    panel.innerHTML = `<div class="stack">
      <article class="card">
        <label class="settings-module-picker" for="settingsModuleSelect">
          <span class="form-label">Module</span>
          <select class="field" id="settingsModuleSelect" ${modules.length ? "" : "disabled"}>${options || '<option value="">No modules installed</option>'}</select>
        </label>
        <div class="row wrap" style="margin-top:12px">
          <span class="small muted">Selected machine: <b>${esc(machineName(state.node))}</b></span>
          <button type="button" class="button ghost small-button" id="browseModuleIndex">Install module</button>
          <button type="button" class="button ghost small-button" id="showModuleHistory" aria-controls="moduleRecovery" aria-expanded="false">History &amp; recovery</button>
        </div>
        <div id="moduleRecovery" hidden>
          <p class="small muted">All modules on ${esc(machineName(state.node))}. Restore up to five previous code versions per module. Code restore cannot undo data migrations. Restore or permanently delete retained data separately.</p>
          <div class="stack" id="moduleHistory"></div>
        </div>
      </article>
      <div id="settingsModulePanel"></div>
    </div>`;
    $("browseModuleIndex").onclick = () => openModuleIndex();
    $("showModuleHistory").onclick = (event) => {
      const recovery = $("moduleRecovery");
      recovery.hidden = !recovery.hidden;
      event.currentTarget.setAttribute("aria-expanded", String(!recovery.hidden));
      if (!recovery.hidden) void loadRecovery(state.node, $("moduleHistory"));
    };
    const select = $("settingsModuleSelect");
    if (select) select.onchange = () => {
      state.settingsModule = select.value;
      renderSettingsModule(select.value, $("settingsModulePanel"));
    };
    if (!state.settingsModule) {
      $("settingsModulePanel").innerHTML = `<div class="empty"><h2>No modules installed</h2><p>Choose Install module above or build one from the Build page.</p></div>`;
      return;
    }
    renderSettingsModule(state.settingsModule, $("settingsModulePanel"));
  }

  function dashboardCardCount(dashboard) {
    return state.modules.filter((module) => module.has_overview && module.enabled).filter((module) => {
      const preference = dashboard.visible[moduleKey(module)];
      if (typeof preference === "boolean") return preference;
      return dashboard.defaultVisible === true && module.overview_default !== false;
    }).length;
  }

  function renderSettingsDashboards() {
    const panel = $("settingsPanel");
    if (!panel) return;
    // A background sync can update another dashboard while a name is being
    // edited. Preserve only local drafts, keyed by ID rather than row order.
    const drafts = new Map();
    const focused = document.activeElement;
    for (const input of panel.querySelectorAll("[data-dashboard-name], #newDashboardName")) {
      if (input.value !== input.defaultValue || input === focused) {
        drafts.set(input.dataset.dashboardName, input);
      }
    }
    const dashboards = state.dashboards;
    const rows = dashboards.map((dashboard) => {
      const count = dashboardCardCount(dashboard);
      return `
      <div class="dashboard-settings-row" data-dashboard-row="${esc(dashboard.id)}">
        <input class="field" data-dashboard-name="${esc(dashboard.id)}" value="${esc(dashboard.name)}" maxlength="60" aria-label="Dashboard name">
        <span class="chip">${count} card${count === 1 ? "" : "s"}</span>
        <button class="button ghost small-button" type="button" data-dashboard-rename="${esc(dashboard.id)}">Rename</button>
        <button class="button ghost small-button" type="button" data-dashboard-sync="${esc(dashboard.id)}" ${dashboardSyncBusy.has(dashboard.id) ? "disabled" : ""}>${dashboardSyncBusy.has(dashboard.id) ? "Syncing…" : "Sync"}</button>
        <button class="button ghost small-button" type="button" data-dashboard-delete="${esc(dashboard.id)}">Delete</button>
      </div>`;
    }).join("");
    panel.innerHTML = `<div class="stack">
      <article class="card">
        <div class="row wrap spread"><h2>Dashboards (${dashboards.length})</h2><span class="small muted">${hubScope()}</span></div>
        <p class="small muted" style="margin:8px 0 14px">Everyone connected to this hub shares these dashboards. Desktop layouts and phone card order are saved separately. Card counts reflect ${esc(machineName(state.node))}.</p>
        <div class="dashboard-settings-list">${rows || `<div class="empty small">No dashboards yet.</div>`}</div>
        <div class="dashboard-settings-create">
          <input class="field" id="newDashboardName" maxlength="60" aria-label="New dashboard name" placeholder="New dashboard name" autocomplete="off">
          <button class="button" type="button" id="createDashboard">Create dashboard</button>
        </div>
      </article>
    </div>`;
    const container = document.createElement("div");
    panel.firstElementChild.append(container);
    window.OrqellaRecipes.mount({ container, state, api, toast, saveSharedDashboards, saveDashboardLayout, render });
    for (const input of panel.querySelectorAll("[data-dashboard-name], #newDashboardName")) {
      const draft = drafts.get(input.dataset.dashboardName);
      if (!draft) continue;
      if (draft.value !== draft.defaultValue) input.value = draft.value;
      if (draft === focused) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(draft.selectionStart, draft.selectionEnd);
      }
    }
    panel.querySelectorAll("[data-dashboard-rename]").forEach((button) => button.onclick = () => {
      const row = button.closest("[data-dashboard-row]");
      const dashboard = state.dashboards.find((entry) => entry.id === button.dataset.dashboardRename);
      const input = row.querySelector("[data-dashboard-name]");
      const name = input.value.trim();
      if (!dashboard) return;
      if (!name) {
        toast("Name required", "Give the dashboard a name.", "bad");
        return;
      }
      if (state.dashboards.some((entry) => entry.id !== dashboard.id && entry.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        toast("Name already used", name, "bad");
        return;
      }
      dashboard.name = name.slice(0, 60);
      input.value = input.defaultValue = dashboard.name;
      saveSharedDashboards("Dashboard renamed");
      renderNav();
      if (dashboardIdFromView(state.view) === dashboard.id) renderDashboard();
      renderSettingsDashboards();
    });
    panel.querySelectorAll("[data-dashboard-sync]").forEach((button) => button.onclick = async () => {
      const id = button.dataset.dashboardSync;
      const dashboard = state.dashboards.find((entry) => entry.id === id);
      if (!dashboard || dashboardSyncBusy.has(id)) return;
      dashboardSyncBusy.add(id);
      button.disabled = true;
      button.textContent = "Syncing…";
      try {
        const result = await api(`/api/v1/dashboards/${encodeURIComponent(id)}/sync`, {
          method: "POST",
          body: "{}",
        });
        const peers = Array.isArray(result?.peers) ? result.peers : [];
        const synced = peers.filter((peer) => peer?.ok === true);
        const failed = peers.filter((peer) => peer?.ok !== true);
        const omitted = [...new Set(synced.flatMap((peer) =>
          Array.isArray(peer?.omitted) ? peer.omitted : []))];
        const omittedText = omitted.length ? ` · omitted missing modules: ${omitted.join(", ")}` : "";
        if (!peers.length) {
          toast("Dashboard synced", `${dashboard.name} is already on ${machineName("local")}. No other machines are paired or discovered.`, "ok");
        } else if (!failed.length) {
          toast("Dashboard synced", `${dashboard.name} synced to ${synced.length} machine${synced.length === 1 ? "" : "s"}${omittedText}.`, "ok");
        } else {
          const detail = failed
            .map((peer) => `${peer?.name || peer?.id || "Machine"}: ${peer?.error || "failed"}`)
            .join("; ");
          toast(
            synced.length ? `Synced to ${synced.length} of ${peers.length} machines` : "Dashboard not synced",
            `${detail}${synced.length && omittedText ? omittedText : ""}`,
            "bad",
          );
        }
      } catch (error) {
        toast("Could not sync dashboard", error.message, "bad");
      } finally {
        dashboardSyncBusy.delete(id);
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = "Sync";
        } else if (state.view === "settings" && state.settingsTab === "dashboards") {
          renderSettingsDashboards();
        }
      }
    });
    panel.querySelectorAll("[data-dashboard-delete]").forEach((button) => button.onclick = () => {
      const dashboard = state.dashboards.find((entry) => entry.id === button.dataset.dashboardDelete);
      if (!dashboard) return;
      if (!window.confirm(`Delete the “${dashboard.name}” dashboard? It will be removed for every client connected to the serving hub, ${machineName("local")}.`)) return;
      state.dashboards = state.dashboards.filter((entry) => entry.id !== dashboard.id);
      state.pageOrder = state.pageOrder.filter((key) => key !== dashboardPageKey(dashboard.id));
      savePageOrder();
      if (dashboardIdFromView(state.view) === dashboard.id) {
        state.view = "home";
        state.module = null;
        state.modulePath = "";
        saveViewState();
      }
      saveSharedDashboards("Dashboard deleted");
      if (state.view === "settings") {
        renderNav();
        renderSettingsDashboards();
      } else render();
    });
    $("createDashboard").onclick = () => {
      const input = $("newDashboardName");
      const name = input.value.trim();
      if (!name) {
        toast("Name required", "Give the dashboard a name.", "bad");
        return;
      }
      if (state.dashboards.some((entry) => entry.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        toast("Name already used", name, "bad");
        return;
      }
      const dashboard = {
        id: newDashboardId(),
        name: name.slice(0, 60),
        defaultVisible: false,
        layout: defaultDashboardLayout(),
        visible: {},
      };
      state.dashboards.push(dashboard);
      state.pageOrder.push(dashboardPageKey(dashboard.id));
      saveSharedDashboards("Dashboard created");
      savePageOrder();
      selectDashboard(dashboard.id);
    };
    $("newDashboardName")?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("createDashboard")?.click();
      }
    });
  }

  async function applyTheme(themeId) {
    const selected = state.info?.themes?.find((theme) => theme.id === themeId);
    if (!selected) throw new Error("Unknown theme");
    const oldLink = document.getElementById("themeStylesheet");
    if (!oldLink) throw new Error("Theme stylesheet is missing");
    const link = oldLink.cloneNode();
    link.id = "themeStylesheet";
    link.href = `/assets/theme.css?theme=${encodeURIComponent(themeId)}&v=${Date.now()}`;
    await new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = () => reject(new Error("Could not load the selected theme"));
      document.head.appendChild(link);
    });
    oldLink.remove();
    state.info.config.theme = themeId;
    document.documentElement.style.colorScheme = selected.color_scheme || "dark";
    sendThemeContext();
  }

  function syncThemePicker(themeId) {
    const select = $("themeSelect");
    const themes = state.info?.themes || [];
    if (select) {
      select.innerHTML = themes.map((theme) => `<option value="${esc(theme.id)}" ${theme.id === themeId ? "selected" : ""}>${esc(theme.name)}</option>`).join("");
      select.value = themeId;
      select.disabled = false;
    }
  }

  function themeAgentActive(job) {
    return job?.status === "queued" || job?.status === "running";
  }

  function updateThemeAgentUi() {
    const button = $("generateTheme");
    const status = $("themeAgentStatus");
    const select = $("themeSelect");
    if (!button && !status) return;
    const job = themeAgentJob;
    const needsAgent = state.info?.config?.agent?.command === "";
    if (button) {
      button.textContent = needsAgent ? "Choose agent" : "Create theme";
      $("themePrompt").disabled = needsAgent;
    }
    if (select) select.disabled = themeAgentActive(job);
    if (!job) {
      if (button) button.disabled = false;
      if (status) status.textContent = "";
      return;
    }
    if (button) button.disabled = themeAgentActive(job);
    if (!status) return;
    if (job.status === "queued") status.textContent = "Queued…";
    else if (job.status === "running") status.textContent = "Working…";
    else if (job.status === "succeeded") status.textContent = "Theme created.";
    else if (job.status === "failed") status.textContent = `Failed: ${job.error || "unknown error"}`;
    else status.textContent = job.status || "";
  }

  async function pollThemeAgent() {
    const job = themeAgentJob;
    if (!job || !themeAgentActive(job)) return;
    try {
      const result = await api(`/api/v1/config/theme/agent/${encodeURIComponent(job.id)}`);
      if (!themeAgentJob || themeAgentJob.id !== job.id) return;
      themeAgentJob = { ...result, themeId: job.themeId, themeName: job.themeName };
      updateThemeAgentUi();
      if (result.status === "succeeded") {
        const themeId = themeAgentJob.themeId;
        if (!themeId) {
          toast("Theme created", "Reload the page to see the new theme.", "ok");
          return;
        }
        try {
          const info = await api("/api/v1/info");
          state.info.themes = info.themes || state.info.themes;
          state.info.theme_path = info.theme_path || state.info.theme_path;
          await api("/api/v1/config/theme", {
            method: "POST",
            body: JSON.stringify({ theme: themeId }),
          });
          syncThemePicker(themeId);
          await applyTheme(themeId);
          const name = state.info.themes?.find((theme) => theme.id === themeId)?.name;
          toast("Theme created", `${name || themeAgentJob.themeName || "The new theme"} is selected.`, "ok");
        } catch (error) {
          const status = $("themeAgentStatus");
          if (status) status.textContent = "Theme created, but selecting it failed.";
          toast("Theme created, but selecting it failed", error.message, "bad");
        }
        return;
      }
      if (result.status === "failed") {
        toast("Theme agent failed", result.error || "unknown error", "bad");
        return;
      }
      themeAgentTimer = setTimeout(pollThemeAgent, 2000);
    } catch (error) {
      if (!themeAgentJob || themeAgentJob.id !== job.id) return;
      const status = $("themeAgentStatus");
      if (status) status.textContent = error.message;
      themeAgentTimer = setTimeout(pollThemeAgent, 4000);
    }
  }

  async function generateTheme() {
    const input = $("themePrompt");
    const prompt = input.value.trim();
    if (!prompt) {
      $("themePrompt").focus();
      return;
    }
    if (themeAgentTimer) clearTimeout(themeAgentTimer);
    themeAgentTimer = null;
    $("generateTheme").disabled = true;
    $("themeAgentStatus").textContent = "Starting…";
    try {
      const result = await api("/api/v1/config/theme/agent", {
        method: "POST",
        body: JSON.stringify({ prompt }),
      });
      themeAgentJob = {
        ...result.job,
        themeId: result.theme_id,
        themeName: result.theme_name,
      };
      if (input.value.trim() === prompt) input.value = "";
      updateThemeAgentUi();
      pollThemeAgent();
      toast("Theme agent started", "The new theme will appear in the picker.", "ok");
    } catch (error) {
      if (input.isConnected) {
        $("generateTheme").disabled = false;
        $("themeAgentStatus").textContent = error.message;
      }
      toast("Could not start theme agent", error.message, "bad");
    }
  }

  function moduleIndexMeta(module) {
    const parts = [];
    if (module.publisher?.name) parts.push(module.publisher.name);
    if (module.category) parts.push(module.category);
    if (module.installed_version) parts.push(`Installed v${module.installed_version}`);
    if (module.update_available) parts.push("Update available");
    return parts;
  }

  function moduleIndexPlatforms(module) {
    if (Array.isArray(module.platforms) && module.platforms.length) {
      return module.platforms.join(", ");
    }
    return "All platforms";
  }

  function renderModuleIndex() {
    const list = $("moduleIndexList");
    const status = $("moduleIndexStatus");
    if (!list || !moduleIndexData) return;
    const modules = Array.isArray(moduleIndexData.modules) ? moduleIndexData.modules : [];
    const query = ($("moduleSearch")?.value || "").trim().toLowerCase();
    const filtered = modules.filter((module) => {
      if (!query) return true;
      return [module.id, module.name, module.description, module.category, module.publisher?.name, ...(module.tags || [])]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(query));
    });
    // A catalog shortcut should find the named app ahead of category/tag matches.
    if (query) {
      const exact = m => m.id?.toLowerCase() === query || m.name?.toLowerCase() === query;
      filtered.sort((a, b) => Number(exact(b)) - Number(exact(a)));
    }
    if (status) {
      status.textContent = `${query ? `${filtered.length} of ` : ""}${modules.length} module${modules.length === 1 ? "" : "s"} · ${moduleIndexData.platform || "current host"} · ${machineName(moduleIndexNode || state.node)}`;
    }
    if (!filtered.length) {
      list.innerHTML = `<p class="small muted" style="padding:12px">${modules.length ? "No modules match this search." : "The module index is empty."}</p>`;
      return;
    }
    list.innerHTML = filtered.map((module) => {
      const action = changeLabels[module.change_action] || "Unavailable";
      const disabled = !module.compatible || !module.change_action || ["installed", "unavailable"].includes(module.change_action);
      const permissions = (module.permissions || []).map((permission) =>
        `<span class="chip ${permission === "backend" ? "warn" : ""}">${esc(permission)}</span>`
      ).join("");
      return `<article class="module-index-item ${module.compatible ? "" : "unavailable"}" data-index-id="${esc(module.id)}">
        <div class="module-index-main">
          <div class="module-index-title"><h3>${esc(module.name)}</h3>${module.latest_version ? `<span class="chip">v${esc(module.latest_version)}</span>` : ""}${module.official ? '<span class="chip ok">official</span>' : ""}${module.compiled_backend ? '<span class="chip">compiled</span>' : ""}${module.compatible ? "" : '<span class="chip bad">incompatible</span>'}</div>
          <p>${esc(module.description)}</p>
          <div class="module-index-meta">${moduleIndexMeta(module).map((part) => `<span>${esc(part)}</span>`).join("")}<span>${esc(moduleIndexPlatforms(module))}</span></div>
          ${permissions ? `<div class="module-index-permissions">${permissions}</div>` : ""}
          ${module.compatible ? "" : `<div class="small muted" style="margin-top:6px">${esc(module.incompatible_reason || "Not available for this platform.")}</div>`}
        </div>
        <div class="module-index-action">
          <button class="button ${action === "Update" || action === "Install" ? "" : "ghost"}" type="button" data-install-index="${esc(module.id)}" ${disabled ? "disabled" : ""}>${action}</button>
          ${module.source_type ? `<span class="small muted">${module.source_type === "archive" ? "release" : "git"}</span>` : ""}
        </div>
      </article>`;
    }).join("");
    list.querySelectorAll("[data-install-index]").forEach((button) => {
      const module = modules.find((entry) => entry.id === button.dataset.installIndex);
      if (!module) return;
      button.onclick = () => installIndexModule(module, button);
    });
  }

  async function loadModuleIndex() {
    const list = $("moduleIndexList");
    const status = $("moduleIndexStatus");
    if (!list || list.hasAttribute("aria-busy")) return;
    const node = state.node || "local";
    moduleIndexData = null;
    moduleIndexNode = node;
    list.setAttribute("aria-busy", "true");
    const refreshButton = $("moduleIndexRefresh");
    refreshButton.disabled = true;
    if (status) status.textContent = "Loading…";
    try {
      const data = await api(nodeApi("/module-index", node));
      if (!list.isConnected || (state.node || "local") !== node) return;
      moduleIndexData = data;
      renderModuleIndex();
      // This is the last section. While the list was empty the scroll position
      // was clamped to the old end of the page. Respect subsequent navigation.
      const section = $("moduleIndexSettings");
      if (section.querySelector("h2:focus, #moduleSearch:focus") &&
          section.getBoundingClientRect().top < window.innerHeight) {
        section.scrollIntoView({ block: "start" });
      }
    } catch (error) {
      if (!list.isConnected || (state.node || "local") !== node) return;
      list.innerHTML = `<div class="empty" style="padding:16px"><h3>Module index unavailable</h3><p>${esc(error.message)}</p><p class="small muted">Check the index URL in config.toml on ${esc(machineName(node))}.</p></div>`;
      if (status) status.textContent = "Unavailable";
    } finally {
      list.removeAttribute("aria-busy");
      refreshButton.disabled = false;
    }
  }

  async function installIndexModule(module, button) {
    if (!module?.id) return;
    const node = state.node || "local";
    if (moduleIndexNode !== node) return;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "Installing…";
    try {
      const result = await reviewChange(node, {
        action: "install", index_id: module.id, index_version: module.latest_version || "",
      });
      if (!result) return;
      fleet.invalidate();
      if ((state.node || "local") !== node) return;
      await refreshAfterInstall(result);
      if (result?.sidecar_error) {
        toast("Module installed with a setup error", result.sidecar_error, "bad");
      } else {
        toast(`${module.update_available ? "Module updated" : "Module installed"} on ${machineName(node)}`, result?.module?.name || module.name, "ok");
      }
    } catch (error) {
      toast("Install failed", error.message, "bad");
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }

  async function refreshAfterInstall(result) {
    // refresh() already renders the current view. Select the result first so
    // it doesn't rebuild General and re-fetch the entire catalog on the way.
    const id = result?.module?.id;
    if (!id || state.view !== "settings" || state.settingsTab !== "general") return refresh();
    const previousModule = state.settingsModule;
    state.settingsTab = "modules";
    state.settingsModule = id;
    try {
      await refresh();
    } catch (error) {
      if (state.settingsTab === "modules" && state.settingsModule === id && $("generalPanel")?.hidden === false) {
        state.settingsTab = "general";
        state.settingsModule = previousModule;
      }
      throw error;
    }
    if (state.view === "settings" && state.settingsTab === "modules" && state.settingsModule === id) {
      $("coreView").scrollTop = 0;
      $("settingsModuleSelect")?.focus({ preventScroll: true });
    }
  }

  function hubScope() {
    return `Serving hub: ${esc(state.info?.node?.name || machineName("local"))}`;
  }

  function tailnetAccessHint(config = {}) {
    if (config?.browser_control === false) return "Browser access over Tailscale is disabled on this hub.";
    if (config?.browser_users?.length) return "This hub restricts browser access by login in addition to Tailscale ACLs.";
    return "By default, anyone signed in to Tailscale who can reach this port has full access. On a shared network, restrict access in Tailscale or set browser_users on the hub first.";
  }

  function renderSettingsGeneral() {
    const panel = $("settingsPanel");
    const config = state.info?.config || {};
    const themePath = state.info?.theme_path || "theme.css";
    const themes = state.info?.themes?.length ? state.info.themes : [
      { id: "nocturne", name: "Nocturne" },
    ];
    const selectedTheme = themes.find((theme) => theme.id === config.theme) || themes[0];
    const disconnectTunnel = nativeDisconnect();
    const keepScreenOn = nativeKeepScreenOn();
    const backgroundKeepAlive = nativeBackgroundKeepAlive();
    const mobileSettings = (disconnectTunnel || keepScreenOn || backgroundKeepAlive)
      ? `<article class="card flat settings-section" id="mobileSettings"><div class="card-title settings-section-head"><h2>Mobile</h2><span class="small muted">This device</span></div><div class="settings-section-body">
        ${keepScreenOn ? `<label class="row small" style="margin:0 0 8px"><input type="checkbox" id="keepScreenOnToggle" ${keepScreenOn.get() ? "checked" : ""}> Keep screen on</label><p class="small muted" style="margin:0 0 14px">Prevents the screen from sleeping while Orqella is in the foreground. The system screen timeout is unchanged.</p>` : ""}
        ${backgroundKeepAlive ? `<label class="row small" style="margin:0 0 8px"><input type="checkbox" id="backgroundKeepAliveToggle" ${backgroundKeepAlive.get() ? "checked" : ""}> Keep connection alive in the background</label><p class="small muted" style="margin:0 0 14px">Optional when switching apps. Android shows an ongoing notification. iOS uses background location but does not record new places.</p>` : ""}
        ${typeof window.OrqellaNative?.switchHub === "function" ? `<button class="button ghost" id="switchHub">Switch hub</button>` : ""}
        ${typeof window.OrqellaNative?.openConnectionSettings === "function" ? `<button class="button ghost" id="connectionSettings">Connection settings</button>` : ""}
        ${disconnectTunnel ? `<p class="small muted" style="margin:0 0 10px">Disconnecting stops automatic reconnection. This device remembers your hub and keeps you signed in to Tailscale.</p><button class="button ghost" id="disconnectTunnel">Disconnect from hub</button>` : ""}
        </div></article>`
      : "";
    const version = state.info?.version || "unknown";
    const build = state.info?.commit && state.info.commit !== "unknown" ? state.info.commit : "unknown";
    panel.innerHTML = `<div class="stack" id="generalPanel">
      <nav class="settings-jumps" aria-label="Jump to a general setting"></nav>
      <article class="card flat settings-section" id="generalSettings">
        <div class="card-title settings-section-head"><h2>Hub details</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
        <div class="row wrap small muted"><span>Origin <b class="mono">${esc(config.origin || location.origin)}</b></span><span>Version <b class="mono">${esc(version)}</b></span><span>Build <b class="mono">${esc(build)}</b></span>
        <label class="row small"><input type="checkbox" id="auditToggle" ${config.audit?.enabled ? "checked" : ""}> Log Events</label></div>
        </div>
      </article>
      ${mobileSettings}
      <article class="card flat settings-section" id="machineSettings">
        <div class="card-title settings-section-head"><h2>Machines &amp; daemon updates</h2><span class="small muted">Fleet · Each update applies to one machine</span></div>
        <div class="settings-section-body">
        <p class="small muted">${config.tailnet?.fleet === false ? "Automatic discovery is disabled on this hub." : "Enable Direct on each hub for automatic discovery over Tailscale. No pairing code is needed."}</p>
        <div class="peer-list" id="machineList"></div>
        <details class="small" style="margin-top:12px"><summary class="muted">Advanced: manual pairing</summary>
        <p class="small muted">For a route outside automatic discovery, such as a direct LAN URL, create a code on the target hub and enter it on the other hub.</p>
        <div class="row wrap" style="margin-top:8px"><button class="button ghost small-button" id="pairThisMachine">Create code on serving hub</button></div>
        <div class="small muted" id="pairCodeBox" style="margin-top:8px" hidden></div>
        <div class="row wrap" style="margin-top:8px"><input class="field" id="pairTargetUrl" placeholder="Target URL (http://host:9477)" autocomplete="off" spellcheck="false"><input class="field" id="pairCodeInput" placeholder="Pairing code" autocomplete="off" spellcheck="false"><select class="field" id="pairTransport" aria-label="Pair transport"><option value="direct">Direct</option><option value="tailnet">Tailnet</option></select><button class="button ghost small-button" id="pairConnect">Add machine</button></div>
        <div class="small muted" id="pairStatus" style="margin-top:6px" hidden></div>
        </details>
        </div>
      </article>
      <article class="card flat settings-section" id="directSettings">
        <div class="card-title settings-section-head"><h2>Direct over Tailscale</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
        <p class="small muted">For phone or remote access, install and sign in to Tailscale on this hub, then enable Direct. ${tailnetAccessHint(config.tailnet)} For local browser access, run <code>orqella open</code> on the hub.</p>
        <div class="small" id="tailnetStatusLine" role="status">Checking…</div>
        <div class="small muted" id="tailnetHint" style="margin-top:4px"></div>
        <div class="row wrap" style="margin-top:8px"><button class="button ghost small-button" id="tailnetRefresh">Refresh</button><button class="button" id="tailnetToggle">Enable Direct</button><button class="button ghost small-button" id="tailnetRepair" hidden>Retry setup</button><button class="button ghost small-button" id="tailnetAdmin" hidden>Finish setup</button></div>
        <div class="small" id="tailnetError" role="alert" style="margin-top:6px;color:var(--red);overflow-wrap:anywhere" hidden></div>
        <div class="peer-list" id="tailnetPeerList"></div>
        </div>
      </article>
      <article class="card flat settings-section" id="themeSettings">
        <div class="card-title settings-section-head"><h2>Theme</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
        <div class="theme-row"><select class="field" id="themeSelect" aria-label="Dashboard theme">${themes.map((theme) => `<option value="${esc(theme.id)}" ${theme.id === selectedTheme.id ? "selected" : ""}>${esc(theme.name)}</option>`).join("")}</select><button class="button ghost small-button" id="reloadTheme">Reload</button></div><div class="small muted" style="margin-top:8px">Personal override: <span class="mono theme-path">${esc(themePath)}</span></div>
        <div class="theme-agent" style="margin-top:16px"><label class="form-label" for="themePrompt">Create a theme with the default agent</label><textarea class="field" id="themePrompt" rows="3" placeholder="Describe the colors, mood, and contrast you want…"></textarea><div class="small muted" style="margin-top:5px">The agent creates a new standalone theme and adds it to the picker.</div><div class="row wrap" style="margin-top:8px"><button class="button" id="generateTheme">Create theme</button><span class="small muted" id="themeAgentStatus"></span></div></div>
        </div>
      </article>
      <article class="card flat settings-section" id="shellSettings">
        <div class="card-title settings-section-head"><div><h2>Shell updates</h2><p class="small muted">${hubScope()}</p><p class="small muted" style="margin:4px 0 0" id="shellStatusLine">Loading…</p></div><button class="button ghost small-button" id="shellCheck">Check hub for updates</button></div>
        <div class="settings-section-body">
          <div class="small muted" id="shellDetail" style="margin-bottom:4px"></div>
          <div class="small" id="shellError" role="alert" style="color:var(--red);margin-top:4px;overflow-wrap:anywhere" hidden></div>
          <h3 style="margin-top:12px">Fleet</h3>
          <div class="peer-list" id="shellFleet" style="margin-top:10px">Loading machines…</div>
          <div class="row wrap" style="margin-top:10px"><button class="button" id="shellUpdate">Update serving hub</button><button class="button ghost small-button" id="shellUpdateFleet">Update entire fleet</button></div>
          <div id="shellResults" role="status" class="peer-list" hidden></div>
          <div class="row wrap" style="margin-top:8px"><button class="button small-button" id="shellRetry" hidden>Retry failed</button><button class="button ghost small-button" id="shellReload" hidden>Reload dashboard</button></div>
          <p class="small muted" style="margin:8px 0 0">The shell is served by the hub on its own origin. A bundle update replaces only UI files; the daemon keeps running.</p>
        </div>
      </article>
      <div id="changeHistory"></div>
      <article class="card flat settings-section" id="moduleIndexSettings">
        <div class="card-title settings-section-head"><div><h2>Install module</h2><p class="small muted" style="margin:4px 0 0">Selected machine: <b>${esc(machineName(state.node))}</b>. Installs and builds run on this machine.</p></div><div class="row wrap"><button class="button ghost small-button" type="button" id="moduleIndexRefresh">Refresh</button><button class="button small-button" id="newModule">Build</button></div></div>
        <div class="settings-section-body">
          <details class="module-install-advanced">
            <summary>Install from a URL or local path</summary>
            <div class="install-bar" style="padding:9px 0 0"><input class="field" id="installPath" aria-label="Git URL or path on the selected machine" placeholder="git URL or /path/to/module"><input class="field install-branch" id="installBranch" aria-label="Git branch (optional)" placeholder="branch (optional)"><button class="button ghost" id="installButton">Install</button></div>
          </details>
          <div class="module-index-toolbar"><input type="search" class="field" id="moduleSearch" aria-label="Search modules" placeholder="Search modules" autocomplete="off"><span class="small muted" id="moduleIndexStatus" role="status">Loading…</span></div>
          <div class="module-index-list" id="moduleIndexList"><p class="small muted" style="padding:12px">Loading module index…</p></div>
        </div>
      </article>
    </div>`;
    $("auditToggle").onchange = async (event) => {
      const toggle = event.target;
      toggle.disabled = true;
      try {
        const result = await api("/api/v1/config/audit", { method: "POST", body: JSON.stringify({ enabled: toggle.checked }) });
        if (result?.ok === false || result?.enabled !== toggle.checked) throw new Error(result?.error || "Change not confirmed by the hub.");
        if (state.info?.config?.audit) state.info.config.audit.enabled = result.enabled;
        toast("Log events updated", result.enabled ? "Recording." : "Off.", "ok");
      } catch (error) {
        toggle.checked = !toggle.checked;
        toast("Could not update log events", error.message, "bad");
      } finally {
        toggle.disabled = false;
      }
    };
    $("reloadTheme").onclick = () => location.reload();
    $("themeSelect").onchange = async (event) => {
      const picker = event.target;
      const previous = state.info?.config?.theme;
      picker.disabled = true;
      try {
        const result = await api("/api/v1/config/theme", { method: "POST", body: JSON.stringify({ theme: picker.value }) });
        if (result?.ok === false || !result?.theme) throw new Error(result?.error || "Theme change not confirmed by the hub.");
        await applyTheme(result.theme);
        toast("Theme changed", picker.selectedOptions[0]?.textContent || result.theme, "ok");
      } catch (error) {
        if (previous) picker.value = previous;
        toast("Could not change theme", error.message, "bad");
      } finally {
        picker.disabled = false;
      }
    };
    $("generateTheme").onclick = () => state.info?.config?.agent?.command === ""
      ? showSettingsTab("agents") : generateTheme();
    window.OrqellaHistory.mount({ container: $("changeHistory"), state, api, toast, render, defer: true });
    const jumps = panel.querySelector(".settings-jumps");
    for (const id of ["moduleIndexSettings", "themeSettings", "mobileSettings", "machineSettings", "directSettings", "shellSettings", "changeHistory"]) {
      const section = $(id);
      const heading = section?.querySelector("h2");
      if (!heading) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button ghost small-button";
      button.textContent = heading.textContent;
      button.onclick = () => {
        const target = id === "moduleIndexSettings" ? $("moduleSearch") : heading;
        heading.tabIndex = -1;
        target.focus({ preventScroll: true });
        section.scrollIntoView({ block: "start" });
      };
      jumps.append(button);
    }
    $("switchHub")?.addEventListener("click", () => window.OrqellaNative.switchHub());
    $("connectionSettings")?.addEventListener("click", () => window.OrqellaNative.openConnectionSettings());
    fleet.bindShellSettings();
    updateThemeAgentUi();
    if (disconnectTunnel) {
      $("disconnectTunnel").onclick = () => {
        toast("Disconnecting from hub", "Automatic reconnection will stop.");
        disconnectTunnel();
      };
    }
    if (keepScreenOn) {
      $("keepScreenOnToggle").onchange = (event) => {
        const enabled = event.target.checked;
        keepScreenOn.set(enabled);
        toast(
          enabled ? "Screen will stay on" : "Screen timeout restored",
          enabled
            ? "Orqella will keep the screen awake while it is in the foreground."
            : "The system screen timeout applies again.",
          "ok",
        );
      };
    }
    if (backgroundKeepAlive) {
      $("backgroundKeepAliveToggle").onchange = (event) => {
        const enabled = event.target.checked;
        backgroundKeepAlive.set(enabled);
        toast(
          enabled ? "Background connection requested" : "Background connection off",
          enabled
            ? "Your device may ask for permission to stay connected when you switch apps."
            : "The connection is only kept active in the foreground.",
        );
      };
    }
    $("pairThisMachine").onclick = pairThisMachine;
    $("pairConnect").onclick = pairConnect;
    $("tailnetRefresh").onclick = () => requestTailnetStatus();
    $("tailnetToggle").onclick = () => requestTailnetStatus(state.tailnetStatus?.enabled ? "disable" : "enable");
    $("tailnetRepair").onclick = () => requestTailnetStatus("enable");
    $("tailnetAdmin").onclick = openTailscaleAdmin;
    $("newModule").onclick = () => selectView("build");
    $("moduleIndexRefresh").onclick = () => void loadModuleIndex();
    $("moduleSearch").oninput = () => renderModuleIndex();
    void loadModuleIndex();
    renderMachineList();
    void requestTailnetStatus();
    $("installButton").onclick = async () => {
      const source = $("installPath").value.trim();
      const branch = $("installBranch").value.trim();
      if (!source) return;
      const node = state.node || "local";
      const payload = /^(https?:|ssh:|git@|git:|file:)/.test(source) ? { url: source, branch } : { path: source };
      try {
        const result = await reviewChange(node, { action: "install", ...payload });
        if (!result) return;
        fleet.invalidate();
        if ((state.node || "local") !== node) return;
        await refreshAfterInstall(result);
        if (result?.sidecar_error) {
          toast("Module installed with a setup error", result.sidecar_error, "bad");
        } else {
          toast(`Module installed on ${machineName(node)}`, result.module.name, "ok");
        }
      } catch (error) { toast("Install failed", error.message, "bad"); }
    };
  }


  function mountSettingsFrames(panel, modules = selectedModules()) {
    panel.querySelectorAll("iframe[data-settings-frame]").forEach((frame) => {
      const moduleId = frame.dataset.settingsFrame;
      const module = modules.find((entry) => entry.id === moduleId);
      if (!module || !moduleUsable(module)) {
        frame.remove();
        return;
      }
      const nonce = global.OrqellaFrames.setFrameNonce(frame, "settings", moduleId);
      const isolated = Boolean(moduleOriginFor(module));
      if (isolated) {
        frame.setAttribute("sandbox", moduleFrameSandbox(module));
        frame.src = moduleFrameSrc(module, "settings", "", nonce);
      } else {
        const prefix = module.remote_node ? `/n/${encodeURIComponent(module.remote_node)}` : "";
        frame.src = `${prefix}/m/${encodeURIComponent(module.id)}/settings${frameHash(nonce, module.ws_token)}`;
      }
      state.settingsFrames.set(moduleId, frame);
    });
  }

  function workspaceAgentOptions(selected) {
    const registry = state.agentRegistry || {};
    let entries = Array.isArray(registry.harnesses)
      ? registry.harnesses.filter((entry) => entry.command !== "")
      : [];
    if (!entries.length) {
      entries = (state.info?.config?.agent_presets || [])
        .filter((preset) => preset.id !== "custom")
        .map((preset) => ({ id: preset.id, label: preset.name }));
    }
    if (selected && !entries.some((entry) => entry.id === selected)) {
      entries = [{ id: selected, label: `${selected} (custom)` }, ...entries];
    }
    return entries;
  }

  function updateWorkspaceAgentUi(panel) {
    const harness = agentHarnessModule();
    if (!harness) return;
    const select = panel.querySelector("#workspaceDefaultAgent");
    if (!select) return;
    const selected = state.agentRegistry?.default || select.value || harness.config?.default_harness || "";
    const entries = workspaceAgentOptions(selected);
    select.innerHTML = entries
      .map((entry) => `<option value="${esc(entry.id)}" ${entry.id === selected ? "selected" : ""}>${esc(entry.label)}</option>`)
      .join("");
    const waiting = Boolean(panel.querySelector("iframe[data-agent-registry]")) && !state.agentRegistry;
    select.disabled = waiting || entries.length === 0;
    const hidden = panel.querySelector('[data-config-field="default_harness"]');
    if (hidden) hidden.value = selected;
    const status = panel.querySelector("#workspaceDefaultStatus");
    if (status) {
      if (waiting) status.textContent = "Loading agents…";
      else if (entries.length) status.textContent = "Changes apply to new conversations.";
      else status.textContent = "No enabled agents in the registry.";
    }
  }

  async function saveWorkspaceDefault(harness, value) {
    if (!harness) throw new Error("Agent Harness is no longer installed on the serving hub.");
    const values = {};
    for (const field of harness.config_schema?.fields || []) {
      values[field.key] = field.key === "default_harness"
        ? value
        : (harness.config?.[field.key] ?? field.default);
    }
    const result = await api(`/api/v1/modules/${encodeURIComponent(harness.id)}/config`, {
      method: "POST",
      body: JSON.stringify({ values }),
    });
    const updated = result.module;
    if (!updated || result.ok === false) throw new Error(result.error || "Default agent change was not confirmed.");
    const local = state.localModules.findIndex((entry) => entry.id === harness.id);
    if (local >= 0) state.localModules[local] = { ...state.localModules[local], ...updated };
    const installed = state.modules.findIndex((entry) => entry.id === harness.id);
    if (state.node === "local" && installed >= 0) state.modules[installed] = { ...state.modules[installed], ...updated };
  }

  async function saveBuildAgent(agent) {
    const result = await api("/api/v1/config/agent", { method: "POST", body: JSON.stringify(agent) });
    if (!result?.agent || result.ok === false) throw new Error(result?.error || "Save not confirmed by the hub.");
    state.info.config.agent = result.agent;
    state.info.agent_available = result.agent_available;
    return result;
  }

  async function installOpenCode() {
    const result = await api("/api/v1/setup/opencode", { method: "POST", body: "{}" });
    if (result?.ok !== true) throw new Error(result?.error || "Installation not confirmed by the hub.");
    return result;
  }

  function renderSettingsAgents() {
    const panel = $("settingsPanel");
    if (!panel) return;
    const config = state.info?.config || {};
    const agent = config.agent || {};
    const agentViewer = agent.viewer || {};
    const resolvedViewer = agent.resolved_viewer || {};
    const agentPresets = config.agent_presets || [];
    const agentEnv = Object.entries(agent.env || {}).map(([key, value]) => `${key}=${value}`).join("\n");
    const agentPreset = agentPresets.find((item) => item.id === (agent.preset || "custom"));
    const harness = agentHarnessModule();
    const hubSelected = state.node === "local";
    if (harness?.has_settings) state.agentRegistry = null;
    const harnessConfig = harness?.config || {};
    const workspaceFields = (harness?.config_schema?.fields || [])
      .filter((field) => field.key !== "default_harness");
    const workspaceDefault = state.agentRegistry?.default || harnessConfig.default_harness || "opencode";
    const workspaceChoices = workspaceAgentOptions(workspaceDefault);
    const workspaceStatus = !harness
      ? "Not installed"
      : !harness.enabled
        ? "Disabled"
        : harness.sidecar?.state === "running"
          ? "Running"
          : "Stopped";
    const workspaceChip = harness && harness.enabled && harness.sidecar?.state === "running" ? "ok" : "warn";
    const pendingPermissions = harness?.pending_permissions?.length || 0;

    panel.innerHTML = `<div class="stack">
      <article class="card">
        <div class="row wrap spread"><h2>Defaults</h2><span class="small muted">${hubScope()}</span></div>
        <div class="separator" style="margin:13px 0 15px"></div>
        <div class="row spread"><h3>Build &amp; background jobs</h3><span class="small muted" id="agentCurrent">${agent.command ? esc(agentPreset?.name || agent.preset || "Custom") : "Not configured"}</span></div>
        <p class="small muted" style="margin:8px 0 12px">Used by builds, background jobs, and authorized modules on the serving hub. Other machines use their own defaults.</p>
        <p class="small muted" style="margin:8px 0 12px">Choose an installed agent and save. Sign in to it on the hub first. These presets can edit files without prompting and may use paid services.</p>
        <div class="form-grid">
          <div><label for="agentPreset" class="form-label">Preset</label><select class="field" id="agentPreset">${agentPresets.map((item) => `<option value="${esc(item.id)}" ${item.id === (agent.preset || "custom") ? "selected" : ""}>${esc(item.name)}${item.detected ? " · detected" : ""}</option>`).join("")}</select></div>
          <div><label class="form-label">Command</label><input class="field" id="agentCommand" value="${esc(agent.command || "")}" autocomplete="off"></div>
          <div><label class="form-label">Timeout (seconds, 0 = none)</label><input class="field" id="agentTimeout" type="number" min="0" max="86400" value="${esc(agent.timeout_secs ?? 0)}"></div>
        </div>
        <label class="form-label" style="display:block;margin:12px 0 5px">Arguments — one per line</label>
        <textarea class="field" id="agentArgs" rows="4" spellcheck="false">${esc((agent.args || []).join("\n"))}</textarea>
        <label class="form-label" style="display:block;margin:12px 0 5px">Environment — KEY=VALUE per line</label>
        <textarea class="field" id="agentEnv" rows="4" spellcheck="false" placeholder="ANTHROPIC_BASE_URL=http://127.0.0.1:8080&#10;ANTHROPIC_AUTH_TOKEN=${"${"}ANTHROPIC_AUTH_TOKEN}">${esc(agentEnv)}</textarea>
        <p class="small muted" id="agentPresetHint" style="margin-top:7px">${esc(agentPreset?.hint || "The command receives the prompt as its final argument.")}</p>
        <details class="agent-advanced" style="margin-top:12px">
          <summary class="small muted" style="cursor:pointer">Advanced: conversation viewer</summary>
          <p class="small muted" style="margin:8px 0 10px">Conversations open in the Agent Harness workspace by default. Override only if you use another viewer. Use <span class="mono">{session}</span> and <span class="mono">{root}</span> in the path or URL.</p>
          <div class="form-grid">
            <div><label class="form-label">Viewer module</label><input class="field" id="agentViewerModule" value="${esc(agentViewer.module || "")}" placeholder="${esc(resolvedViewer.module || "agent-harness")}" autocomplete="off"></div>
            <div><label class="form-label">Viewer mount</label><input class="field" id="agentViewerMount" value="${esc(agentViewer.mount || "")}" placeholder="${esc(resolvedViewer.mount || "opencode")}" autocomplete="off"></div>
            <div><label class="form-label">Viewer path</label><input class="field" id="agentViewerPath" value="${esc(agentViewer.path || "")}" placeholder="${esc(resolvedViewer.path || "/?session={session}")}" autocomplete="off"></div>
            <div><label class="form-label">External viewer URL</label><input class="field" id="agentViewerUrl" value="${esc(agentViewer.url || "")}" placeholder="https://example.com/conversation/{session}" autocomplete="off"></div>
          </div>
          <p class="small muted" style="margin-top:7px">Build tracks progress here on this machine. Choose “Open conversation automatically” in Build to follow the agent in its viewer. A timeout of <span class="mono">0</span> allows long builds; a positive value stops the process and can leave a service-backed session running.</p>
          <p class="small muted">For custom endpoints, set the variables the selected CLI expects. Claude Code uses <span class="mono">ANTHROPIC_BASE_URL</span> / <span class="mono">ANTHROPIC_AUTH_TOKEN</span>; Codex can use its provider config or <span class="mono">--oss --local-provider</span>; OpenCode uses its provider config.</p>
        </details>
        <div class="row wrap" style="margin-top:14px"><button class="button" id="saveAgent">Save agent</button><span class="small muted" id="agentSaveStatus" role="status"></span></div>
        <div class="row wrap" style="margin-top:16px"><button class="button ghost small-button" type="button" id="installOpencode">Install OpenCode</button><span class="small muted">Starts its local service and tries to select a free model on a new install. No workspace required.</span></div>
      </article>

      <article class="card">
        <div class="row wrap spread"><h2>Workspace</h2><span class="small muted">${hubScope()}</span><span class="chip ${workspaceChip}">${esc(workspaceStatus)}</span></div>
        <p class="small muted" style="margin:8px 0 12px">Agent Harness is an optional app for conversations, approvals and transcripts. Its default agent is separate from Build.</p>
        ${harness?.enabled ? `<label class="form-label" for="workspaceDefaultAgent">New conversations</label><select class="field" id="workspaceDefaultAgent" ${harness.has_settings || !workspaceChoices.length ? "disabled" : ""}>${workspaceChoices.map((entry) => `<option value="${esc(entry.id)}" ${entry.id === workspaceDefault ? "selected" : ""}>${esc(entry.label)}</option>`).join("")}</select><p class="small muted" id="workspaceDefaultStatus" style="margin:7px 0">Changes apply to new conversations.</p>` : ""}
        <div class="row wrap">
          ${harness ? `<button class="button ghost small-button" type="button" data-open-workspace ${harness.enabled && harness.has_page ? "" : "disabled"}>Open workspace</button><button class="button ghost small-button" type="button" data-open-module-details>Module details</button>` : `<button class="button ghost small-button" type="button" data-open-install>Find Agent Harness</button>`}
          ${pendingPermissions ? `<button class="button small-button" type="button" data-review-agent-permissions>Review permissions</button>` : ""}
        </div>
        ${workspaceFields.length ? `<form class="form-grid config-form" data-config-form="${esc(harness.id)}" style="margin-top:14px">
          ${workspaceFields.map((field) => fieldControl(harness, field)).join("")}
          <input type="hidden" data-config-field="default_harness" data-config-type="text" value="${esc(workspaceDefault)}">
          <div class="row wrap"><button class="button" type="submit">Save workspace settings</button><span class="small muted" data-config-status="${esc(harness.id)}"></span></div>
        </form>` : ""}
      </article>
      <article class="card flat settings-ui-card" ${harness ? "" : "hidden"}>
        ${hubSelected && harness?.has_settings && harness.enabled && moduleUsable(harness) ? `<iframe class="settings-frame" data-settings-frame="${esc(harness.id)}" data-agent-registry name="agent-registry" title="Agent registry" allow="clipboard-write; fullscreen" allowfullscreen sandbox="${moduleFrameSandbox(harness)}"></iframe>` : `<div style="padding:18px"><div class="row spread"><h2>Agent registry</h2><span class="small muted">${hubScope()}</span></div><p class="small muted" style="margin:8px 0 0">${!hubSelected ? `Select ${esc(machineName("local"))} in the machine menu to manage its agent registry.` : !harness ? "Install Agent Harness to define the agents available in the workspace." : "Enable Agent Harness in Module details to manage the agent registry."}</p></div>`}
      </article>

    </div>`;

    // Workspace navigation and module frames use the selected machine, while
    // agent configuration always belongs to the serving hub.
    if (!hubSelected) {
      const links = panel.querySelectorAll("[data-open-workspace], [data-open-module-details], [data-open-install]");
      links.forEach((button, index) => {
        if (index) return button.remove();
        button.textContent = `Select ${machineName("local")} to manage Agent Harness`;
        button.disabled = false;
        button.onclick = (event) => {
          event.stopPropagation();
          $("nodeButton").click();
        };
      });
    }

    $("agentPreset").onchange = (event) => {
      const selected = agentPresets.find((item) => item.id === event.target.value);
      if (selected && selected.id !== "custom") {
        $("agentCommand").value = selected.command || "";
        $("agentArgs").value = (selected.args || []).join("\n");
      }
      $("agentPresetHint").textContent = selected?.hint || "The command receives the prompt as its final argument.";
    };
    const saveAgent = $("saveAgent");
    const agentStatus = $("agentSaveStatus");
    const agentCurrent = $("agentCurrent");
    saveAgent.onclick = async () => {
      const env = {};
      for (const line of $("agentEnv").value.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const index = trimmed.indexOf("=");
        if (index <= 0) {
          agentStatus.textContent = "Environment lines must be KEY=VALUE.";
          return;
        }
        env[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
      }
      const args = $("agentArgs").value.split("\n").map((line) => line.trim()).filter(Boolean);
      const timeout = Number($("agentTimeout").value);
      if (!Number.isInteger(timeout) || timeout < 0 || timeout > 86400) {
        agentStatus.textContent = "Enter a whole number of seconds from 0 (no timeout) to 86400.";
        return;
      }
      saveAgent.disabled = true;
      agentStatus.textContent = "Saving…";
      try {
        const result = await saveBuildAgent({
          preset: $("agentPreset").value,
          command: $("agentCommand").value.trim(),
          args,
          env,
          timeout_secs: timeout,
          viewer: {
            kind: $("agentViewerUrl").value.trim() ? "url" : $("agentViewerModule").value.trim() ? "module" : $("agentViewerMount").value.trim() ? "app" : "",
            module: $("agentViewerModule").value.trim(),
            mount: $("agentViewerMount").value.trim(),
            path: $("agentViewerPath").value.trim(),
            url: $("agentViewerUrl").value.trim(),
            title: "",
          },
        });
        const savedPreset = agentPresets.find((item) => item.id === result.agent.preset);
        agentCurrent.textContent = savedPreset?.name || result.agent.preset;
        agentStatus.textContent = result.agent_available === false ? "Saved. Command not found on the hub. Install it or enter its full path." : "Saved";
        saveAgent.textContent = "Save agent";
        toast("Agent updated", result.agent.preset, "ok");
      } catch (error) {
        agentStatus.textContent = error.message;
        saveAgent.textContent = "Retry save";
        toast("Could not update agent", error.message, "bad");
      } finally {
        saveAgent.disabled = false;
      }
    };

    const installOpencode = $("installOpencode");
    if (installOpencode) {
      installOpencode.onclick = async () => {
        const label = installOpencode.textContent;
        installOpencode.disabled = true;
        installOpencode.textContent = "Installing…";
        try {
          const result = await installOpenCode();
          const detail = result.opencode?.model
            ? `free model ${result.opencode.model}`
            : (result.actions?.[0] || "installed");
          const warning = result.warnings?.[0];
          toast(warning ? "OpenCode needs attention" : "OpenCode ready", warning || detail, warning ? "" : "ok");
          // The module caches probes for 30 seconds; refresh its OpenCode
          // entry so the registry and New session show it immediately.
          if (harness?.enabled) await api(`/api/v1/modules/${encodeURIComponent(AGENT_HARNESS_ID)}/rpc`, {
            method: "POST",
            body: JSON.stringify({
              method: "backend.request",
              params: { method: "POST", path: "/api/registry/probe", body: { id: "opencode" } },
            }),
          }).catch(() => {});
          try {
            state.info = await api("/api/v1/info");
            if (installOpencode.isConnected) {
              releaseSettingsFrames();
              renderSettingsAgents();
            }
          } catch (error) {
            toast("Could not refresh agent settings", error.message, "bad");
          }
        } catch (error) {
          toast("Could not install OpenCode", error.message, "bad");
        } finally {
          installOpencode.disabled = false;
          installOpencode.textContent = label;
        }
      };
    }

    const workspaceSelect = $("workspaceDefaultAgent");
    if (workspaceSelect && harness) {
      workspaceSelect.onchange = async () => {
        const value = workspaceSelect.value;
        const status = $("workspaceDefaultStatus");
        const frame = panel.querySelector('iframe[data-agent-registry]');
        const hidden = panel.querySelector('[data-config-field="default_harness"]');
        if (hidden) hidden.value = value;
        if (frame) {
          if (status) status.textContent = "Saving…";
          frame.contentWindow?.postMessage(
            { type: "orqella:set-agent-default", id: value },
            moduleOriginFor(harness) || "*",
          );
          return;
        }
        if (status) status.textContent = "Saving…";
        workspaceSelect.disabled = true;
        try {
          await saveWorkspaceDefault(agentHarnessModule(), value);
          if (status) status.textContent = "Saved";
          toast("Default agent updated", value, "ok");
        } catch (error) {
          workspaceSelect.value = agentHarnessModule()?.config?.default_harness || workspaceDefault;
          if (hidden) hidden.value = workspaceSelect.value;
          if (status) status.textContent = error.message;
          toast("Could not update default agent", error.message, "bad");
        } finally {
          workspaceSelect.disabled = false;
        }
      };
      updateWorkspaceAgentUi(panel);
    }

    const registryFrame = panel.querySelector("iframe[data-agent-registry]");
    if (state.agentRegistryHandler) window.removeEventListener("message", state.agentRegistryHandler);
    state.agentRegistryHandler = (event) => {
      const frame = panel.querySelector("iframe[data-agent-registry]");
      if (!frame || event.source !== frame.contentWindow) return;
      const expectedOrigin = moduleOriginFor(harness);
      if (expectedOrigin ? event.origin !== expectedOrigin : event.origin !== "null") return;
      const message = event.data;
      if (!message || typeof message !== "object") return;
      if (message.type === "orqella:agent-registry") {
        state.agentRegistry = {
          harnesses: Array.isArray(message.harnesses) ? message.harnesses : [],
          default: typeof message.default === "string" ? message.default : "",
        };
        updateWorkspaceAgentUi(panel);
        return;
      }
      if (message.type === "orqella:agent-registry-error") {
        updateWorkspaceAgentUi(panel);
        const status = panel.querySelector("#workspaceDefaultStatus");
        if (status) status.textContent = message.message || "Could not update the default agent.";
        toast("Could not update default agent", message.message || "Registry error", "bad");
      }
    };
    window.addEventListener("message", state.agentRegistryHandler);
    clearTimeout(state.agentRegistryTimer);
    state.agentRegistryTimer = registryFrame
      ? setTimeout(() => {
          if (state.settingsTab !== AGENTS_TAB || state.agentRegistry) return;
          const status = panel.querySelector("#workspaceDefaultStatus");
          if (status) status.textContent = "Update Agent Harness to manage the default here.";
        }, 4000)
      : null;

    if (harness) {
      bindModuleConfigForm(harness, panel, "local");
      if (hubSelected) panel.querySelectorAll("[data-open-workspace]").forEach((button) => button.onclick = () => selectModule(harness.id));
      if (hubSelected) panel.querySelectorAll("[data-open-module-details]").forEach((button) => button.onclick = () => {
        state.settingsModule = harness.id;
        showSettingsTab("modules");
      });
      panel.querySelectorAll("[data-review-agent-permissions]").forEach((button) => button.onclick = () => openPermissions(harness.id));
    }
    if (hubSelected) panel.querySelectorAll("[data-open-install]").forEach((button) => button.onclick = () => openModuleIndex("Agent Harness"));
    mountSettingsFrames(panel, state.localModules);
  }

  function updateSource(value) {
    return value?.result || value || {};
  }

  function updateOutcome(value) {
    const source = updateSource(value);
    if (!value || value.ok === false || source.ok === false) {
      return {
        action: "blocked",
        reason: value?.error || source.error || "check failed",
        source,
      };
    }
    if (source.available !== true) return { action: "current", reason: "up to date", source };
    return { action: "update", reason: "", source };
  }

  function machineName(nodeId) {
    const node = state.nodes?.find((candidate) => candidate.id === nodeId);
    return node?.name || (nodeId === "local" ? "this machine" : nodeId);
  }

  function setMachineButton(button, label, { disabled = false, ghost = true, phase = "idle" } = {}) {
    if (!button) return;
    button.dataset.phase = phase;
    button.disabled = disabled;
    button.textContent = label;
    button.classList.toggle("ghost", ghost);
  }

  function resetMachineButton(button) {
    setMachineButton(button, "Check for updates");
  }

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

  function renderMachineList() {
    const list = $("machineList");
    if (!list) return;
    const nodes = state.nodes || [];
    const local = nodes.find((node) => node.local) || {
      id: "local",
      name: "this machine",
      online: true,
      local: true,
    };
    const machines = nodes.length ? nodes : [local];
    list.innerHTML = machines.map((node) => {
      const online = node.local || node.online;
      const checked = node.local ? "" : checkedAge(node.checked_at);
      const transport = node.local
        ? "Serving hub"
        : node.active_transport === "tailnet"
          ? "Tailnet"
          : node.active_transport === "direct"
            ? "Direct"
            : "Machine";
      const meta = `${transport}${checked ? ` · checked ${checked}` : ""}`;
      return `<article class="peer-card machine-row" data-machine="${esc(node.id)}"><div class="peer-main"><b>${esc(node.name || node.id)}</b><small>${esc(meta)}</small></div><div class="machine-actions"><span class="chip ${online ? "ok" : "bad"}">${online ? "online" : "offline"}</span><button class="button ghost small-button" data-machine-action="${esc(node.id)}" ${online ? "" : "disabled"}>Check for updates</button></div></article>`;
    }).join("");
    list.querySelectorAll("[data-machine-action]").forEach((button) => {
      button.onclick = () => machineAction(button.dataset.machineAction, button);
    });
  }

  async function reloadMachines() {
    const nodes = await api("/api/v1/nodes");
    state.nodes = Array.isArray(nodes) ? nodes : [];
    renderMachineList();
  }

  async function pairThisMachine(event) {
    const button = event.currentTarget;
    const box = $("pairCodeBox");
    button.disabled = true;
    button.textContent = "Creating code…";
    try {
      const result = await api("/api/v1/pairing/start", {
        method: "POST",
        body: "{}",
      });
      if (!result?.code) throw new Error(result?.error || "No pairing code returned.");
      if (box) {
        box.hidden = false;
        box.textContent = `Code ${result.code} · expires in ${Math.round(result.expires_in_secs / 60)} min. On the other hub, enter this code and a URL it can reach for ${machineName("local")}.`;
      }
      toast("Pairing code ready", "Enter it on the other machine.", "ok");
    } catch (error) {
      toast("Could not create a pairing code", error.message, "bad");
    } finally {
      button.disabled = false;
      button.textContent = "Create code on serving hub";
    }
  }

  async function pairConnect(event) {
    const button = event.currentTarget;
    const code = String($("pairCodeInput")?.value || "").trim();
    const targetUrl = String($("pairTargetUrl")?.value || "").trim();
    const transport = String($("pairTransport")?.value || "direct");
    const status = $("pairStatus");
    if (!code || !targetUrl) {
      toast("Pairing details required", "Enter the target URL and pairing code.", "bad");
      return;
    }
    button.disabled = true;
    button.textContent = "Adding…";
    if (status) {
      status.hidden = false;
      status.textContent = "Claiming the code…";
    }
    try {
      const result = await api("/api/v1/pairing/connect", {
        method: "POST",
        body: JSON.stringify({
          code,
          target_url: targetUrl,
          transport,
        }),
      });
      if (!result?.target) throw new Error(result?.error || "Pairing was not confirmed.");
      if (status) status.textContent = `Added ${result.target.name || result.target.machine_id || "machine"}.`;
      if ($("pairCodeInput")) $("pairCodeInput").value = "";
      try {
        await reloadMachines();
        toast("Machine paired", "The machine is available in the selector.", "ok");
      } catch (error) {
        toast("Machine paired, but the list could not refresh", error.message, "bad");
      }
    } catch (error) {
      if (status) status.textContent = error.message;
      toast("Could not pair machine", error.message, "bad");
    } finally {
      button.disabled = false;
      button.textContent = "Add machine";
    }
  }


  let tailnetBusy = "";
  let tailnetError = "";

  function tailnetServing(status) {
    return status.enabled === true && status.running === true && status.serve_configured === true
      && status.installed !== false && !status.error;
  }

  async function requestTailnetStatus(action = "refresh") {
    if (tailnetBusy) return renderTailnetStatus();
    const disabling = action === "disable";
    if (disabling && !confirm("Disable Direct on the serving hub? This removes its Tailscale Serve entry and may disconnect remote clients.")) return;
    tailnetBusy = action;
    tailnetError = "";
    renderTailnetStatus();
    try {
      const status = action === "refresh"
        ? await api("/api/v1/tailnet")
        : await api(`/api/v1/tailnet/${action}`, { method: "POST", body: "{}" });
      if (typeof status?.enabled !== "boolean") throw new Error(status?.error || "No Direct status returned.");
      state.tailnetStatus = status;
      if (action === "refresh") return;
      if (disabling && !status.enabled && !status.serve_configured && !status.error) {
        toast("Direct disabled", "The serving hub is no longer sharing this dashboard over Tailscale.", "ok");
      } else if (!disabling && tailnetServing(status)) {
        toast("Direct configured", "Serving this dashboard on your tailnet.", "ok");
      } else {
        tailnetError = status.error || (disabling ? "Could not confirm that Direct was disabled." : "Serve is not ready. Check setup and retry.");
        toast("Tailscale setup needs attention", tailnetError, "bad");
      }
    } catch (error) {
      if (action === "refresh") state.tailnetStatus = null;
      tailnetError = error.message;
      if (action !== "refresh") toast("Could not confirm Direct status", tailnetError, "bad");
    } finally {
      tailnetBusy = "";
      renderTailnetStatus();
    }
  }

  function renderTailnetStatus() {
    const status = state.tailnetStatus || {};
    const line = $("tailnetStatusLine");
    const hint = $("tailnetHint");
    const errorNode = $("tailnetError");
    const toggle = $("tailnetToggle");
    const repair = $("tailnetRepair");
    const admin = $("tailnetAdmin");
    const list = $("tailnetPeerList");
    if (!line) return;
    const known = typeof status.enabled === "boolean";
    const serving = tailnetServing(status);
    const missing = Boolean(status.enabled && status.installed === false);
    const needsHttps = status.running && status.https_enabled === false;
    hint.textContent = "";
    if (tailnetBusy) {
      line.textContent = { refresh: "Checking…", enable: "Configuring Direct…", disable: "Disabling Direct…" }[tailnetBusy];
    } else if (!known) {
      line.textContent = "Direct status unavailable";
      hint.textContent = "Refresh to check the hub again.";
    } else if (!status.enabled) {
      line.textContent = "Off";
    } else if (missing || !status.running) {
      line.textContent = missing ? "Tailscale not installed" : "Tailscale is not connected";
      hint.textContent = `${missing ? "Install Tailscale and sign in" : "Connect Tailscale"} on the serving hub, then retry setup.`;
    } else if (serving && !tailnetError) {
      line.textContent = "Serving this dashboard on your tailnet";
      hint.textContent = status.serve_url || status.dns_name || "";
    } else {
      line.textContent = status.serve_configured ? "Direct status needs attention" : "Enabled, but Serve is not configured";
      hint.textContent = needsHttps
        ? "Enable HTTPS certificates in Tailscale, then retry setup."
        : `Check Tailscale Serve on port ${status.serve_port || 9443}, then retry setup.`;
    }
    errorNode.textContent = tailnetError || status.error || "";
    errorNode.hidden = !errorNode.textContent || Boolean(tailnetBusy);
    $("tailnetRefresh").disabled = Boolean(tailnetBusy);
    toggle.disabled = Boolean(tailnetBusy) || !known;
    toggle.textContent = status.enabled ? "Disable Direct" : "Enable Direct";
    repair.hidden = !status.enabled || serving;
    repair.disabled = Boolean(tailnetBusy);
    admin.hidden = !status.enabled || !needsHttps || serving;
    if (!list) return;
    const peers = Array.isArray(status.peers) ? status.peers : [];
    if (!peers.length) {
      list.innerHTML = status.enabled && status.running
        ? `<p class="small muted" style="padding:8px 0">No other Tailscale devices are visible to this hub.</p>`
        : "";
      return;
    }
    list.innerHTML = peers.map((peer) =>
      `<article class="peer-card machine-row"><div class="peer-main"><b>${esc(peer.hostname || peer.dns_name || peer.node_id)}</b><small>${esc(peer.dns_name || peer.node_id)}</small></div><div class="machine-actions"><span class="chip ${peer.online ? "ok" : "bad"}">${peer.online ? "online" : "offline"}</span>${peer.fleet ? `<span class="chip ok">Orqella</span>` : ""}${peer.paired ? `<span class="chip ok">Manual route</span>` : ""}</div></article>`
    ).join("");
  }

  function openTailscaleAdmin() {
    window.open("https://login.tailscale.com/admin/dns", "orqella-tailscale-admin", "noopener,noreferrer");
  }


  async function machineAction(nodeId, button) {
    if (button.dataset.phase === "update") return updateMachine(nodeId, button);
    if (button.dataset.phase === "checking" || button.dataset.phase === "updating") return;
    return checkMachine(nodeId, button);
  }

  async function checkMachine(nodeId, button, { silent = false } = {}) {
    setMachineButton(button, "Checking…", { disabled: true, phase: "checking" });
    try {
      const data = await api(`/api/v1/update/check/${encodeURIComponent(nodeId)}`);
      const outcome = updateOutcome(data);
      if (outcome.action === "update") {
        setMachineButton(button, "Update", { ghost: false, phase: "update" });
        if (!silent) {
          toast("Update available", `${machineName(nodeId)} · ${outcome.source.latest ? `v${outcome.source.latest}` : "new release"}`, "ok");
        }
      } else if (outcome.action === "current") {
        resetMachineButton(button);
        if (!silent) toast("Up to date", machineName(nodeId), "ok");
      } else {
        resetMachineButton(button);
        if (!silent) {
          toast("Could not check for updates", `${machineName(nodeId)}: ${outcome.reason}`, "bad");
        }
      }
      return outcome;
    } catch (error) {
      resetMachineButton(button);
      if (!silent) toast("Could not check for updates", `${machineName(nodeId)}: ${error.message}`, "bad");
      return null;
    }
  }

  async function updateMachine(nodeId, button) {
    const name = machineName(nodeId);
    if (!window.confirm(`Update ${name}? It will download the latest GitHub release and restart Orqella.`)) return;
    setMachineButton(button, "Updating…", { disabled: true, phase: "updating" });
    try {
      const result = await api(`/api/v1/update/apply/${encodeURIComponent(nodeId)}`, {
        method: "POST",
        body: "{}",
      });
      if (result.action !== "accepted") {
        resetMachineButton(button);
        toast("Could not update", `${name}: ${result.reason || result.action || "not started"}`, "bad");
        return;
      }
      toast("Update started", name, "ok");
      if (nodeId === "local") pollLocalUpdate(button);
      else pollPeerUpdate(nodeId, button);
    } catch (error) {
      resetMachineButton(button);
      toast("Could not update", `${name}: ${error.message}`, "bad");
    }
  }

  async function pollLocalUpdate(button, deadline = Date.now() + 10 * 60 * 1000) {
    try {
      const status = await api("/api/v1/update/status");
      if (status.status === "succeeded") {
        toast("Update finished", "Reloading…", "ok");
        setTimeout(() => location.reload(), 1800);
        return;
      }
      if (status.status === "failed") {
        resetMachineButton(button);
        toast("Update failed", status.error || status.status || "failed", "bad");
        return;
      }
      if (Date.now() < deadline) {
        setTimeout(() => pollLocalUpdate(button, deadline), 2000);
        return;
      }
      resetMachineButton(button);
      toast("Update is taking longer than expected", "This machine", "bad");
    } catch {
      if (Date.now() < deadline) {
        setTimeout(() => pollLocalUpdate(button, deadline), 2500);
        return;
      }
      resetMachineButton(button);
      toast("Could not confirm the update", "This machine did not come back yet.", "bad");
    }
  }

  async function pollPeerUpdate(nodeId, button, deadline = Date.now() + 10 * 60 * 1000) {
    try {
      const statuses = await api("/api/v1/update/peer-status");
      const entry = Array.isArray(statuses)
        ? statuses.find((item) => item.id === nodeId)
        : null;
      const status = entry?.status || {};
      if (status.status === "succeeded") {
        toast("Update finished", machineName(nodeId), "ok");
        await checkMachine(nodeId, button, { silent: true });
        return;
      }
      if (status.status === "failed") {
        resetMachineButton(button);
        toast("Update failed", `${machineName(nodeId)}: ${status.error || "failed"}`, "bad");
        return;
      }
      if (Date.now() >= deadline) {
        resetMachineButton(button);
        toast("Update is taking longer than expected", machineName(nodeId), "bad");
        return;
      }
      setTimeout(
        () => pollPeerUpdate(nodeId, button, deadline),
        entry && entry.ok === false ? 5000 : 2500
      );
    } catch (error) {
      if (Date.now() >= deadline) {
        resetMachineButton(button);
        toast("Could not check update status", `${machineName(nodeId)}: ${error.message}`, "bad");
        return;
      }
      setTimeout(() => pollPeerUpdate(nodeId, button, deadline), 3000);
    }
  }

  function renderSettingsModule(id, root = $("settingsPanel")) {
    const panel = root;
    releaseSettingsFrames();
    const module = selectedModules().find((entry) => entry.id === id);
    if (!module) {
      state.settingsModule = null;
      state.settingsTab = "modules";
      return renderSettings();
    }
    const fields = module.config_schema?.fields || [];
    const isAgentHarness = module.id === AGENT_HARNESS_ID && (state.node || "local") === "local";
    const showGenericSettings = fields.length > 0 && !isAgentHarness;
    const showCustomSettings = module.has_settings;
    const dependencies = module.dependencies || [];
    const installedIds = new Set(selectedModules().map((entry) => entry.id));
    const dependencyChips = dependencies.map((dependency) => {
      const present = installedIds.has(dependency.id);
      const chip = present ? (dependency.optional ? "" : "ok") : (dependency.optional ? "warn" : "bad");
      const suffix = `${dependency.optional ? "optional" : "required"}${present ? "" : " · missing"}`;
      return `<span class="chip ${chip}" title="${esc(dependency.reason || "")}">${esc(dependency.id)} · ${suffix}</span>`;
    }).join("");
    const git = module.git || {};
    const sidecar = module.sidecar || {};
    const sidecarState = sidecar.state || "stopped";
    const sidecarChip = sidecarState === "running" ? "ok" : sidecarState === "failed" ? "bad" : "warn";
    const indexManaged = String(module.source || "").startsWith("index:");
    const gitLine = git.is_repo
      ? `${git.repository_name ? `<b>${esc(git.repository_name)}</b> · ` : "No remote · "}${esc(git.branch || "detached")} · <span class="mono">${esc(git.commit_short || "no commit")}</span>${git.dirty ? ` · <span class="chip warn">uncommitted</span>` : ""}${git.behind ? ` · ${git.behind} behind` : ""}${git.ahead ? ` · ${git.ahead} ahead` : ""}`
      : "Not a git repository";
    panel.innerHTML = `<div class="stack">
      <article class="card">
        <div class="row spread"><h2>${esc(module.name)}</h2><span class="chip ${module.enabled ? "ok" : "bad"}">${module.enabled ? "enabled" : "disabled"}</span></div>
        <div class="row wrap module-meta"><span class="chip">${esc(module.version)}</span><span class="chip">${esc(module.backend)}</span>${module.backend === "sidecar" && (module.backend_sandbox_effective ?? module.backend_sandbox) === false ? `<span class="chip bad">unsandboxed</span>` : ""}${module.has_page ? `<span class="chip">page</span>` : ""}${module.has_overview ? `<span class="chip">overview</span>` : ""}${module.node_scope ? `<span class="chip">${esc(module.node_scope)}</span>` : ""}</div>
        <div class="row wrap" style="margin-top:14px">
          ${module.permissions?.length ? `<button class="button ${module.pending_permissions?.length ? "" : "ghost"}" data-review="${esc(module.id)}">Review permissions</button>` : ""}
          ${module.has_page && module.enabled ? `<button class="button ghost" data-open="${esc(module.id)}" ${pageVisible(module) ? "" : "hidden"}>Open</button>` : ""}
          <button class="button ghost" data-build-edit>Edit with AI</button>
          <button class="button ghost" data-toggle="${esc(module.id)}" data-enabled="${module.enabled}">${module.enabled ? "Disable" : "Enable"}</button>
        </div>
        ${module.has_page ? `<label class="config-check" style="margin-top:12px"><input type="checkbox" data-page-toggle="${esc(module.id)}" ${pageVisible(module) ? "checked" : ""}><span><b>Show page tab</b> <small class="muted">This device only</small></span></label>` : ""}
        <div class="perm-list">${(module.permissions || []).map((permission) => `<span class="perm" title="${esc(permission === "agent" ? "Runs your configured coding agent with your user privileges" : permission === "backend" ? "Runs a sidecar process" : permission === "downloads" ? "Saves sidecar files to your device" : permission === "mcp" ? "Exposes this module's declared tools to Orqella MCP clients" : permission.startsWith("node.proxy.manage:") ? `Changes the upstream URL for the ${permission.slice("node.proxy.manage:".length)} app proxy` : permission.startsWith("node.proxy:") ? `Uses the ${permission.slice("node.proxy:".length)} app proxy` : "")}">${esc(permission)}</span>`).join("") || '<span class="small muted">No host permissions</span>'}</div>
        ${(module.permissions || []).includes("agent") ? `<p class="small bad" style="margin:8px 0 0">The agent permission can run your configured coding agent, which can execute commands and read files as you. Grant it only to code you trust.</p>` : ""}
        ${(module.permissions || []).includes("mcp") ? `<p class="small bad" style="margin:8px 0 0">The mcp permission exposes this module's declared tools to connected MCP clients. Read the tool descriptions before granting it; mutating tools are only available in the dev profile.</p>` : ""}
        ${(module.mcp?.tools || []).length ? `<div class="stack-sm small" style="margin-top:10px"><b>Agent tools</b><div class="stack-sm">${(module.mcp.tools || []).map((tool) => `<div class="row wrap"><span class="perm mono">module.${esc(module.id)}.${esc(tool.name)}</span><span>${esc(tool.description)}</span><span class="chip ${tool.mutating ? "warn" : "ok"}">${tool.mutating ? "mutating" : "read-only"}</span></div>`).join("")}</div></div>` : ""}
        ${dependencies.length ? `<div class="stack-sm small" style="margin-top:10px"><b>Dependencies</b><div class="row wrap">${dependencyChips}</div></div>` : ""}
      </article>
      ${showGenericSettings ? `<article class="card flat"><h2>Settings</h2><form class="form-grid config-form" data-config-form="${esc(module.id)}" style="margin-top:12px">${fields.map((field) => fieldControl(module, field)).join("")}<div class="row wrap"><button class="button" type="submit">Save</button><button class="button ghost" type="button" data-reset-config="${esc(module.id)}">Reset</button><span class="small muted" role="status" data-config-status="${esc(module.id)}"></span></div></form></article>` : ""}
      ${showCustomSettings ? `<article class="card flat settings-ui-card"><iframe class="settings-frame" data-settings-frame="${esc(module.id)}" title="${esc(module.name)} settings" allow="clipboard-write; fullscreen" allowfullscreen sandbox="allow-scripts allow-forms allow-popups"></iframe></article>` : ""}
      <article class="card flat">
        <div class="row spread"><h2>Module repository</h2><span class="small muted">Git</span></div>
        <p class="small muted" style="margin:8px 0 10px">${gitLine}</p>
        <p class="small muted" style="margin:0 0 10px">Source <span class="mono">${esc(module.source || "unknown")}</span></p>
        ${indexManaged ? '<button class="button ghost small-button" data-open-index type="button" style="margin-bottom:10px">View in module index</button>' : ""}
        <div class="row wrap"><button class="button ghost small-button" data-git-update="${esc(module.id)}" ${git.is_repo && String(module.source || "").startsWith("git:") ? "" : "disabled"}>Update from git (developer)</button><button class="button ghost small-button" data-git-checkpoint="${esc(module.id)}">Checkpoint</button></div>
      </article>
      ${module.backend === "sidecar" ? `<article class="card flat">
        <div class="row spread"><h2>Sidecar</h2><span class="chip ${sidecarChip}">${esc(sidecarState)}</span></div>
        <p class="small muted" style="margin:8px 0 0">${sidecar.attempts ? `${sidecar.attempts} failed attempt${sidecar.attempts === 1 ? "" : "s"}${sidecar.next_retry_in_secs ? ` · retry in ${sidecar.next_retry_in_secs}s` : ""}` : "Process is managed by the daemon supervisor."}</p>
        ${sidecar.last_error ? `<p class="small bad" style="margin:8px 0 0">${esc(sidecar.last_error)}</p>` : ""}
        <p class="small muted" style="margin:8px 0 0">Command <span class="mono">${esc((module.backend_command || []).join(" ") || "none")}</span> · ${module.backend_network ? "network opt-in requested" : "network policy pending"}${(module.backend_sandbox_effective ?? module.backend_sandbox) === false ? " · unsandboxed" : " · sandboxed"}</p>
        ${(module.backend_read_paths || []).length ? `<p class="small muted" style="margin:8px 0 0">Host read access: ${module.backend_read_paths.map((path) => `<span class="mono">${esc(path)}</span>`).join(", ")}</p>` : ""}
        <div class="row wrap" style="margin-top:12px"><button class="button ghost small-button" data-sidecar-restart="${esc(module.id)}" ${module.enabled ? "" : "disabled"}>Restart sidecar</button><button class="button ghost small-button" data-sidecar-log="${esc(module.id)}">Show log</button></div>
        <pre class="build-log" data-sidecar-log-panel="${esc(module.id)}" hidden style="margin-top:10px"></pre>
      </article>` : ""}
      <article class="card flat">
        <div class="row wrap spread"><h2>Export or uninstall</h2><span class="small muted">${esc(module.name)} · ${esc(machineName(state.node))}</span></div>
        <p class="small muted" style="margin:8px 0 12px">Export saves code only. For a <a href="https://orqella.io/docs/#/guides/maintenance" target="_blank" rel="noopener noreferrer">full backup</a>, run <code>orqella backup create</code> on ${esc(machineName(state.node))}.</p>
        <div class="row wrap"><a class="button ghost" href="${esc(adminModuleApi(module.id, "/export"))}">Export code</a><button class="button danger" data-remove="${esc(module.id)}">Uninstall and keep data</button></div>
      </article>
    </div>`;
    mountSettingsFrames(panel);
    panel.querySelector("[data-open-index]")?.addEventListener("click", () => openModuleIndex(module.id));
    panel.querySelectorAll("[data-open]").forEach((button) => button.onclick = () => selectModule(button.dataset.open));
    panel.querySelectorAll("[data-page-toggle]").forEach((input) => input.onchange = () => {
      setPageVisible(moduleKey(module), input.checked);
      const open = panel.querySelector("[data-open]");
      if (open) open.hidden = !input.checked;
      renderNav();
    });
    panel.querySelector("[data-build-edit]").onclick = () => window.OrqellaBuild.edit(module.id);
    panel.querySelectorAll("[data-review]").forEach((button) => button.onclick = () => openPermissions(button.dataset.review, state.node));
    panel.querySelectorAll("[data-toggle]").forEach((button) => button.onclick = () => toggleModule(button.dataset.toggle, button.dataset.enabled !== "true"));
    panel.querySelectorAll("[data-remove]").forEach((button) => button.onclick = async () => {
      const node = state.node;
      if (!confirm(`Uninstall ${module.name} (${module.id}) from ${machineName(node)}?\nThe installed code, settings and permissions will be removed. Runtime data and host storage will be kept separately in History & recovery. Reinstalling does not restore them. Export saves code only.`)) return;
      try {
        await lifecycle(node, { action: "remove", id: module.id });
        fleet.invalidate();
        if (state.node !== node) return;
        state.settingsTab = "modules";
        state.settingsModule = null;
        await refresh();
        toast("Uninstalled · data kept", `${module.name} · ${machineName(node)}`, "ok");
      } catch (error) { toast("Could not remove module", error.message, "bad"); }
    });
    panel.querySelectorAll("[data-git-update]").forEach((button) => button.onclick = async () => {
      button.disabled = true;
      const node = state.node;
      try {
        const result = await reviewChange(node, { action: "update", id: button.dataset.gitUpdate });
        if (!result) return;
        fleet.invalidate();
        await refresh();
        toast(result.sidecar_error ? "Installed · needs attention" : "Module updated", result.sidecar_error || button.dataset.gitUpdate, result.sidecar_error ? "bad" : "ok");
      } catch (error) {
        toast("Could not update module", error.message, "bad");
      } finally { button.disabled = false; }
    });
    panel.querySelectorAll("[data-git-checkpoint]").forEach((button) => button.onclick = async () => {
      const message = prompt("Checkpoint message", `Checkpoint ${module.name}`);
      if (message === null) return;
      try {
        await api(adminModuleApi(button.dataset.gitCheckpoint, "/checkpoint"), { method: "POST", body: JSON.stringify({ message }) });
        await refresh();
        toast("Module checkpointed", module.name, "ok");
      } catch (error) { toast("Could not checkpoint module", error.message, "bad"); }
    });
    panel.querySelectorAll("[data-sidecar-restart]").forEach((button) => button.onclick = async () => {
      button.disabled = true;
      try {
        await api(adminModuleApi(button.dataset.sidecarRestart, "/sidecar/restart"), { method: "POST", body: "{}" });
        await refresh();
        toast("Sidecar restarted", module.name, "ok");
      } catch (error) {
        await refresh();
        toast("Could not restart sidecar", error.message, "bad");
      }
    });
    panel.querySelectorAll("[data-sidecar-log]").forEach((button) => button.onclick = async () => {
      const log = panel.querySelector(`[data-sidecar-log-panel="${CSS.escape(button.dataset.sidecarLog)}"]`);
      if (!log) return;
      if (!log.hidden) {
        log.hidden = true;
        button.textContent = "Show log";
        return;
      }
      button.disabled = true;
      try {
        const data = await api(adminModuleApi(button.dataset.sidecarLog, "/log"));
        log.textContent = data.text || "No sidecar log yet.";
        log.hidden = false;
        button.textContent = "Hide log";
        log.scrollTop = log.scrollHeight;
      } catch (error) {
        toast("Could not read sidecar log", error.message, "bad");
      } finally { button.disabled = false; }
    });
    bindModuleConfigForm(module, panel);
  }

  function bindModuleConfigForm(module, root, node = state.node || "local") {
    const form = root.querySelector(`[data-config-form="${CSS.escape(module.id)}"]`);
    if (!form) return;
    const configPath = `/api/v1/nodes/${encodeURIComponent(node)}/modules/${encodeURIComponent(module.id)}/config`;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const values = {};
      form.querySelectorAll("[data-config-field]").forEach((input) => {
        const key = input.dataset.configField;
        if (input.dataset.configType === "boolean") values[key] = input.checked;
        else if (input.dataset.configType === "number") values[key] = Number(input.value);
        else values[key] = input.value;
      });
      const status = form.querySelector("[data-config-status]");
      if (status) status.textContent = "saving…";
      try {
        const response = await api(configPath, { method: "POST", body: JSON.stringify({ values }) });
        const updated = response.module;
        if (node !== "local" && node !== state.node) return;
        const modules = node === "local" ? state.localModules : state.modules;
        const index = modules.findIndex((entry) => entry.id === module.id);
        if (index >= 0 && updated) modules[index] = { ...modules[index], ...updated };
        if (state.node === node && state.module === module.id) sendContext();
        if (state.node === node && ((state.settingsTab === "modules" && state.settingsModule === module.id)
          || (state.settingsTab === AGENTS_TAB && module.id === AGENT_HARNESS_ID))) {
          sendSettingsContext(module.id);
        }
        if (status) status.textContent = "saved";
        toast("Settings saved", module.name, "ok");
      } catch (error) {
        if (status) status.textContent = "";
        toast("Could not save settings", error.message, "bad");
      }
    };
    const reset = root.querySelector(`[data-reset-config="${CSS.escape(module.id)}"]`);
    if (reset) reset.onclick = () => {
      for (const field of module.config_schema.fields) {
        const input = form.querySelector(`[data-config-field="${CSS.escape(field.key)}"]`);
        if (!input) continue;
        if (input.dataset.configType === "boolean") input.checked = !!field.default;
        else input.value = field.default ?? "";
      }
    };
  }

  function fieldControl(module, field) {
    const value = module.config?.[field.key] ?? field.default;
    const help = field.help ? `<small class="config-help">${esc(field.help)}</small>` : "";
    if (field.type === "boolean") {
      return `<label class="config-check"><input type="checkbox" data-config-field="${esc(field.key)}" data-config-type="boolean" ${value ? "checked" : ""}><span><b>${esc(field.label)}</b>${help}</span></label>`;
    }
    if (field.type === "select") {
      return `<label class="config-field"><span class="form-label">${esc(field.label)}</span><select class="field" data-config-field="${esc(field.key)}" data-config-type="select">${(field.options || []).map((option) => `<option value="${esc(option.value)}" ${String(value) === String(option.value) ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select>${help}</label>`;
    }
    const type = field.type === "number" ? "number" : "text";
    const min = field.min != null ? ` min="${field.min}"` : "";
    const max = field.max != null ? ` max="${field.max}"` : "";
    const step = field.step != null ? ` step="${field.step}"` : "";
    return `<label class="config-field"><span class="form-label">${esc(field.label)}</span><input class="field" type="${type}" data-config-field="${esc(field.key)}" data-config-type="${type}" value="${esc(value)}"${min}${max}${step}>${help}</label>`;
  }

  function buildApi(node, suffix = "") {
    return `/api/v1/nodes/${encodeURIComponent(node || state.node)}/build${suffix}`;
  }

  global.OrqellaSettings = {
    openModuleIndex,
    saveBuildAgent,
    installOpenCode,
    tailnetAccessHint,
    tailnetServing,
    unmount,
    install,
    renderSettings,
    renderSettingsModules,
    renderSettingsDashboards,
    renderSettingsGeneral,
    renderSettingsModule,
    fieldControl,
    buildApi,
  };
})(typeof window !== "undefined" ? window : globalThis);
