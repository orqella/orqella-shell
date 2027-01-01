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
  let syncDashboard;
  let otherDrafts;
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
  let nativeDisconnect;
  let nativeKeepScreenOn;
  let nativeBackgroundKeepAlive;
  let moduleKey;
  let pageVisible;
  let openPermissions;
  let openCard;
  let dashboardVersion, focusAvailable;
  let moduleFrameSrc;
  let moduleFrameSandbox;
  let moduleUsable;
  let sameModuleDocument;
  let themeAgentJob = null;
  let themeAgentTimer = null;
  let themeBusy = false;
  let moduleIndexData = null;
  let moduleIndexNode = null;
  let indexLoad = 0;
  let appSearchQuery = "";
  const indexChoices = new Map();
  const dashboardSyncBusy = new Set();
  const dashboardRetries = new Map();
  const lifecyclePath = node => `/api/v1/nodes/${encodeURIComponent(node)}/modules/lifecycle`;
  async function management(node, selection) {
    const { moduleAdmin } = await import("./admin.js");
    const hub = global.OrqellaApi;
    if (!selection) return moduleAdmin(hub, node);
    // Bind both halves of the Kit's single-use review to the same catalog.
    // Never consult the live picker after a preview has been requested.
    return moduleAdmin({
      target: hub.target,
      request(path, options) {
        if (path !== lifecyclePath(node) || options?.body?.index_id !== selection.id) {
          throw new Error("Unexpected module index request.");
        }
        const body = { ...options.body, index_source: selection.source, index_digest: selection.digest };
        return hub.request(path, { ...options, body });
      },
    }, node);
  }

  function selectedModules() {
    const modules = state.node === "local" ? state.localModules : state.modules;
    return Array.isArray(modules) ? modules : [];
  }

  const changeLabels = {
    install: "Install", update: "Update", switch_source: "Switch source",
    customized: "Customized — compare", unavailable: "Unavailable", installed: "Installed",
  };

  // Only describe known official releases. Third-party catalogs supply
  // their own descriptions, even when they reuse a first-party ID.
  const firstTasks = new Map([
    ["system", "Page + card · See CPU and memory. Metrics access also reads processes, disks and network statistics. No helper needed for these readings."],
    ["files", "Page + card · Browse and preview files. The helper runs on the selected computer. Its OS access can extend beyond the read-only interface."],
    ["feed", "Page + card · Add a feed URL. The helper fetches sources. AI and MCP are optional."],
    ["terminal", "Page · Start a shell as your OS user. Sessions stay open when you leave and end when Orqella restarts."],
    ["agent-harness", "Page + card · Choose an installed coding agent and working folder. The agent can change files and send data to its provider."],
    ["home-assistant", "Page · Open an existing Home Assistant server. Check the proxy and sign in. Voice setup is optional."],
    ["comfyui", "Page + card · Requires a running ComfyUI server reachable from this computer. Phones may use CueForge."],
    ["voice-assistant", "Card · Test the microphone and transcription before adding a command. No routes are configured initially."],
    ["workspace-picker", "Card · Requires a supported desktop session. Switching changes the visible workspace on this computer."],
    ["vm-lab", "Page · Check QEMU, memory, disk space and guest images before creating a VM."],
  ]);

  function settingChanges(changes) {
    return [["removed", "Settings removed"], ["reset", "Reset to defaults"], ["restored", "Restored from rollback point"]]
      .filter(([key]) => Array.isArray(changes?.[key]) && changes[key].length)
      .map(([key, label]) => `${label}: ${changes[key].join(", ")}`);
  }

  async function previewChange(node, request, bulk = false) {
    const review = await (await management(node, request.selection)).preview(request);
    if (bulk && !review.bulkEligible) return null;
    const { plan, approval } = review;
    const selected = request.selection;
    if (selected) {
      const label = selected.source === "official" ? `index:${selected.id}` : `index:${selected.id}@${selected.source}`;
      if (plan.source !== label || plan.digest !== selected.digest || plan.version !== request.index_version) {
        throw new Error("The source or release changed. Refresh the index.");
      }
    }
    const lines = [
      `${request.action === "restore" ? "Restore code" : changeLabels[plan.action]} · ${plan.id} on ${machineName(node)} (${node})`,
      plan.signer_changed && `Git signer changed from ${plan.previous_signer || "unknown"} to ${plan.git_signer || "unknown"}.\nAll grants reset. Runtime data and storage stay. New code can read existing settings immediately.`,
      approval === "unsigned" && "Unsigned code. Approve only this release if you trust its source.",
      plan.publisher?.signed && (approval ? "Verified signature from an unfamiliar publisher. Approval covers this release only." : "Verified signature from a trusted publisher."),
      plan.publisher?.signed && `Key: ${plan.publisher.public_key}\n${plan.publisher.fingerprint}`,
      plan.previous_source && `From ${plan.previous_source} · v${plan.previous_version}`,
      `To ${plan.source} · v${plan.version}\nSHA-256: ${plan.digest}`,
      plan.git_revision && `Commit: ${plan.git_revision}`,
      plan.customized && "Your customized code will be replaced.",
      plan.changed_files?.length && `File changes (+ added, − removed, ~ changed):\n${plan.changed_files.join("\n")}`,
      plan.source_changed && "Current data will be kept separately. Settings reset and permissions require review.",
      ...settingChanges(plan.config_changes),
      `Permissions added: ${plan.added_permissions.join(", ") || "none"} · removed: ${plan.removed_permissions.join(", ") || "none"}`,
      plan.pending_permissions.length && `Review after install: ${plan.pending_permissions.join(", ")}`,
      plan.rollback && `Code rollback point: v${plan.previous_version} · ${plan.rollback.slice(0, 12)}. Data migrations are not undone.`,
    ];
    return {
      text: lines.filter(Boolean).join("\n"),
      plan, approval,
      apply: () => review.apply({ approveOnce: approval }),
    };
  }

  async function confirmCatalogChange(node, item, change) {
    const { plan, approval } = change;
    const official = item.official && plan.source === `index:${plan.id}`;
    const now = plan.added_permissions.filter(p => !plan.pending_permissions.includes(p));
    const warnings = [
      plan.customized && "Replaces customized code.",
      plan.source_changed && `Source changes from ${plan.previous_source} to ${plan.source}. Current data stays separate. Settings reset and permissions require review.`,
      plan.signer_changed && "Publisher changed. Grants reset. New code may read existing settings.",
      approval === "unsigned" && "Unsigned code. Approve only if you trust this source.",
      approval && approval !== "unsigned" && "Unfamiliar publisher. Approval covers this release only.",
      ...settingChanges(plan.config_changes),
    ].filter(Boolean);
    const dialog = document.createElement("dialog");
    dialog.className = "modal-box change-review";
    dialog.setAttribute("aria-labelledby", "changeTitle");
    const action = plan.action === "install" ? "Install" : plan.action === "update" ? "Update" : "Replace";
    const source = plan.source.startsWith(`index:${plan.id}@machine:`) ? plan.source.split("@machine:")[1].split("#")[0] : "";
    dialog.innerHTML = `<h2 id="changeTitle">${esc(item.name)} on ${esc(machineName(node))} (${esc(node)})</h2>
      <p>${esc(official && firstTasks.get(plan.id) || item.description || plan.id)}</p>
      <p>${source ? `From ${esc(source)} → Install on ${esc(machineName(node))} · ` : ""}${esc(item.publisher?.name || "Publisher unknown")} · ${esc(plan.id)} v${esc(plan.version)}</p>
      ${source ? `<p>Installed code includes uncommitted edits even if the version is unchanged. Data, settings and grants stay behind. Check the revision and files below.</p>` : ""}
      ${warnings.map(text => `<p class="bad">${esc(text)}</p>`).join("")}
      <p>New access on install: ${esc(now.join(", ") || "none")}. ${plan.pending_permissions.length ? `Off until approved: ${esc(plan.pending_permissions.join(", "))}.` : ""}</p>
      <details><summary>Source, signature and file changes</summary>
        ${source ? `<p>Revision: ${esc(plan.digest)}</p><p>Excludes root data, Git history, caches, runtime directories and sidecar logs. Check for secrets in all remaining files.</p>
          <pre>${esc(Array.isArray(plan.shared_files) ? plan.shared_files.map(file => JSON.stringify(file)).join("\n") : "File list unavailable. On the source run orqella module export " + plan.id + " --preview with an updated CLI.")}</pre>` : ""}
        <p>${esc(plan.publisher?.signed ? "Publisher signature verified." : approval === "unsigned" ? "Unsigned." : "This plan does not report a publisher signature.")}</p>
        <pre>${esc(change.text)}</pre></details>
      <form method="dialog" class="row wrap"><button class="button ghost" value="cancel" autofocus>Cancel</button>
        <button class="button" value="apply">${action} ${esc(item.name)}</button></form>`;
    document.body.append(dialog);
    await new Promise(resolve => { dialog.onclose = resolve; dialog.showModal(); });
    dialog.remove();
    return dialog.returnValue === "apply";
  }

  async function reviewChange(node, request) {
    const change = await previewChange(node, request);
    const current = () => state.node === node && (!request.catalog || (state.view === "catalog" &&
      request.catalog === moduleIndexData && window.__orqellaSessionReady));
    if (!change || !current()) return null;
    const item = request.catalog?.modules.find(m => m.id === change.plan.id);
    if (item) {
      if (item.official && change.plan.source !== `index:${item.id}`) throw new Error("Catalog source changed. Refresh before installing.");
      if (!await confirmCatalogChange(node, item, change) || !current()) return null;
    } else if (!window.confirm(`${change.text}\n\nApply this change?`)) return null;
    return change.apply();
  }

  async function loadRecovery(node, panel) {
    panel.textContent = "Reading history…";
    try {
      const admin = await management(node);
      const history = await admin.history();
      if (!panel.isConnected || state.node !== node) return;
      panel.replaceChildren();
      for (const [records, isCode] of [[history.code, true], [history.retained, false]]) {
        const section = document.createElement("section");
        section.className = "stack-sm";
        section.innerHTML = `<h3>${isCode ? "Previous code" : "Retained data"}</h3>${records.length ? "" : '<p class="small muted">No saved copies.</p>'}`;
        panel.append(section);
        for (const record of records) {
          const { id, snapshot, source, version, at } = record;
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
                return admin.restoreData(record, target);
              });
            } else {
              row.insertAdjacentHTML("beforeend", '<span class="muted">Install or restore the code first.</span>');
            }
            action("Delete data", () => {
              if (!window.confirm(`Permanently delete the saved runtime and host storage for ${id} from ${source} on ${machineName(node)}?\nSaved ${at}. This cannot be undone.`)) return null;
              return admin.deleteData(record);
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
      saveViewState, renderDashboard, saveSharedDashboards, saveDashboardLayout, syncDashboard, otherDrafts,
      savePageOrder, dashboardIdFromView, selectDashboard,
      selectView, setPageVisible, dashboardPageKey, newDashboardId,
      defaultDashboardLayout, sendContext, sendSettingsContext, sendThemeContext,
      toggleModule,
      nativeDisconnect, nativeKeepScreenOn, nativeBackgroundKeepAlive,
      moduleKey, pageVisible, openPermissions, openCard, dashboardVersion, focusAvailable,
      moduleFrameSrc, moduleFrameSandbox, moduleUsable, sameModuleDocument,
    } = ctx);
    fleet = global.OrqellaFleet({ state, $, esc, api, toast, refresh, previewChange, machineName, checkedAge, FLEET_TAB });
    window.addEventListener("beforeunload", event => {
      if (!hasDrafts() && !state.settingsFrames.size) return;
      event.preventDefault();
      event.returnValue = true;
    });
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

  // Agents offers a shortcut to the same settings surface as Modules.
  const AGENT_HARNESS_ID = "agent-harness";
  const AGENTS_TAB = "agents";
  const FLEET_TAB = "fleet";

  function agentHarnessModule() {
    return state.localModules.find((module) => module.id === AGENT_HARNESS_ID) || null;
  }

  function migrateV1SettingsTab() {
    const settingsTabs = new Set(["index", "general", "appearance", "computers", "access", "updates", "backups", "interfaces", "advanced", "about", "agents", "dashboards", "modules", FLEET_TAB]);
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

  function resetCatalogState() {
    moduleIndexData = null;
    moduleIndexNode = null;
    indexLoad++;
    indexChoices.clear();
  }

  function endSession() {
    appSearchQuery = "";
    resetCatalogState();
    releaseSettingsFrames();
    $("settingsView").replaceChildren();
    $("catalogView")?.replaceChildren();
  }

  function hasDrafts() {
    const roots = [$("settingsView"), $("catalogView")].filter(Boolean);
    if (roots.some(root => [...root.querySelectorAll("[data-config-form], #buildSettings")].some(form => form.settingsDirty?.()))) return true;
    if (roots.some(root => [...root.querySelectorAll("[data-dashboard-name]")].some(input => input.value !== input.defaultValue))) return true;
    if (roots.some(root => root.querySelector('[data-dashboard-icon=""]')?.dataset.pattern)) return true;
    if (["themePrompt", "newDashboardName", "pairTargetUrl", "pairCodeInput", "moduleSearch",
      "installPath", "installBranch", "indexAddress", "moduleZip"].some(id => !!$(id)?.value)) return true;
    return Boolean($("indexPicker")?.value);
  }

  function confirmTargetChange(node) {
    if (node === state.node || (!hasDrafts() && !state.settingsFrames.size)) return true;
    return confirm(`Switch to ${machineName(node)}? Settings drafts and Browse apps drafts on ${machineName(state.node)} will be discarded and app settings documents will close.`);
  }

  function machineIdentity(nodeId = state.node) {
    if (nodeId === "local") return state.info?.config?.machine_id;
    const target = state.nodes.find(node => node.id === nodeId);
    return target?.machine_id || target?.id;
  }

  function reconcileOwner() {
    const root = $("settingsView");
    const owner = root.firstElementChild?.dataset;
    const machine = machineIdentity();
    const settingsStale = owner && (owner.settingsNode !== state.node ||
      owner.settingsHub !== state.info?.config?.machine_id ||
      owner.settingsMachine !== (machine || ""));
    const catalog = $("catalogView")?.firstElementChild;
    const catalogOwner = catalog?.dataset;
    const catalogStale = catalogOwner && Object.hasOwn(catalogOwner, "catalogNode") &&
      (catalogOwner.catalogNode !== state.node ||
        catalogOwner.catalogHub !== state.info?.config?.machine_id ||
        catalogOwner.catalogMachine !== (machine || ""));
    const purged = Boolean(settingsStale || catalogStale);
    if (purged) endSession();
    if (root.hidden) global.OrqellaFrames.updateSettingsVisibility();
    return purged;
  }

  function accessSummary(module) {
    const grants = module.granted_permissions || [];
    const messages = [];
    if (module.id === "system" && module.source === "index:system" && module.enabled) {
      messages.push(grants.includes("node.metrics")
        ? "CPU and memory are enabled. Extra access is optional for these readings."
        : "Turn on metrics access to see CPU and memory.");
    }
    if (module.backend === "sidecar") {
      const access = grants.includes("backend");
      const policy = module.backend_sandbox_effective === true ? "filesystem sandbox enabled"
        : module.backend_sandbox_effective === false ? "unsandboxed as your OS user" : "sandbox status unknown";
      messages.push(`Background program: ${module.backend_supported === false ? "unsupported here"
        : access ? `allowed · ${module.sidecar?.state || "status unknown"}` : "access off"} (${policy}).`);
    }
    if (grants.length) messages.push(`Granted: ${grants.join(", ")}.`);
    if (module.pending_permissions?.length) messages.push("Other features may need access. Leave anything you don’t need off.");
    return messages.join(" ");
  }

  function refreshAccess(module) {
    if (state?.view !== "settings") return;
    const panel = document.querySelector(`[data-app-settings="${CSS.escape(module.id)}"]`);
    if (!panel || panel.dataset.stale === "true") return;
    const summary = panel.querySelector("[data-access-summary]");
    if (summary) summary.textContent = accessSummary(module);
    const restart = panel.querySelector("[data-sidecar-restart]");
    if (restart) {
      restart.disabled = module.backend_supported === false || !module.granted_permissions.includes("backend");
      const status = panel.querySelector("[data-sidecar-state]");
      const value = module.backend_supported === false ? "unsupported" : module.sidecar?.state || "stopped";
      status.textContent = value;
      status.className = `chip ${value === "running" ? "ok" : value === "failed" ? "bad" : "warn"}`;
    }
  }

  function renderSettings() {
    const root = $("settingsView");
    migrateV1SettingsTab();
    // The owning root remains stationary through control-center navigation.
    // Refresh only the active page; target changes get a new owning root.
    if (root.firstElementChild?.dataset.settingsNode === state.node && $("settingsPanel")) {
      showSettingsTab(state.settingsTab);
      return;
    }
    releaseSettingsFrames();
    const tabs = [
      { id: "general", label: "General", group: "experience", keywords: "mobile screen sleep background connection disconnect" },
      { id: "appearance", label: "Appearance", group: "experience", keywords: "theme colors preview light dark" },
      { id: "modules", label: "Apps", group: "workspace", keywords: "permissions settings enable sidecar logs uninstall restore data", aliases: "modules" },
      { id: "dashboards", label: "Boards", group: "workspace", keywords: "dashboard cards layouts copy rename sync icon", aliases: "dashboards" },
      { id: "agents", label: "Agents", group: "workspace", keywords: "build default command conversation workspace" },
      { id: "computers", label: "Computers", group: "system", keywords: "machines pairing paired devices update" },
      { id: "access", label: "Access & devices", group: "system", keywords: "direct tailscale network remote serve remembered approvals revoke" },
      { id: "updates", label: "Updates", group: "system", keywords: "components component applications apps interface interfaces shell fleet software versions machines computers restart", aliases: "fleet interface updates" },
      { id: "backups", label: "Backups", group: "system", keywords: "archive recovery restore" },
      { id: "advanced", label: "Advanced", group: "system", keywords: "activity event history audit logging interface recovery" },
      { id: "about", label: "About Orqella", group: "footer", keywords: "version running diagnostics mcp origin build", aliases: "daemon" },
    ];
    const groups = [
      { key: "experience", label: "Your experience" },
      { key: "workspace", label: "Workspace" },
      { key: "system", label: "System" },
    ];
    const tabButton = tab => `<button type="button" class="settings-tab" data-settings-tab="${esc(tab.id)}">${esc(tab.label)}</button>`;
    root.innerHTML = `<div class="settings-layout" data-settings-node="${esc(state.node)}"><nav class="settings-tabs" aria-label="Settings sections"><h2>Settings</h2>
      <input class="field" id="settingsSearch" type="search" aria-label="Find a setting" placeholder="Find a setting" autocomplete="off">
      <p id="settingsSearchStatus" class="small muted" role="status" hidden></p>
      <div class="settings-nav-groups">${groups.map((group) => `<div class="settings-nav-group" data-settings-group="${group.key}">
        <p class="settings-nav-label" id="settingsGroup-${group.key}">${esc(group.label)}</p>
        <div class="settings-nav-items" role="group" aria-labelledby="settingsGroup-${group.key}">${tabs.filter(tab => tab.group === group.key).map(tabButton).join("")}</div>
      </div>`).join("")}</div>
      <div class="settings-nav-footer" data-settings-group="footer">${tabs.filter(tab => tab.group === "footer").map(tabButton).join("")}</div></nav><div class="settings-content">
      <button class="button ghost settings-back" id="settingsBack" type="button">← Settings</button>
      <div class="small muted settings-scope">${hubScope()} · Selected computer: ${esc(machineName(state.node))}</div><div id="settingsPages"></div></div></div>`;
    root.firstElementChild.dataset.settingsHub = state.info.config.machine_id;
    root.firstElementChild.dataset.settingsMachine = machineIdentity() || "";
    $("settingsBack").onclick = () => {
      showSettingsTab(state.settingsTab === "interfaces" || state.settingsTab === FLEET_TAB ? "updates" : "index");
      focusPage();
    };
    root.querySelectorAll("[data-settings-tab]").forEach((button) => button.onclick = () => {
      showSettingsTab(button.dataset.settingsTab);
      focusPage();
    });
    const search = $("settingsSearch");
    search.oninput = () => {
      const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      let count = 0;
      for (const button of root.querySelectorAll("[data-settings-tab]")) {
        const tab = tabs.find(tab => tab.id === button.dataset.settingsTab);
        const terms = `${tab.label} ${tab.keywords} ${tab.aliases || ""}`.toLowerCase();
        button.hidden = !words.every(word => terms.includes(word));
        if (!button.hidden) count++;
      }
      for (const group of root.querySelectorAll("[data-settings-group]")) {
        group.hidden = ![...group.querySelectorAll("[data-settings-tab]")].some(button => !button.hidden);
      }
      const status = $("settingsSearchStatus");
      status.hidden = !words.length;
      status.textContent = count ? `${count} matching page${count === 1 ? "" : "s"}` : "No matching settings";
    };
    search.onkeydown = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        search.value = "";
        search.oninput();
      } else if (event.key === "Enter") {
        const results = root.querySelectorAll("[data-settings-tab]:not([hidden])");
        if (results.length === 1) {
          event.preventDefault();
          results[0].click();
        }
      }
    };
    showSettingsTab(state.settingsTab);
  }

  const tasks = new Map([
    ["apps", "modules"], ["boards", "dashboards"], ["agents", "agents"],
    ["access", "access"], ["updates", "updates"], ["recovery", "backups"],
    ["appearance", "appearance"], ["interface", "interfaces"], ["running", "about"],
    ["activity", "advanced"],
  ]);

  function pageForTask(task) {
    return tasks.get(task) || task;
  }

  function openTask(task) {
    if (task === "catalog") return openModuleIndex();
    showSettingsTab(pageForTask(task));
    focusPage(task);
  }

  function focusPage(task) {
    if (state.settingsTab === "index") {
      $("settingsSearch")?.focus({ preventScroll: true });
      return;
    }
    const heading = (task === "activity" ? $("changeHistory") : $("settingsPanel"))?.querySelector("h2");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  function showSettingsTab(tab) {
    global.OrqellaRemembered?.abortReads?.("navigation");
    global.dispatchEvent(new Event("orqella:navigation"));
    state.settingsTab = tab;
    migrateV1SettingsTab();
    tab = state.settingsTab;
    $("settingsView").firstElementChild.dataset.settingsIndex = String(tab === "index");
    const navTab = tab === "interfaces" || tab === FLEET_TAB ? "updates" : tab;
    $("settingsView").querySelectorAll("[data-settings-tab]").forEach((button) => {
      const active = button.dataset.settingsTab === navTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-current", active ? "page" : "false");
    });
    // Page mounts stay in place: moving an iframe between DOM parents would
    // destroy its document. Only the current mount has the legacy panel ID.
    const retained = { general: "generalPanel", appearance: "appearancePanel", about: "aboutPanel", advanced: "advancedPanel",
      computers: "computersPanel", access: "accessPanel", backups: "backupsPanel", updates: "updatesLandingPanel",
      interfaces: "updatesPanel", agents: "agentsPanel", dashboards: "boardsPanel", modules: "appsPanel" };
    const pages = $("settingsPages");
    const hadPanel = Boolean([...pages.children].find(content => content.dataset.settingsPage === tab));
    for (const content of pages.children) {
      content.removeAttribute("id");
      content.hidden = content.dataset.settingsPage !== tab;
      if (content.hidden && !retained[content.dataset.settingsPage]) content.remove();
    }
    let panel = [...pages.children].find(content => content.dataset.settingsPage === tab);
    if (!panel) {
      panel = document.createElement("section");
      panel.dataset.settingsPage = tab;
      pages.append(panel);
    }
    panel.id = "settingsPanel";
    panel.hidden = false;
    const general = $("generalPanel");
    if (tab === "index") {
      panel.innerHTML = '<h2>Choose a settings page</h2><p class="muted">Search or choose a section to get started.</p>';
    } else if (state.settingsTab === "general") {
      if (!general) renderSettingsGeneral();
    } else if (tab === "appearance") {
      if (!$("appearancePanel")) renderSettingsAppearance();
      else updateThemeAgentUi();
    } else if (tab === "about") {
      if (!$("aboutPanel")) renderSettingsAbout();
    } else if (tab === "advanced") {
      if (!$("advancedPanel")) renderSettingsAdvanced();
    } else if (tab === "computers") {
      if (!$("computersPanel")) renderSettingsComputers();
    } else if (tab === "access") {
      if (!$("accessPanel")) renderSettingsAccess();
    } else if (tab === "backups") {
      if (!$("backupsPanel")) renderSettingsBackups();
    } else if (tab === "updates") {
      if (!$("updatesLandingPanel")) renderSettingsUpdatesLanding();
    } else if (tab === "interfaces") {
      if (!$("updatesPanel")) renderSettingsUpdates();
    } else if (state.settingsTab === AGENTS_TAB) {
      if (!$("agentsPanel")) renderSettingsAgents();
    }
    else if (state.settingsTab === "dashboards") renderSettingsDashboards();
    else if (state.settingsTab === FLEET_TAB) {
      fleet.renderSettingsFleet();
      addFleetUpdatesBack();
    }
    else renderSettingsModules();
    if (tab === "access" && hadPanel) $("rememberedApprovals")?.__orqellaApprovalsRefresh?.();
    if (tab === "modules" && hadPanel) {
      $("settingsModulePanel")?.querySelector("[data-remembered-detail]")?.__orqellaRememberedRefresh?.();
    }
    global.OrqellaFrames.updateSettingsVisibility();
    saveViewState();
  }

  function focusCatalogPage() {
    const heading = $("catalogPanel")?.querySelector("h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  function openModuleIndex(query = "", starter = false) {
    if (state.view !== "catalog") selectView("catalog");
    else if (!$("catalogPanel")) renderSettingsCatalog();
    if (state.view !== "catalog" || !$("catalogPanel")) return;
    if (starter) indexChoices.set(state.node, "official");
    const picker = $("indexPicker");
    const requested = indexChoices.get(state.node);
    const choice = requested === "official" && !picker?.querySelector('option[value="official"]') ? "" : requested;
    if (picker && picker.value !== choice && [...picker.options].some(option => option.value === choice)) {
      picker.value = choice;
      picker.onchange();
    }
    const search = $("moduleSearch");
    if (query) {
      search.value = query;
      search.dataset.starter = starter ? query.toLowerCase().replaceAll(" ", "-") : "";
      renderModuleIndex();
    }
    const section = $("moduleIndexSettings");
    // A prefilled result should be visible without opening the phone keyboard.
    const target = query ? section.querySelector("h2") : search;
    if (query) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
  }

  function matchingApps(modules, query) {
    const words = String(query || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!words.length) return modules;
    return modules.filter((module) => {
      const terms = `${module.name || ""} ${module.id || ""}`.toLowerCase();
      return words.every(word => terms.includes(word));
    });
  }

  function appOption(module) {
    return `<option value="${esc(module.id)}" ${module.id === state.settingsModule ? "selected" : ""}>${esc(module.name)}${module.unavailable ? " · unavailable" : module.enabled ? "" : " · disabled"}</option>`;
  }

  function renderSettingsModules() {
    const panel = $("settingsPanel");
    if (!panel) return;
    if (!state.settingsModule) {
      state.settingsModule = selectedModules().find(module => module.pending_permissions?.length)?.id;
    }
    const modules = [...selectedModules()];
    // Removed apps remain available as read-only draft holders on this target.
    for (const previous of panel.querySelectorAll("[data-app-settings]")) {
      const saved = previous.settingsSnapshot;
      if (saved && !modules.some(module => module.id === saved.id)) modules.push({ ...saved, unavailable: true });
    }
    modules.sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
    if (!modules.some(module => module.id === state.settingsModule)) state.settingsModule = modules[0]?.id || null;
    if (!$("appsPanel")) panel.innerHTML = `<div class="stack" id="appsPanel">
      <div class="row wrap spread"><h2>Apps</h2><span class="small muted">Selected machine: <b>${esc(machineName(state.node))}</b></span></div>
      <article class="card">
        <label class="settings-module-picker" for="settingsModuleSelect">
          <span class="form-label">App</span>
          <select class="field" id="settingsModuleSelect" ${modules.length ? "" : "disabled"}></select>
        </label>
        <label class="settings-module-picker" for="settingsAppSearch" style="margin-top:10px">
          <span class="form-label">Search apps</span>
          <input class="field" id="settingsAppSearch" type="search" aria-label="Search apps by name or ID" placeholder="Name or ID" autocomplete="off" aria-controls="settingsModuleSelect" aria-describedby="settingsAppSearchStatus">
        </label>
        <p id="settingsAppSearchStatus" class="small muted" role="status" hidden style="margin:6px 0 0"></p>
        <div class="row wrap" style="margin-top:12px">
          <button type="button" class="button ghost small-button" id="browseModuleIndex">Browse apps</button>
          <button type="button" class="button ghost small-button" id="showModuleHistory" aria-controls="moduleRecovery" aria-expanded="false">History &amp; recovery</button>
        </div>
        <div id="moduleRecovery" hidden>
          <p class="small muted">All apps on ${esc(machineName(state.node))}. Restore up to five previous code versions per app. Code restore cannot undo data migrations. Restore or permanently delete retained data separately.</p>
          <div class="stack" id="moduleHistory"></div>
        </div>
      </article>
      <div id="settingsModulePanels"></div>
    </div>`;
    $("browseModuleIndex").onclick = () => openModuleIndex();
    $("showModuleHistory").onclick = (event) => {
      const recovery = $("moduleRecovery");
      recovery.hidden = !recovery.hidden;
      event.currentTarget.setAttribute("aria-expanded", String(!recovery.hidden));
      if (!recovery.hidden) void loadRecovery(state.node, $("moduleHistory"));
    };
    const select = $("settingsModuleSelect");
    const search = $("settingsAppSearch");
    const updatePicker = () => {
      const matched = matchingApps(modules, appSearchQuery);
      const selected = modules.find(module => module.id === state.settingsModule);
      const shown = matched.slice();
      // Keep the selected app in the native control even when a filter excludes
      // it. Its panel and draft stay mounted and visible.
      if (selected && !shown.includes(selected)) shown.unshift(selected);
      const placeholder = modules.length ? "No matching apps" : "No apps installed";
      select.innerHTML = shown.map(appOption).join("") || `<option value="">${placeholder}</option>`;
      select.disabled = !modules.length;
      if (state.settingsModule && modules.some(module => module.id === state.settingsModule)) select.value = state.settingsModule;
      const status = $("settingsAppSearchStatus");
      if (status) {
        const query = appSearchQuery.trim();
        const noMatches = Boolean(query) && modules.length > 0 && matched.length === 0;
        status.hidden = !noMatches;
        status.textContent = noMatches ? `No apps match “${query}”. The current app stays selected and its draft is kept.` : "";
      }
    };
    if (search) {
      search.value = appSearchQuery;
      search.oninput = () => {
        appSearchQuery = search.value;
        updatePicker();
      };
    }
    select.onchange = () => {
      state.settingsModule = select.value;
      renderSettingsModules();
      saveViewState();
    };
    updatePicker();
    if (!state.settingsModule) {
      $("settingsModulePanels").innerHTML = `<div class="empty"><h3>No apps installed</h3><p>Choose Install app above or build one from the Build page.</p></div>`;
      return;
    }
    const panels = $("settingsModulePanels");
    for (const previous of panels.children) {
      previous.removeAttribute("id");
      previous.hidden = previous.dataset.appSettings !== state.settingsModule;
    }
    let current = [...panels.children].find(entry => entry.dataset.appSettings === state.settingsModule);
    if (!current) {
      current = document.createElement("section");
      current.dataset.appSettings = state.settingsModule;
      panels.append(current);
    }
    current.id = "settingsModulePanel";
    current.hidden = false;
    renderSettingsModule(state.settingsModule, current);
    global.OrqellaFrames.updateSettingsVisibility();
  }

  function dashboardCardCount(dashboard) {
    const explicit = Object.values(dashboard.visible).filter(Boolean).length;
    return explicit + (dashboard.defaultVisible ? state.localModules.filter(module =>
      module.has_overview && module.enabled && module.overview_default !== false &&
      !Object.hasOwn(dashboard.visible, module.id)).length : 0);
  }

  function editHomeIcon(button, apply) {
    const dialog = document.createElement("dialog");
    dialog.className = "dashboard-icon-editor";
    dialog.setAttribute("aria-label", "Home Screen icon");
    dialog.innerHTML = `<h2>Home Screen icon</h2>
      <p class="small muted">Draw a mark for this dashboard. Install the icon again to see changes on your phone.</p>
      <div class="dashboard-pixels"></div>
      <form method="dialog" class="row wrap">
        <button class="button ghost" value="reset">Automatic</button>
        <button class="button ghost" value="cancel">Cancel</button>
        <button class="button" value="save">Use icon</button>
      </form>`;
    const grid = dialog.querySelector(".dashboard-pixels");
    let bits = parseInt(button.dataset.pattern, 16) || 0;
    for (let index = 0; index < 25; index++) {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.setAttribute("aria-label", `Row ${Math.floor(index / 5) + 1}, column ${index % 5 + 1}`);
      const update = () => dot.setAttribute("aria-pressed", String(!!(bits & (1 << index))));
      dot.onclick = () => { bits ^= 1 << index; update(); };
      update();
      grid.append(dot);
    }
    dialog.onclose = () => {
      dialog.remove();
      if (["reset", "save"].includes(dialog.returnValue)) {
        apply(dialog.returnValue === "save" && bits ? bits.toString(16).padStart(7, "0") : "");
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  }

  async function reviewBoardCopy(board, template) {
    const dialog = document.createElement("dialog");
    dialog.className = "modal-box board-copy";
    dialog.setAttribute("aria-labelledby", "boardCopyTitle");
    dialog.innerHTML = `<h2 id="boardCopyTitle">Copy ${esc(board.name)} from ${esc(machineName("local"))}</h2>
      <p class="small">${template ? "Use local modules. Cards belonging to other computers are dropped." : "Keep the original machine assignments."}
      Both phone and desktop layouts are included. No permissions or module data are copied.</p>
      <p class="small muted">Choose a computer to preview. Replacing a board keeps a separate copy of its previous layout and cards.</p>
      <div class="stack"></div><button class="button ghost" type="button">Close</button>`;
    const list = dialog.querySelector(".stack");
    const close = dialog.querySelector("button");
    close.onclick = () => dialog.close();
    const targets = state.nodes.filter(n => n.id !== "local");
    if (!targets.length) list.textContent = "No other computers connected.";
    const current = () => dialog.open && state.view === "settings" && state.settingsTab === "dashboards" &&
      state.dashboards.some(d => d.id === board.id && d.name === board.name);
    for (const node of targets) {
      const row = document.createElement("section");
      row.className = "card stack-sm";
      row.innerHTML = `<h3>${esc(node.name)} (${esc(node.id)})</h3><p role="status" class="small"></p><div class="row wrap"></div>`;
      list.append(row);
      const status = row.querySelector("p");
      const actions = row.querySelector(".row");
      function offer(label, action, previous) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button" + (action === "replace" ? " danger" : "");
        button.textContent = label;
        button.onclick = async () => {
          if (!current()) return dialog.close();
          const preview = action === "preview";
          if (action === "replace" && !confirm(`Replace “${previous.review.matching[0]}” on ${node.name} (${previous.destination})? A separate recovery board will be kept.`)) return;
          // Keep the next Tab in this destination when replacing its actions.
          if (document.activeElement === button) {
            const heading = row.querySelector("h3");
            heading.tabIndex = -1;
            heading.focus({ preventScroll: true });
          }
          actions.replaceChildren();
          status.textContent = preview ? "Checking destination…" : "Copying…";
          if (!preview) {
            row.dataset.applying = "true";
            close.disabled = true;
          }
          try {
            const result = await syncDashboard(board.id, previous, template, {
              node: node.id, destination: previous?.destination,
              action: preview ? "preview" : { [action]: { review: previous.review } },
            });
            if (!dialog.open) return;
            if (!preview) {
              status.textContent = `Copied as ${result.name}.${result.saved ? ` Previous board: ${result.saved}.` : ""}`;
              return;
            }
            const { cards, matching, omitted } = result.review;
            const missing = [...omitted, ...(result.dropped || [])];
            status.textContent = `Destination: ${result.destination}. Cards: ${cards.join(", ") || "none"}. Omitted: ${missing.join(", ") || "none"}. Matching boards: ${matching.join(", ") || "none"}.`;
            offer(`Create ${result.name}`, "create", result);
            if (matching.length === 1) offer("Replace…", "replace", result);
          } catch (error) {
            status.textContent = `${error.message} ${preview ? "" : "Check this computer before retrying."}`;
            offer("Retry preview", "preview");
          } finally {
            delete row.dataset.applying;
            close.disabled = !!dialog.querySelector("[data-applying]");
          }
        };
        actions.append(button);
      }
      if (node.access_denied) status.textContent = "Access denied";
      else {
        if (node.online === false) status.textContent = "Offline · reconnect before copying";
        offer("Preview", "preview");
      }
    }
    dialog.oncancel = event => { if (close.disabled) event.preventDefault(); };
    document.body.append(dialog);
    await new Promise(resolve => {
      dialog.onclose = resolve;
      dialog.showModal();
    });
    dialog.remove();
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
    const iconButton = (id, pattern) => `<button type="button" data-dashboard-icon="${esc(id)}"
      data-pattern="${esc(/^[01][0-9a-f]{6}$/i.test(pattern) ? pattern : "")}"
      class="button ghost small-button">${pattern ? "Edit icon" : "Set icon"}</button>`;
    for (const id of dashboardRetries.keys()) {
      if (!dashboards.some(item => item.id === id)) dashboardRetries.delete(id);
    }
    const fleetSync = state.info.platform?.features?.includes("dashboards.sync.fleet");
    const reviewedCopy = state.info.platform?.features?.includes("dashboards.copy.review");
    const rows = dashboards.map((dashboard) => {
      const count = dashboardCardCount(dashboard);
      const retry = dashboardRetries.get(dashboard.id);
      const failed = retry?.peers.filter(peer => !peer.ok).map(peer => peer.name || peer.id);
      const busy = dashboardSyncBusy.has(dashboard.id);
      return `
      <div class="dashboard-settings-row" data-dashboard-row="${esc(dashboard.id)}">
        <input class="field" data-dashboard-name="${esc(dashboard.id)}" value="${esc(dashboard.name)}" maxlength="60" aria-label="Dashboard name">
        ${iconButton(dashboard.id, dashboard.homeIcon)}
        <span class="chip">${count} card${count === 1 ? "" : "s"}</span>
        <button class="button ghost small-button" type="button" data-dashboard-rename="${esc(dashboard.id)}">Rename</button>
        ${fleetSync ? `<button class="button ghost small-button" type="button" data-dashboard-sync="${esc(dashboard.id)}" ${busy ? "disabled" : ""}>${busy ? "Syncing…" : reviewedCopy ? "Copy to computers…" : retry ? "Sync all" : "Sync"}</button>` : ""}
        <button class="button ghost small-button" type="button" data-dashboard-template="${esc(dashboard.id)}" ${busy ? "disabled" : ""}>${reviewedCopy ? "Copy as template…" : "Use local modules"}</button>
        <button class="button ghost small-button" type="button" data-dashboard-delete="${esc(dashboard.id)}">Delete</button>
      </div>${retry ? `<div class="row wrap spread small muted">
        <span>Not synced: ${esc(failed.join(", "))}</span>
        <button class="button small-button" type="button" data-dashboard-retry="${esc(dashboard.id)}" ${busy ? "disabled" : ""}>Retry failed machines</button>
      </div>` : ""}`;
    }).join("");
    const iconDraft = panel.querySelector('[data-dashboard-icon=""]')?.dataset.pattern || "";
    panel.innerHTML = `<div class="stack" id="boardsPanel">
      <article class="card">
        <div class="row wrap spread"><h2>Dashboards (${dashboards.length})</h2><span class="small muted">${hubScope()}</span></div>
        <p class="small muted" style="margin:8px 0 14px">Everyone on this hub shares these dashboards. Card counts include unavailable machines. Desktop and phone layouts are saved separately.</p>
        <p class="small muted">${reviewedCopy
          ? "Copy keeps machine assignments. Templates use local copies and omit other computers’ cards. Review each destination before copying both layouts."
          : "Update the hub for reviewed copies. Legacy Sync keeps machine assignments. Use local modules drops other computers’ cards. Both replace matching boards, including edits made during sync."}</p>
        <div class="dashboard-settings-list">${rows || `<div class="empty small">No dashboards yet.</div>`}</div>
        <div class="dashboard-settings-create">
          <input class="field" id="newDashboardName" maxlength="60" aria-label="New dashboard name" placeholder="New dashboard name" autocomplete="off">
          ${iconButton("", iconDraft)}
          <button class="button" type="button" id="createDashboard">Create dashboard</button>
        </div>
      </article>
    </div>`;
    otherDrafts(panel.firstElementChild);
    panel.querySelectorAll("[data-dashboard-icon]").forEach(button => {
      button.onclick = () => editHomeIcon(button, pattern => {
        const id = button.dataset.dashboardIcon;
        const dashboard = state.dashboards.find(d => d.id === id);
        if (dashboard) {
          dashboard.homeIcon = pattern;
          saveSharedDashboards("Dashboard icon updated");
        }
        button.dataset.pattern = pattern;
        button.textContent = pattern ? "Edit icon" : "Set icon";
      });
    });
    const container = document.createElement("div");
    panel.firstElementChild.append(container);
    window.OrqellaRecipes.mount({ container, state, target: global.OrqellaApi.target, toast, saveSharedDashboards, saveDashboardLayout, render });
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
      dashboard.name = Array.from(name).slice(0, 60).join("");
      input.value = input.defaultValue = dashboard.name;
      saveSharedDashboards("Dashboard renamed");
      renderNav();
      if (dashboardIdFromView(state.view) === dashboard.id) renderDashboard();
      renderSettingsDashboards();
    });
    panel.querySelectorAll("[data-dashboard-sync], [data-dashboard-template], [data-dashboard-retry]").forEach((button) => button.onclick = async () => {
      const id = button.dataset.dashboardSync ?? button.dataset.dashboardTemplate ?? button.dataset.dashboardRetry;
      const previous = button.hasAttribute("data-dashboard-retry") ? dashboardRetries.get(id) : null;
      if (button.hasAttribute("data-dashboard-retry") && !previous) return;
      const dashboard = state.dashboards.find((entry) => entry.id === id);
      if (!dashboard || dashboardSyncBusy.has(id)) return;
      const restoreFocus = document.activeElement === button;
      const source = button.hasAttribute("data-dashboard-template") ? "data-dashboard-template" :
        previous ? "data-dashboard-retry" : "data-dashboard-sync";
      dashboardSyncBusy.add(id);
      button.disabled = true;
      button.textContent = "Syncing…";
      try {
        if (reviewedCopy) {
          const template = button.hasAttribute("data-dashboard-template");
          await reviewBoardCopy(dashboard, template);
          return;
        }
        if (!confirm(`Legacy copy of “${dashboard.name}” from ${machineName("local")} to ${previous ? "failed machines" : "all connected computers"}?\n\nThis replaces matching boards and both layouts, including newer edits. Templates drop other machines’ cards. Cancel and update the hub for reviewed copies.`)) return;
        const result = await syncDashboard(id, previous, button.hasAttribute("data-dashboard-template"));
        dashboardRetries.delete(id);
        const peers = Array.isArray(result?.peers) ? result.peers : [];
        const synced = peers.filter((peer) => peer?.ok === true);
        const failed = peers.filter((peer) => peer?.ok !== true);
        if (failed.length && result.retry && state.info.platform?.features?.includes("dashboards.sync.retry")) {
          dashboardRetries.set(id, result);
        }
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
        if (previous && error.status === 409) dashboardRetries.delete(id);
        toast("Could not sync dashboard", error.message, "bad");
      } finally {
        dashboardSyncBusy.delete(id);
        if (state.view === "settings" && state.settingsTab === "dashboards") {
          renderSettingsDashboards();
          if (restoreFocus && panel.isConnected && document.activeElement === document.body) {
            const controls = [...panel.querySelectorAll(`[${source}], [data-dashboard-sync]`)];
            const target = controls.find(el => el.getAttribute(source) === id) ||
              controls.find(el => el.dataset.dashboardSync === id);
            target?.focus();
          }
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
        name: Array.from(name).slice(0, 60).join(""),
        defaultVisible: false,
        layout: defaultDashboardLayout(),
        visible: {},
      };
      const pattern = panel.querySelector('[data-dashboard-icon=""]').dataset.pattern;
      if (pattern) dashboard.homeIcon = pattern;
      state.dashboards.push(dashboard);
      state.pageOrder.push(dashboardPageKey(dashboard.id));
      saveSharedDashboards("Dashboard created");
      savePageOrder();
      input.value = "";
      panel.querySelector('[data-dashboard-icon=""]').dataset.pattern = "";
      selectDashboard(dashboard.id);
    };
    $("newDashboardName")?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        $("createDashboard")?.click();
      }
    });
  }

  async function refreshHubTheme(signal) {
    themeBusy = true;
    updateThemeAgentUi();
    try { await refreshTheme(signal); }
    finally {
      themeBusy = false;
      updateThemeAgentUi();
    }
  }

  async function refreshTheme(signal) {
    const { themeAdmin, reloadTheme } = await import("./admin.js");
    const catalog = await themeAdmin(global.OrqellaApi).catalog(signal);
    const selected = catalog.themes.find(theme => theme.id === catalog.selected);
    await reloadTheme($("themeStylesheet"), signal);
    state.renderedTheme = catalog;
    state.info.themes = catalog.themes;
    state.info.theme_revision = catalog.revision;
    state.info.theme_stamp = catalog.stamp;
    state.info.theme_path = catalog.overridePath;
    state.info.config.theme = selected.id;
    const select = $("themeSelect");
    if (select) {
      select.innerHTML = catalog.themes.map(theme => `<option value="${esc(theme.id)}">${esc(theme.name)}</option>`).join("");
      select.value = selected.id;
    }
    document.documentElement.style.colorScheme = selected.color_scheme;
    sendThemeContext();
    return selected;
  }

  async function chooseTheme(id) {
    if (themeBusy) return;
    themeBusy = true;
    updateThemeAgentUi();
    let saved = false;
    try {
      if (id) {
        const { themeAdmin, themeCatalog } = await import("./admin.js");
        await themeAdmin(global.OrqellaApi).select(themeCatalog(state.info), id);
        saved = true;
      }
      const selected = await refreshTheme();
      toast(id && id === selected.id ? "Theme changed" : "Theme reloaded", selected.name, "ok");
    } catch (error) {
      if (error.status === 409 || error.code === "unconfirmed") {
        try { await refreshTheme(); } catch { /* Keep the original diagnostic. */ }
      }
      if ($("themeSelect")) $("themeSelect").value = state.info.config.theme;
      toast(saved ? "Theme saved · reload needed" : "Check the hub theme", error.message, "bad");
    } finally {
      themeBusy = false;
      updateThemeAgentUi();
    }
  }

  function canPreviewTheme() {
    return state.info?.platform?.features?.includes("config.theme.preview");
  }

  async function previewTheme() {
    const picker = $("themeSelect");
    const id = picker.value;
    const revision = state.info.theme_revision;
    const current = () => picker.isConnected && picker.value === id && state.info.theme_revision === revision &&
      state.view === "settings" && state.settingsTab === "appearance" && window.__orqellaSessionReady;
    try {
      const preview = await global.OrqellaApi.request(`/api/v1/config/theme/preview/${encodeURIComponent(id)}`);
      if (!current()) return;
      if (preview?.id !== id || typeof preview.css !== "string") throw new Error("Theme preview unavailable.");
      const dialog = document.createElement("dialog");
      dialog.className = "modal-box theme-preview";
      dialog.setAttribute("aria-labelledby", "previewTitle");
      dialog.innerHTML = `<h2 id="previewTitle">${esc(picker.selectedOptions[0].textContent)} · Preview on this device</h2>
        <p>Sample only. Personal overrides are omitted. Applying changes the theme for everyone on ${esc(machineName("local"))}.</p>
        <iframe title="Theme sample" sandbox=""></iframe>
        <form method="dialog" class="row wrap"><button value="cancel" autofocus>Cancel</button>
        <button value="apply">Apply to hub · ${esc(machineName("local"))}</button></form>`;
      // The sample cannot style the confirmation controls or fetch resources.
      dialog.querySelector("iframe").srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <style>${preview.css.replaceAll("<", "\\3c ")}
        body{background:var(--bg);color:var(--ink);font:16px system-ui;padding:1em}
        article{background:var(--panel);padding:1em}p{color:var(--muted)}b{color:var(--mint)}</style>
        <article>System · Studio<p>CPU 24% · Memory 51%</p><b>Open System</b></article>`;
      document.body.append(dialog);
      await new Promise(resolve => { dialog.onclose = resolve; dialog.showModal(); });
      dialog.remove();
      if (dialog.returnValue !== "apply") return;
      if (!current()) throw new Error("The selection changed. Preview it again.");
      await chooseTheme(id);
    } catch (error) { toast("Preview unavailable", error.message, "bad"); }
  }

  async function confirmTheme(id) {
    if (confirm(`Apply ${$("themeSelect").selectedOptions[0].textContent} for everyone on ${machineName("local")}?`)) {
      await chooseTheme(id);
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
    const supported = state.info?.platform?.features?.includes("config.theme.checked") && state.info.theme_revision;
    if (button) {
      button.textContent = needsAgent ? "Choose agent" : "Create theme";
      $("themePrompt").disabled = needsAgent || !supported;
      button.disabled = themeBusy || themeAgentActive(job) || !supported;
    }
    if (select) select.disabled = themeBusy || !supported;
    if ($("previewTheme")) $("previewTheme").disabled = themeBusy || !supported || !canPreviewTheme();
    if ($("applyTheme")) $("applyTheme").disabled = themeBusy || !supported;
    if ($("reloadTheme")) $("reloadTheme").disabled = themeBusy;
    if (!job) {
      if (status) status.textContent = supported ? "" : "Update the serving hub before changing themes.";
      return;
    }
    if (!status) return;
    if (job.status === "queued") status.textContent = "Queued…";
    else if (job.status === "running") status.textContent = "Working…";
    else if (job.status === "succeeded") status.textContent = job.selection === "saved"
      ? "Saved to the picker. Preview the new theme before applying it to the hub."
      : job.selection === "save_failed"
      ? "Theme created, but the hub could not save its selection."
      : job.selection === "superseded" ? "Theme created. Your newer selection was kept." : "Theme created.";
    else if (job.status === "interrupted") status.textContent = "Generation stopped when the hub restarted.";
    else if (job.status === "failed") status.textContent = `Failed: ${job.error || "unknown error"}`;
    else status.textContent = job.status || "";
  }

  async function pollThemeAgent() {
    const job = themeAgentJob;
    if (!job || !themeAgentActive(job)) return;
    try {
      const { themeAdmin } = await import("./admin.js");
      const result = job.draft ? await draftStatus(job) : await themeAdmin(global.OrqellaApi).status(job.id);
      if (themeAgentJob !== job) return;
      if (themeBusy) {
        themeAgentTimer = setTimeout(pollThemeAgent, 1000);
        return;
      }
      themeAgentJob = result;
      themeBusy = result.status === "succeeded";
      updateThemeAgentUi();
      if (result.status === "succeeded") {
        try {
          const selected = await refreshTheme();
          if (result.selection === "saved" && $("themeSelect") && state.info.themes.some(t => t.id === result.themeId)) {
            $("themeSelect").value = result.themeId;
          }
          const message = selected.id === result.themeId ? `${selected.name} is selected.`
            : `Added to the picker. ${selected.name} is still selected.`;
          toast("Theme created", message, result.selection === "save_failed" ? "bad" : "ok");
        } catch (error) {
          toast("Theme created · reload needed", error.message, "bad");
        } finally {
          themeBusy = false;
          updateThemeAgentUi();
        }
        return;
      }
      if (result.status === "failed" || result.status === "interrupted") {
        toast("Theme agent failed", result.error || "unknown error", "bad");
        return;
      }
      themeAgentTimer = setTimeout(pollThemeAgent, 2000);
    } catch (error) {
      if (themeAgentJob !== job) return;
      if (error.status === 404 || error.status === 401 || error.status === 403 || error.code === "invalid_response") {
        themeAgentJob = null;
        updateThemeAgentUi();
        toast("Check the theme picker", error.message, "bad");
        return;
      }
      const status = $("themeAgentStatus");
      if (status) status.textContent = error.message;
      themeAgentTimer = setTimeout(pollThemeAgent, 4000);
    }
  }

  async function draftStatus(job) {
    const result = await global.OrqellaApi.request(`/api/v1/config/theme/agent/${encodeURIComponent(job.id)}`);
    if (result?.kind !== "theme" || result.id !== job.id || result.theme?.id !== job.themeId ||
        !["queued", "running", "failed", "interrupted", "succeeded"].includes(result.status) ||
        (result.status === "succeeded" && result.theme.selection !== "saved")) {
      throw Object.assign(new Error("Check the theme picker."), { code: "invalid_response" });
    }
    return { ...job, status: result.status, selection: result.theme.selection, error: result.error };
  }

  async function generateTheme() {
    if (themeBusy || themeAgentActive(themeAgentJob)) return;
    const input = $("themePrompt");
    const prompt = input.value.trim();
    if (!prompt) {
      $("themePrompt").focus();
      return;
    }
    if (themeAgentTimer) clearTimeout(themeAgentTimer);
    themeAgentTimer = null;
    themeBusy = true;
    updateThemeAgentUi();
    $("themeAgentStatus").textContent = "Starting…";
    try {
      const { themeAdmin, themeCatalog } = await import("./admin.js");
      const draft = canPreviewTheme();
      if (!draft && !confirm(`This older hub may apply the generated theme for everyone on ${machineName("local")}, even after this tab closes. Continue?`)) {
        $("themeAgentStatus").textContent = "";
        return;
      }
      const client = draft ? { request(path, options) {
        if (path !== "/api/v1/config/theme/agent" || options.method !== "POST") throw new Error("Unexpected theme operation.");
        return global.OrqellaApi.request("/api/v1/config/theme/draft", options);
      } } : global.OrqellaApi;
      themeAgentJob = { ...await themeAdmin(client).generate(themeCatalog(state.info), prompt), draft };
      if (input.value.trim() === prompt) input.value = "";
      void pollThemeAgent();
      toast("Theme agent started", "The new theme will appear in the picker.", "ok");
    } catch (error) {
      if (error.status === 409) {
        try { await refreshTheme(); } catch { /* The user can reload manually. */ }
      }
      toast("Check theme generation", error.message, "bad");
    } finally {
      themeBusy = false;
      updateThemeAgentUi();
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
    const starter = $("moduleSearch").dataset.starter;
    $("allResults").hidden = !starter;
    const filtered = modules.filter((module) => {
      if (starter) return module.id === starter && module.official === true;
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
          <p>${esc(module.official && firstTasks.get(module.id) || module.description)}</p>
          <div class="module-index-meta">${moduleIndexMeta(module).map((part) => `<span>${esc(part)}</span>`).join("")}<span>${esc(moduleIndexPlatforms(module))}</span></div>
          ${permissions ? `<div class="module-index-permissions">${permissions}</div>` : ""}
          ${module.compatible ? "" : `<div class="small muted" style="margin-top:6px">${esc(module.incompatible_reason || "Not available for this platform.")}</div>`}
        </div>
        <div class="module-index-action">
          <button class="button ${action === "Update" || action === "Install" ? "" : "ghost"}" type="button" data-install-index="${esc(module.id)}" ${disabled ? "disabled" : ""}>${action}${disabled ? "" : ` on ${esc(machineName(moduleIndexNode))}`}</button>
          ${module.source_type ? `<span class="small muted">${module.source_type === "archive" ? "release" : module.source_type === "machine" ? "local code" : "git"}</span>` : ""}
        </div>
      </article>`;
    }).join("");
    list.querySelectorAll("[data-install-index]").forEach((button) => {
      const module = modules.find((entry) => entry.id === button.dataset.installIndex);
      if (!module) return;
      button.onclick = () => installIndexModule(module, button);
    });
  }

  function catalogRequest(node, action, source = "") {
    return global.OrqellaApi.request(lifecyclePath(node), {
      method: "POST", body: { action, index_source: source }, timeoutMs: 130000,
    });
  }

  async function setupIndexSources() {
    const node = state.node || "local";
    const controls = $("indexSources");
    const picker = $("indexPicker");
    const remove = $("indexRemove");
    const address = $("indexAddress");
    const form = $("indexAdd");
    const current = () => controls.isConnected && (state.node || "local") === node;
    const show = ({ sources }, choice) => {
      if (!current()) return;
      picker.replaceChildren(...sources.map(item => {
        const option = new Option(`${item.name}${item.online === false ? " (offline)" : ""}`, item.source);
        option.dataset.removable = String(item.removable === true);
        return option;
      }));
      picker.value = sources.some(item => item.source === choice) ? choice : "";
      controls.hidden = false;
      picker.onchange();
    };
    picker.onchange = () => {
      if (picker.value && picker.value !== "official") $("moduleSearch").dataset.starter = "";
      indexChoices.set(node, picker.value);
      remove.hidden = picker.selectedOptions[0]?.dataset.removable !== "true";
      void loadModuleIndex();
    };
    const edit = async (action, source) => {
      const fields = [...controls.querySelectorAll("button, input, select")];
      fields.forEach(el => { el.disabled = true; });
      const status = $("indexEditStatus");
      status.textContent = action === "index_add" ? "Checking index…" : "Removing index…";
      try {
        const result = await catalogRequest(node, action, source);
        if (!current()) return;
        status.textContent = "";
        if (action === "index_add") {
          address.value = "";
          form.closest("details").open = false;
        }
        show(result, action === "index_add" ? source : "");
      } catch (error) {
        status.textContent = `${error.message} Check the source list before trying again.`;
      } finally {
        fields.forEach(el => { el.disabled = false; });
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      const source = ($("indexKind").value === "git" ? "git+" : "") + address.value.trim();
      void edit("index_add", source);
    };
    remove.onclick = () => {
      if (confirm(`Remove ${picker.value} from ${machineName(node)}? Installed modules stay, but updates from this index will stop.`)) {
        void edit("index_remove", picker.value);
      }
    };
    try {
      const supported = caps => /^1\.\d+$/.test(caps?.api) && caps.features?.includes("modules.index.sources");
      const local = state.info?.platform?.local;
      if (supported(local)) {
        const caps = node === "local" ? { node, state: "known", support: local } : await global.OrqellaApi.target(node).capabilities();
        if (caps?.node === node && caps.state === "known" && supported(caps.support)) {
          const result = await catalogRequest(node, "index_sources");
          return show(result, indexChoices.get(node));
        }
      }
    } catch (error) {
      if (current()) toast("Index sources unavailable", error.message, "bad");
    }
    if (current()) void loadModuleIndex();
  }

  async function loadModuleIndex() {
    const list = $("moduleIndexList");
    const status = $("moduleIndexStatus");
    if (!list) return;
    const load = ++indexLoad;
    const source = $("indexPicker").value;
    const hint = $("indexHint");
    hint.textContent = "";
    list.replaceChildren();
    const node = state.node || "local";
    moduleIndexData = null;
    moduleIndexNode = node;
    list.setAttribute("aria-busy", "true");
    const refreshButton = $("moduleIndexRefresh");
    refreshButton.disabled = true;
    if (status) status.textContent = "Loading…";
    try {
      const data = source ? await catalogRequest(node, "index_catalog", source) : await (await management(node)).catalog();
      if (load !== indexLoad || !list.isConnected || (state.node || "local") !== node) return;
      if (!Array.isArray(data?.modules)) throw new Error("Invalid catalog.");
      if (source === "local") {
        hint.textContent = "Installed builds and uncommitted edits appear automatically. Check files with orqella module export ID --preview on this computer. To copy code, switch to the destination and choose this computer’s index there.";
      } else if (source.startsWith("machine:")) {
        if (data.source !== `${source}#${data.signer}` || !/^ml-dsa-65:[a-f0-9]{64}$/.test(data.signer)) throw new Error("Unexpected machine index.");
        hint.textContent = data.trusted
          ? `Signed code only. Settings, data and permissions stay on the source machine. ${data.signer}`
          : `Verify ${data.signer} with “orqella module key” on the source. On ${machineName(node)}, run “orqella module trust <public-key>”, then refresh.`;
      } else if (source && source !== "official" && data.index_url !== source) throw new Error("Unexpected module index.");
      if (data.skipped > 0) hint.textContent += ` Skipped ${data.skipped} unreadable or incomplete builds.`;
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
      if (load !== indexLoad || !list.isConnected || (state.node || "local") !== node) return;
      list.innerHTML = `<div class="empty" style="padding:16px"><h3>Module index unavailable</h3><p>Check the connection on ${esc(machineName(node))}, then choose Refresh. Installed apps are still available from Home.</p><p>${esc(error.message)}</p></div>`;
      if (status) status.textContent = "Unavailable";
    } finally {
      if (load === indexLoad) {
        list.removeAttribute("aria-busy");
        refreshButton.disabled = false;
      }
    }
  }

  async function installIndexModule(module, button) {
    if (!module?.id) return;
    const node = state.node || "local";
    if (moduleIndexNode !== node || !moduleIndexData?.modules.includes(module) || !button.isConnected) return;
    const source = $("indexPicker").value;
    const peer = source.startsWith("machine:");
    if (source === "local" || (peer && !moduleIndexData.trusted)) return;
    if (source && !/^[a-f0-9]{64}$/.test(module.index_digest)) return toast("Refresh the index", "Missing module digest.", "bad");
    const original = button.textContent;
    button.disabled = true;
    button.textContent = "Installing…";
    try {
      const result = await reviewChange(node, {
        action: "install", index_id: module.id, index_version: module.latest_version || "",
        catalog: moduleIndexData,
        selection: source ? { id: module.id, source: peer ? moduleIndexData.source : source, digest: module.index_digest || "" } : null,
      });
      if (!result) return;
      fleet.invalidate();
      if ((state.node || "local") !== node) return;
      try {
        await refreshAfterInstall(result);
      } catch (error) {
        return toast("Installed · refresh needed", `Check ${module.name} on ${machineName(node)}. ${error.message}`, "warn");
      }
      if (!result.sidecar_error && module.id === "system" && module.official && node === state.node &&
          state.view === "settings" && state.settingsTab === "modules" && state.settingsModule === module.id &&
          selectedModules().some(m => m.id === module.id && m.source === "index:system" &&
            m.enabled && m.has_overview && m.granted_permissions?.includes("node.metrics"))) {
        try {
          await openCard(node, module.id);
        } catch (error) {
          return toast("System installed", `Open System on ${machineName(node)} from Home. ${error.message}`, "warn");
        }
      }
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
      // Disabling Install while the preview loads prevents the dialog from
      // restoring focus itself. Leave a newer selection or destination alone.
      if (button.isConnected && document.activeElement === document.body &&
          state.view === "catalog" && (state.node || "local") === node &&
          moduleIndexData?.modules.includes(module)) {
        button.focus();
      }
    }
  }

  async function refreshAfterInstall(result) {
    // Keep the catalog document and drafts mounted. After a successful
    // refresh, open the installed app's settings and permissions.
    const id = result?.module?.id;
    if (!id || state.view !== "catalog") return refresh();
    const node = state.node;
    const previousModule = state.settingsModule;
    state.settingsModule = id;
    try {
      await refresh();
    } catch (error) {
      if (state.settingsModule === id) state.settingsModule = previousModule;
      throw error;
    }
    if (state.view === "catalog" && state.node === node && state.settingsModule === id) {
      selectView("settings", "modules");
      $("coreView").scrollTop = 0;
      $("settingsModuleSelect")?.focus({ preventScroll: true });
    }
  }

  function hubScope() {
    return `Serving hub: ${esc(machineName("local"))}`;
  }

  function runningSummary() {
    const adapter = window.OrqellaClient || {};
    const marker = document.querySelector("script[data-installation][data-version]")?.dataset;
    const source = marker?.generation ? "installed release" : marker?.development !== undefined
      ? "development directory" : marker ? "embedded" : "source unknown";
    const features = state.info.platform?.features || [];
    const apps = selectedModules();
    const target = state.nodes.find(n => n.id === state.node);
    const mcp = state.info.config.mcp;
    const focus = !features.includes("shell.focus") ? "Update the serving hub for Focus."
      : focusAvailable() ? "Focus is available on enabled app pages."
      : "Focus unavailable or still checking. Verify client support, publisher approval and interface policy in recovery.";
    return `<div id="runningSummary" class="small">
      <p>Client: ${esc(adapter.client || "browser")}${adapter.sharedOrigin ? " · shared origin" : ""} · Interface: Dashboard v${esc(marker?.version || dashboardVersion)} (${source})</p>
      <p>Selected computer: ${esc(machineName(state.node))} (${esc(target?.machine_id || (state.node === "local" ? state.info.config.machine_id : state.node))}) · ${target?.access_denied ? "Access blocked" : target?.online ? "Connected" : "Unavailable"}</p>
      <details><summary>App versions and missing controls</summary>
        <p>${focus} ${typeof adapter.resolveApp === "function" ? "Home Screen actions depend on the app and its approvals." : "Home Screen setup needs a supported Mobile client."}</p>
        <p>${features.includes("dashboards.copy.review") ? "Reviewed board copies require support on the destination too." : "Update the serving hub for reviewed board copies."}</p>
        <p>${esc(apps.map(m => `${m.name} (${m.id}) · ${m.version}${m.enabled ? "" : " · disabled"}`).join("; ") || "No app inventory available.")}</p>
        <p>Hub API ${esc(state.info.api_version || "unknown")} · ${esc(features.join(", ") || "Capabilities unknown")}</p>
      </details>
      <details><summary>Developer diagnostics · MCP</summary>
        <p>Gateway on ${esc(machineName("local"))} (${esc(state.info.config.machine_id)}). HTTP: ${mcp?.enabled ? `enabled · ${esc(mcp.profile || "profile unknown")}` : mcp ? "off" : "unknown"}.</p>
        <p>Each agent connection can use a different profile or computer. Ask it to run orqella_status and check mcp_profile and node.machine_id before changes. Read inspects; dev and admin can make changes. Review grants here in Apps.</p>
        <button type="button" class="button ghost" id="developerHistory">Change history on this hub</button>
        <p>For a build, match the job ID in orqella_builds on its target. Keep credentials out of support requests.</p>
      </details></div>`;
  }

  function recoverySummary(node) {
    const receipt = node === "local" && state.info.last_backup;
    const verified = receipt && receipt.machine_id === state.info.config.machine_id;
    return `<details class="small recovery-guide"><summary>What will I get back on ${esc(machineName(node))}?</summary>
      <p>${verified ? `Last backup created and read back: ${esc(receipt.verified_at)} · ${esc(receipt.files)} files · ${esc(receipt.shell_omissions)} interface releases omitted.${receipt.has_dashboards ? "" : " No boards."}${receipt.has_state ? "" : " No state file."} Verify the archive again before restoring.` :
        node === "local" ? "No verified backup creation recorded on this hub." : "Open this computer’s own dashboard to check its last verified backup."}</p>
      <table><tbody>
        <tr><th>Board recipe</th><td>Layouts and app references. Assign computers on import.</td></tr>
        <tr><th>Module export</th><td>Code only. Settings, data and grants stay here.</td></tr>
        <tr><th>Full backup</th><td>Private hub state, credentials, modules and data. Store like a password.</td></tr>
        <tr><th>Support bundle</th><td>Diagnostics. Review before sharing. Use <code>orqella support --preview</code>.</td></tr>
      </tbody></table>
      <p>Backup status is local to the computer. Run <code>orqella backup verify</code> there to inspect the newest default archive, its contents and omissions on supported hubs. Specify a path for other archives.</p>
      <p>Restore writes a safety copy by default. Restart and check boards, access and one app. In Apps → History &amp; recovery, restoring code does not reverse data migrations. Attaching retained data gives the selected code access to that data.</p></details>`;
  }

  function tailnetAccessHint(config = {}) {
    if (config?.browser_control === false) return "Browser access over Tailscale is disabled on this hub.";
    if (config?.browser_users?.length) return "This hub restricts browser access by login in addition to Tailscale ACLs.";
    return "By default, anyone signed in to Tailscale who can reach this port has full access. On a shared network, restrict access in Tailscale or set browser_users on the hub first.";
  }

  function renderSettingsAppearance() {
    const panel = $("settingsPanel");
    const config = state.info?.config || {};
    const themePath = state.info?.theme_path || "theme.css";
    const themes = state.info?.themes?.length ? state.info.themes : [
      { id: "nocturne", name: "Nocturne" },
    ];
    const selectedTheme = themes.find((theme) => theme.id === config.theme) || themes[0];
    panel.innerHTML = `<div class="stack" id="appearancePanel">
      <article class="card flat settings-section" id="themeSettings">
        <div class="card-title settings-section-head"><h2>Appearance</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
        <div class="theme-row"><select class="field" id="themeSelect" aria-label="Dashboard theme">${themes.map((theme) => `<option value="${esc(theme.id)}" ${theme.id === selectedTheme.id ? "selected" : ""}>${esc(theme.name)}</option>`).join("")}</select><button class="button ghost small-button" id="reloadTheme">Reload</button></div>
        <div class="row wrap theme-controls"><button id="previewTheme">Preview on this device</button>
          <button id="applyTheme">Apply to hub</button><button id="resetTheme">Use default on hub</button></div>
        <details><summary>Custom theme files</summary><p class="small muted">Personal override: <span class="mono theme-path">${esc(themePath)}</span></p></details>
        <div class="theme-agent" style="margin-top:16px"><label class="form-label" for="themePrompt">Create a theme with the default agent</label><textarea class="field" id="themePrompt" rows="3" placeholder="Describe the colors, mood, and contrast you want…"></textarea><div class="small muted" style="margin-top:5px">${canPreviewTheme() ? "New themes are saved for preview. Apply separately to change the hub." : "Update this hub to preview themes. This version may select a generated theme even if you close the tab."} The agent can change files and send data to its provider. Theme names and descriptions are shared.</div><div class="row wrap" style="margin-top:8px"><button class="button" id="generateTheme">Create theme</button><span class="small muted" id="themeAgentStatus" role="status"></span></div></div>
        </div>
      </article>
    </div>`;
    $("reloadTheme").onclick = () => chooseTheme();
    $("previewTheme").onclick = previewTheme;
    $("applyTheme").onclick = () => confirmTheme($("themeSelect").value);
    $("resetTheme").onclick = () => {
      const picker = $("themeSelect");
      const fallback = state.info.themes.find(t => t.id === "nocturne" && !t.custom);
      if (fallback) { picker.value = fallback.id; void confirmTheme(fallback.id); }
    };
    $("resetTheme").disabled = !themes.some(t => t.id === "nocturne" && !t.custom);
    $("generateTheme").onclick = () => state.info?.config?.agent?.command === ""
      ? showSettingsTab("agents") : generateTheme();
    updateThemeAgentUi();
  }

  function renderSettingsAbout() {
    const config = state.info?.config || {};
    const version = state.info?.version || "unknown";
    const build = state.info?.commit && state.info.commit !== "unknown" ? state.info.commit : "unknown";
    $("settingsPanel").innerHTML = `<div class="stack" id="aboutPanel">
      <article class="card flat settings-section" id="generalSettings">
        <div class="card-title settings-section-head"><h2>About Orqella</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
        ${runningSummary()}
        <details><summary>Technical information</summary><div class="row wrap small muted"><span>Origin <b class="mono">${esc(config.origin || location.origin)}</b></span><span>Daemon <b class="mono">${esc(version)}</b></span><span>Build <b class="mono">${esc(build)}</b></span></div></details>
        </div>
      </article>
    </div>`;
    $("developerHistory").onclick = () => openTask("activity");
  }

  function renderSettingsAdvanced() {
    const config = state.info?.config || {};
    $("settingsPanel").innerHTML = `<div class="stack" id="advancedPanel">
      <article class="card flat settings-section">
        <div class="card-title settings-section-head"><h2>Advanced</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
          <label class="row small"><input type="checkbox" id="auditToggle" ${config.audit?.enabled ? "checked" : ""}> Log Events</label>
          <p class="small muted">Record changes made on this hub. Open activity below to read the history.</p>
          ${state.info?.capabilities?.includes("shell.recovery") ? `<a class="button ghost" href="${esc(window.OrqellaClient?.documentUrl?.("/__orqella/recovery") ?? "/__orqella/recovery")}">Shells and recovery</a>` : ""}
        </div>
      </article>
      <div id="changeHistory"></div>
    </div>`;
    window.OrqellaHistory.mount({ container: $("changeHistory"), state, api, toast, render, defer: true });
    $("auditToggle").onchange = async (event) => {
      const toggle = event.target;
      toggle.disabled = true;
      try {
        const { setAudit } = await import("./admin.js");
        const result = await setAudit(global.OrqellaApi, toggle.checked);
        if (state.info?.config?.audit) state.info.config.audit.enabled = result.enabled;
        toast("Log events updated", result.enabled ? "Recording." : "Off.", "ok");
      } catch (error) {
        toggle.checked = !toggle.checked;
        toast("Could not update log events", error.message, "bad");
      } finally {
        toggle.disabled = false;
      }
    };
  }

  function renderSettingsGeneral() {
    const panel = $("settingsPanel");
    const disconnectTunnel = nativeDisconnect();
    const keepScreenOn = nativeKeepScreenOn();
    const backgroundKeepAlive = nativeBackgroundKeepAlive();
    const mobileSettings = (disconnectTunnel || keepScreenOn || backgroundKeepAlive)
      ? `<article class="card flat settings-section" id="mobileSettings"><div class="card-title settings-section-head"><h2>Mobile</h2><span class="small muted">This device</span></div><div class="settings-section-body">
        ${keepScreenOn ? `<label class="row small" style="margin:0 0 8px"><input type="checkbox" id="keepScreenOnToggle" ${keepScreenOn.get() ? "checked" : ""}> Keep screen on</label><p class="small muted" style="margin:0 0 14px">Prevents the screen from sleeping while Orqella is in the foreground. The system screen timeout is unchanged.</p>` : ""}
        ${backgroundKeepAlive ? `<label class="row small" style="margin:0 0 8px"><input type="checkbox" id="backgroundKeepAliveToggle" ${backgroundKeepAlive.get() ? "checked" : ""}> Keep connection alive in the background</label><p class="small muted" style="margin:0 0 14px">Optional when switching apps. Android shows an ongoing notification. iOS uses background location but does not record new places.</p>` : ""}
        ${typeof window.OrqellaClient?.switchHub === "function" ? `<button class="button ghost" id="switchHub">Switch hub</button>` : ""}
        ${typeof window.OrqellaClient?.openConnectionSettings === "function" ? `<button class="button ghost" id="connectionSettings">Connection settings</button>` : ""}
        ${disconnectTunnel ? `<p class="small muted" style="margin:0 0 10px">Disconnecting stops automatic reconnection. This device remembers your hub and keeps you signed in to Tailscale.</p><button class="button ghost" id="disconnectTunnel">Disconnect from hub</button>` : ""}
        </div></article>`
      : "";
    panel.innerHTML = `<div class="stack" id="generalPanel">
      <article class="card flat settings-section">
        <div class="card-title settings-section-head"><h2>General</h2><span class="small muted">This device</span></div>
        <div class="settings-section-body">
          <p>Choose a settings page from the navigation. Each page identifies the device or computer it changes.</p>
          <label class="form-label" for="startupMode">When opening Orqella</label>
          <select class="field" id="startupMode" style="max-width:360px">
            <option value="resume">Resume last workspace</option>
            <option value="home">Always open Home</option>
          </select>
          <p class="small muted" style="margin:6px 0 0">Saved for this device and hub. Shortcuts open their own destination; refreshing keeps the current view. Saved drafts are kept with either choice.</p>
          <p id="startupModeStatus" class="small muted" role="status" style="margin:6px 0 0"></p>
        </div>
      </article>
      ${mobileSettings}
    </div>`;
    const loadStartupMode = () => {
      try { return global.OrqellaStore?.loadStartupMode?.() === "home" ? "home" : "resume"; }
      catch { return "resume"; }
    };
    let savedStartupMode = loadStartupMode();
    const startupSelect = $("startupMode");
    const startupStatus = $("startupModeStatus");
    startupSelect.value = savedStartupMode;
    startupSelect.onchange = () => {
      const previous = savedStartupMode;
      const requested = startupSelect.value === "home" ? "home" : "resume";
      let saved = false;
      try {
        saved = global.OrqellaStore?.saveStartupMode?.(requested) === true;
      } catch {
        saved = false;
      }
      if (!saved) {
        startupSelect.value = previous;
        const message = "Could not save the startup preference. It was not changed.";
        if (startupStatus) startupStatus.textContent = message;
        toast("Startup preference not saved", message, "bad");
        return;
      }
      savedStartupMode = requested;
      if (startupStatus) startupStatus.textContent = "Startup preference saved for this client on this hub.";
      toast("Startup preference saved", requested === "home" ? "Always open Home" : "Resume last workspace", "ok");
    };
    $("switchHub")?.addEventListener("click", () => window.OrqellaClient.switchHub());
    $("connectionSettings")?.addEventListener("click", () => window.OrqellaClient.openConnectionSettings());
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
  }

  function renderSettingsComputers() {
    const config = state.info?.config || {};
    $("settingsPanel").innerHTML = `<div class="stack" id="computersPanel">
      <article class="card flat settings-section" id="machineSettings">
        <div class="card-title settings-section-head"><h2>Computers</h2><span class="small muted">Fleet · Each update applies to one machine</span></div>
        <div class="settings-section-body">
        <p class="small muted">${config.tailnet?.fleet === false ? "Automatic discovery is disabled on this hub." : "Enable Direct on each hub for automatic discovery over Tailscale. No pairing code is needed."}</p>
        <div class="peer-list" id="machineList"></div>
        <div id="daemonResults" class="small" role="status"></div>
        <button type="button" class="button ghost" id="refreshDaemonResults">Refresh update status</button>
        <details class="small" id="pairingPanel" style="margin-top:12px"><summary class="muted">Advanced: manual pairing</summary>
        <p>This hub’s machine ID: <bdi class="mono">${esc(config.machine_id || "Unavailable")}</bdi></p>
        <p class="small muted">For a route outside automatic discovery, such as a direct LAN URL, create a code on the target hub and enter it on the other hub.</p>
        <div class="row wrap" style="margin-top:8px"><button class="button ghost small-button" id="pairThisMachine">Create code on serving hub</button></div>
        <div class="small muted" id="pairCodeBox" style="margin-top:8px" hidden></div>
        <div class="row wrap" style="margin-top:8px"><input class="field" id="pairTargetUrl" placeholder="Target URL (http://host:9477)" autocomplete="off" spellcheck="false"><input class="field" id="pairCodeInput" placeholder="Pairing code" autocomplete="off" spellcheck="false"><select class="field" id="pairTransport" aria-label="Pair transport"><option value="direct">Direct</option><option value="tailnet">Tailnet</option></select><button class="button ghost small-button" id="pairConnect">Add machine</button></div>
        <div class="small muted" id="pairStatus" role="status" style="margin-top:6px" hidden></div>
        <div class="row wrap" style="margin-top:12px"><b>Paired devices</b><button class="button ghost small-button" id="refreshPairings">Refresh devices</button></div>
        <div class="peer-list" id="pairedDevices" aria-live="polite"></div>
        </details>
        </div>
      </article>
    </div>`;
    $("pairThisMachine").onclick = pairThisMachine;
    $("pairConnect").onclick = pairConnect;
    $("pairingPanel").ontoggle = event => {
      if (event.target.open) void refreshPairings();
    };
    $("refreshPairings").onclick = refreshPairings;
    renderMachineList();
  }

  function renderSettingsAccess() {
    const config = state.info?.config || {};
    $("settingsPanel").innerHTML = `<div class="stack" id="accessPanel">
      <article class="card flat settings-section" id="directSettings">
        <div class="card-title settings-section-head"><h2>Access &amp; devices</h2><span class="small muted">${hubScope()}</span></div>
        <div class="settings-section-body">
        <h3>Who can use this computer?</h3>
        <p class="small">Browser and Mobile · ${esc(tailnetAccessHint(config.tailnet))} The hub cannot list everyone allowed by network policy.</p>
        <p class="small">Fleet · ${config.tailnet?.fleet === false ? "Automatic discovery off" : config.tailnet?.fleet === true ? "Automatic discovery on" : "Discovery setting unknown"}. The browser allowlist does not restrict fleet access. Review network access separately.</p>
        <p class="small">Manual pairings have separate access. Revoking one does not block independent Tailscale access.</p>
        <button type="button" class="button ghost" id="reviewDevices">Review paired devices</button>
        <h3>Direct over Tailscale</h3>
        <p class="small muted">For phone or remote access, install and sign in to Tailscale on this hub, then enable Direct. ${tailnetAccessHint(config.tailnet)} For local browser access, run <code>orqella open</code> on the hub.</p>
        <div class="small" id="tailnetStatusLine" role="status">Checking…</div>
        <div class="small muted" id="tailnetHint" style="margin-top:4px"></div>
        <div id="serveAddress" hidden><button class="button ghost" id="copyServe">Copy dashboard address</button>
          <p class="small">Test on a second signed-in device. Open this address and verify the hub name and live readings. For full forwarded apps, use Connect with computers and apps you trust together.</p></div>
        <div class="row wrap" style="margin-top:8px"><button class="button ghost small-button" id="tailnetRefresh">Refresh</button><button class="button" id="tailnetToggle">Enable Direct</button><button class="button ghost small-button" id="tailnetRepair" hidden>Retry setup</button><button class="button ghost small-button" id="tailnetAdmin" hidden>Finish setup</button></div>
        <div class="small" id="tailnetError" role="alert" style="margin-top:6px;color:var(--red);overflow-wrap:anywhere" hidden></div>
        <div class="peer-list" id="tailnetPeerList"></div>
        </div>
      </article>
      <div id="rememberedApprovals"></div>
    </div>`;
    void global.OrqellaApprovals?.mount({ container: $("rememberedApprovals"), state, api });
    $("reviewDevices").onclick = () => {
      showSettingsTab("computers");
      $("pairingPanel").open = true;
      $("refreshPairings").focus();
      $("pairedDevices").scrollIntoView({ block: "center" });
    };
    $("tailnetRefresh").onclick = () => requestTailnetStatus();
    $("tailnetToggle").onclick = () => requestTailnetStatus(state.tailnetStatus?.enabled ? "disable" : "enable");
    $("tailnetRepair").onclick = () => requestTailnetStatus("enable");
    $("tailnetAdmin").onclick = openTailscaleAdmin;
    void requestTailnetStatus();
  }

  function renderSettingsBackups() {
    $("settingsPanel").innerHTML = `<div class="stack" id="backupsPanel">
      <article class="card flat settings-section" id="backupSettings">
        <div class="card-title settings-section-head"><h2>Backups</h2></div>
        <div class="settings-section-body">${recoverySummary(state.node)}</div>
      </article>
    </div>`;
  }

  function updatesBackControl(id) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button ghost settings-back-to-updates";
    button.id = id;
    button.dataset.backToUpdates = "";
    button.setAttribute("aria-label", "Back to Updates");
    button.textContent = "← Back to Updates";
    button.onclick = () => {
      showSettingsTab("updates");
      focusPage("updates");
    };
    return button;
  }

  function addFleetUpdatesBack() {
    const panel = $("settingsPanel");
    const stack = panel?.firstElementChild?.classList.contains("stack") ? panel.firstElementChild : panel;
    if (!stack || stack.querySelector("[data-back-to-updates]")) return;
    stack.prepend(updatesBackControl("fleetBackToUpdates"));
  }

  function renderSettingsUpdatesLanding() {
    $("settingsPanel").innerHTML = `<div class="stack" id="updatesLandingPanel">
      <div class="row wrap spread"><h2>Updates</h2><span class="small muted">${hubScope()} · Selected computer: ${esc(machineName(state.node))}</span></div>
      <article class="card flat settings-section" data-updates-action="computers">
        <div class="card-title settings-section-head"><div><h3>Computer updates</h3><p class="small muted">Per computer</p></div><button type="button" class="button ghost" id="updatesComputers" data-updates-open="computers">Review computer updates</button></div>
        <div class="settings-section-body">
          <p>Daemon and component reviews live on Computers for one selected computer at a time. Installing can restart Orqella and interrupt its apps and Terminal sessions; save work there first.</p>
        </div>
      </article>
      <article class="card flat settings-section" data-updates-action="interfaces">
        <div class="card-title settings-section-head"><div><h3>Interface updates</h3><p class="small muted">Serving hub</p></div><button type="button" class="button ghost" id="updatesInterfaces" data-updates-open="interfaces">Review interface updates</button></div>
        <div class="settings-section-body">
          <p>Interface updates replace the dashboard files served by this hub while the daemon keeps running. Reloading to use them can discard unsaved work in this tab; finish or copy drafts first.</p>
        </div>
      </article>
      <article class="card flat settings-section" data-updates-action="fleet">
        <div class="card-title settings-section-head"><div><h3>App fleet updates</h3><p class="small muted">Each target computer</p></div><button type="button" class="button ghost" id="updatesFleet" data-updates-open="fleet">Review fleet updates</button></div>
        <div class="settings-section-body">
          <p>App updates are reviewed on Fleet for each app and computer. Applying can restart an app or its background program and interrupt active work; customized code and source changes need individual review.</p>
        </div>
      </article>
    </div>`;
    const open = tab => {
      showSettingsTab(tab);
      focusPage(tab);
    };
    $("updatesComputers").onclick = () => open("computers");
    $("updatesInterfaces").onclick = () => open("interfaces");
    $("updatesFleet").onclick = () => open("fleet");
  }

  function renderSettingsUpdates() {
    $("settingsPanel").innerHTML = `<div class="stack" id="updatesPanel">
      <button type="button" class="button ghost settings-back-to-updates" id="interfacesBackToUpdates" data-back-to-updates aria-label="Back to Updates">← Back to Updates</button>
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
    </div>`;
    $("interfacesBackToUpdates").onclick = () => {
      showSettingsTab("updates");
      focusPage("updates");
    };
    fleet.bindShellSettings();
  }

  function renderSettingsCatalog() {
    const container = $("catalogView");
    if (!container) return;
    const identity = { hub: state.info?.config?.machine_id, node: state.node, machine: machineIdentity() };
    const existing = container.firstElementChild;
    if (existing) {
      if (existing.dataset.catalogHub === (identity.hub || "") &&
          existing.dataset.catalogNode === (identity.node || "") &&
          existing.dataset.catalogMachine === (identity.machine || "")) {
        const scope = existing.querySelector("[data-catalog-scope]");
        if (scope) scope.innerHTML = `Selected machine: <b>${esc(machineName(state.node))}</b>. Installs and builds run on this machine.`;
        return;
      }
      resetCatalogState();
    }
    container.innerHTML = `<div class="stack catalog-layout" id="catalogPanel" data-catalog-hub="${esc(identity.hub || "")}" data-catalog-node="${esc(identity.node || "")}" data-catalog-machine="${esc(identity.machine || "")}">
      <article class="card flat settings-section" id="moduleIndexSettings">
        <div class="card-title settings-section-head"><div><h2>Browse apps</h2><p class="small muted" style="margin:4px 0 0" data-catalog-scope>Selected machine: <b>${esc(machineName(state.node))}</b>. Installs and builds run on this machine.</p></div><div class="row wrap"><button class="button ghost small-button" type="button" id="moduleIndexRefresh">Refresh</button><button class="button small-button" id="newModule">Build</button></div></div>
        <div class="settings-section-body">
          <details class="module-install-advanced">
            <summary>Install from a URL or local path</summary>
            <div class="install-bar" style="padding:9px 0 0"><input class="field" id="installPath" aria-label="Git URL or path on the selected machine" placeholder="git URL or /path/to/module"><input class="field install-branch" id="installBranch" aria-label="Git branch (optional)" placeholder="branch (optional)"><button class="button ghost" id="installButton">Install</button></div>
          </details>
          ${state.node === "local" ? `<details class="module-import">
            <summary>Import a signed ZIP on this hub</summary>
            <p class="small muted">Only trusted signatures are accepted. Imports add code without permissions or data and cannot replace installed modules.</p>
            <div class="row wrap"><input class="field" type="file" accept=".zip,application/zip" id="moduleZip" aria-label="Signed module ZIP"><button type="button" class="button ghost" id="importModule" disabled>Import code</button></div>
          </details>` : ""}
          <div id="indexSources" hidden>
            <div class="install-bar">
              <label for="indexPicker">Module index</label>
              <select class="field" id="indexPicker"></select>
              <button class="button ghost small-button" type="button" id="indexRemove" hidden>Remove index</button>
            </div>
            <details class="module-install-advanced">
              <summary>Add another index</summary>
              <p class="small muted">Choose a Git repository with index.json at the root of its default branch, or an HTTPS endpoint serving the same JSON. Only add sources you trust.</p>
              <form class="install-bar" id="indexAdd">
                <select class="field install-branch" aria-label="Index type" id="indexKind"><option value="https">HTTPS endpoint</option><option value="git">Git repository</option></select>
                <input class="field" type="url" id="indexAddress" aria-label="Index URL" required pattern="https://.+" autocomplete="off" placeholder="https://example.org/modules/index.json">
                <button class="button" type="submit">Add index</button>
              </form>
            </details>
            <div class="small muted" role="status" id="indexEditStatus"></div>
          </div>
          <p class="small muted" id="indexHint"></p>
          <div class="module-index-toolbar"><input type="search" class="field" id="moduleSearch" aria-label="Search modules" placeholder="Search modules" autocomplete="off"><button id="allResults" class="button ghost" hidden>See all results</button><span class="small muted" id="moduleIndexStatus" role="status">Loading…</span></div>
          <div class="module-index-list" id="moduleIndexList"><p class="small muted" style="padding:12px">Loading module index…</p></div>
        </div>
      </article>
    </div>`;
    $("newModule").onclick = () => selectView("build");
    $("moduleIndexRefresh").onclick = () => void loadModuleIndex();
    $("moduleSearch").oninput = () => {
      $("moduleSearch").dataset.starter = "";
      renderModuleIndex();
    };
    $("allResults").onclick = () => {
      $("moduleSearch").oninput();
      $("moduleSearch").focus();
    };
    void setupIndexSources();
    const zip = $("moduleZip"), importButton = $("importModule");
    if (zip) {
      zip.onchange = () => { importButton.disabled = !zip.files.length; };
      importButton.onclick = async () => {
        const file = zip.files[0];
        if (!file || state.node !== "local") return;
        if (!file.size || file.size > 64 * 1024 * 1024) return toast("Choose a nonempty ZIP up to 64 MiB", file.name, "bad");
        if (!confirm(`Import code from ${file.name} on ${machineName("local")} (local)? No permissions or data will be imported.`)) return;
        zip.disabled = importButton.disabled = true;
        try {
          const admin = await management("local");
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (!zip.isConnected || state.node !== "local") return;
          const result = await admin.importZip(bytes);
          fleet.invalidate();
          toast("Module imported on this hub", result.module.name, "ok");
          if (zip.isConnected && state.node === "local") await refreshAfterInstall(result);
        } catch (error) { toast("Check module import", error.message, "bad"); }
        finally { zip.disabled = importButton.disabled = false; }
      };
    }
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
      frame.setAttribute("sandbox", moduleFrameSandbox(module));
      frame.src = moduleFrameSrc(module, "settings", "/", nonce);
      state.settingsFrames.set(moduleId, frame);
    });
  }

  async function saveBuildAgent(changes, original = state.info.config.agent) {
    if (!state.info.platform?.features?.includes("config.agent.checked")) {
      throw new Error("Update this hub before editing Build settings.");
    }
    const admin = await import("./admin.js");
    const result = await admin.saveBuildAgent(global.OrqellaApi, original, changes);
    state.info.config.agent = result.agent;
    state.info.agent_available = result.agent_available;
    return result;
  }

  async function installOpenCode() {
    const admin = await import("./admin.js");
    return admin.installOpenCode(global.OrqellaApi);
  }

  function renderSettingsAgents(panel = $("settingsPanel")) {
    if (!panel) return;
    const config = state.info?.config || {};
    let agent = config.agent || {};
    const agentViewer = agent.viewer || {};
    const resolvedViewer = agent.resolved_viewer || {};
    let agentPresets = config.agent_presets || [];
    const agentEnv = Object.entries(agent.env || {}).map(([key, value]) => `${key}=${value}`).join("\n");
    const agentPreset = agentPresets.find((item) => item.id === (agent.preset || "custom"));
    const harness = agentHarnessModule();
    const hubSelected = state.node === "local";
    const workspaceStatus = !harness
      ? "Not installed"
      : !harness.enabled
        ? "Disabled"
        : harness.sidecar?.state === "running"
          ? "Running"
          : "Stopped";
    const workspaceChip = harness && harness.enabled && harness.sidecar?.state === "running" ? "ok" : "warn";
    const pendingPermissions = harness?.pending_permissions?.length || 0;

    panel.innerHTML = `<div class="stack" id="agentsPanel">
      <div class="row wrap spread"><h2>Agents</h2><span class="small muted">${hubScope()}</span></div>
      <article class="card" id="buildSettings">
        <div class="row wrap spread"><h3>Defaults</h3></div>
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
        <button class="button ghost small-button" type="button" id="usePresetArgs" hidden>Replace saved arguments with preset arguments</button>
        <label class="form-label" style="display:block;margin:12px 0 5px">Environment — KEY=VALUE per line</label>
        <textarea class="field" id="agentEnv" rows="4" spellcheck="false" placeholder="ANTHROPIC_BASE_URL=http://127.0.0.1:8080&#10;ANTHROPIC_AUTH_TOKEN=${"${"}ANTHROPIC_AUTH_TOKEN}">${esc(agentEnv)}</textarea>
        <p id="agentCredentialHint" class="small muted" hidden>Switching programs requires replacing or removing hidden arguments and environment values. Delete the entire flag and its value to remove a credential.</p>
        <p class="small muted" id="agentPresetHint" style="margin-top:7px">${esc(agentPreset?.hint || "The command receives the prompt as its final argument.")}</p>
        <details class="agent-advanced" style="margin-top:12px">
          <summary class="small muted" style="cursor:pointer">Advanced: conversation viewer</summary>
          <p class="small muted" style="margin:8px 0 10px">Conversations open in the Agent Harness workspace by default. Override only if you use another viewer. Use <span class="mono">{session}</span> and <span class="mono">{root}</span> in the path or URL.</p>
          <div class="form-grid">
            <div><label class="form-label" for="agentViewerKind">Open conversations in</label><select class="field" id="agentViewerKind">${[["", "Automatic"], ["none", "No viewer"], ["module", "Module"], ["app", "App"], ["url", "External URL"]].map(([value, label]) => `<option value="${value}" ${agentViewer.kind === value ? "selected" : ""}>${label}</option>`).join("")}</select></div>
            <div><label class="form-label" for="agentViewerTitle">Viewer title</label><input class="field" id="agentViewerTitle" value="${esc(agentViewer.title || "")}" autocomplete="off"></div>
            <div><label class="form-label">Viewer module</label><input class="field" id="agentViewerModule" value="${esc(agentViewer.module || "")}" placeholder="${esc(resolvedViewer.module || "agent-harness")}" autocomplete="off"></div>
            <div><label class="form-label">Viewer mount</label><input class="field" id="agentViewerMount" value="${esc(agentViewer.mount || "")}" placeholder="${esc(resolvedViewer.mount || "opencode")}" autocomplete="off"></div>
            <div><label class="form-label">Viewer path</label><input class="field" id="agentViewerPath" value="${esc(agentViewer.path || "")}" placeholder="${esc(resolvedViewer.path || "/?session={session}")}" autocomplete="off"></div>
            <div><label class="form-label">External viewer URL</label><input class="field" id="agentViewerUrl" value="${esc(agentViewer.url || "")}" placeholder="https://example.com/conversation/{session}" autocomplete="off"></div>
          </div>
          <p class="small muted" style="margin-top:7px">Build tracks progress here on this machine. Choose “Open conversation automatically” in Build to follow the agent in its viewer. A timeout of <span class="mono">0</span> allows long builds; a positive value stops the process and can leave a service-backed session running.</p>
          <p class="small muted">For custom endpoints, set the variables the selected CLI expects. Claude Code uses <span class="mono">ANTHROPIC_BASE_URL</span> / <span class="mono">ANTHROPIC_AUTH_TOKEN</span>; Codex can use its provider config or <span class="mono">--oss --local-provider</span>; OpenCode uses its provider config.</p>
        </details>
        <div class="row wrap" style="margin-top:14px"><button class="button" id="saveAgent">Save agent</button><button class="button ghost" id="reloadAgent">Reload saved settings</button><span class="small muted" id="agentSaveStatus" role="status"></span></div>
        <div class="row wrap" style="margin-top:16px"><button class="button ghost small-button" type="button" id="installOpencode">Install OpenCode</button><span class="small muted">Starts its local service and tries to select a free model on a new install. No workspace required.</span></div>
      </article>

      <article class="card">
        <div class="row wrap spread"><h3>Workspace</h3><span class="chip ${workspaceChip}">${esc(workspaceStatus)}</span></div>
        <p class="small muted" style="margin:8px 0 12px">Agent Harness is an optional app for conversations, approvals and transcripts. Its default agent is separate from Build.</p>
        <div class="row wrap">
          ${harness ? `<button class="button ghost small-button" type="button" data-open-workspace ${harness.enabled && harness.has_page ? "" : "disabled"}>Open workspace</button><button class="button ghost small-button" type="button" data-open-module-details>Conversation settings</button>` : `<button class="button ghost small-button" type="button" data-open-install>Find Agent Harness</button>`}
          ${hubSelected && pendingPermissions ? `<button class="button small-button" type="button" data-review-agent-permissions>Review permissions</button>` : ""}
        </div>
        <p class="small muted" style="margin-top:12px">Conversation settings are owned by Agent Harness in Apps. Open that editor to manage its registry and defaults.</p>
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

    const build = $("buildSettings");
    const credentialHint = () => {
      const switching = $("agentCommand").value.trim() !== agent.command ||
        ($("agentPreset").value || agent.preset) !== agent.preset;
      $("agentCredentialHint").hidden = !switching ||
        !(agent.args?.some(arg => arg.includes("[redacted]")) || Object.keys(agent.env || {}).length);
    };
    $("agentCommand").oninput = credentialHint;
    $("usePresetArgs").onclick = () => {
      const preset = agentPresets.find(item => item.id === $("agentPreset").value);
      $("agentArgs").value = (preset?.args || []).join("\n");
      $("usePresetArgs").hidden = true;
    };
    $("agentPreset").onchange = (event) => {
      const selected = agentPresets.find((item) => item.id === event.target.value);
      $("usePresetArgs").hidden = true;
      if (selected && selected.id !== "custom") {
        $("agentCommand").value = selected.command || "";
        if ($("agentArgs").value.includes("[redacted]")) $("usePresetArgs").hidden = false;
        else $("agentArgs").value = (selected.args || []).join("\n");
      }
      credentialHint();
      $("agentPresetHint").textContent = selected?.hint || "The command receives the prompt as its final argument.";
    };
    const saveAgent = $("saveAgent");
    const agentStatus = $("agentSaveStatus");
    const agentCurrent = $("agentCurrent");
    if (!state.info.platform?.features?.includes("config.agent.checked") || !agent.revision) {
      saveAgent.disabled = true;
      agentStatus.textContent = "Update this hub before editing Build settings.";
    }
    function values() {
      return Object.fromEntries([...build.querySelectorAll("input, select, textarea")].map(field => [field.id, field.value]));
    }
    let displayed = values();
    build.settingsDirty = () => Object.entries(values()).some(([key, value]) => value !== displayed[key]);
    $("reloadAgent").onclick = async () => {
      const draft = values();
      if (Object.keys(draft).some(key => draft[key] !== displayed[key]) &&
          !confirm("Discard this Build-agent draft and reload the hub’s saved settings?")) return;
      build.inert = true;
      agentStatus.textContent = "Reading saved settings…";
      try {
        const info = await api("/api/v1/info");
        if (!panel.isConnected) return;
        state.info = info;
        renderSettingsAgents(panel);
      } catch (error) {
        agentStatus.textContent = error.message;
      } finally {
        build.inert = false;
      }
    };
    saveAgent.onclick = async () => {
      const draft = values();
      const changes = {};
      if (draft.agentEnv !== displayed.agentEnv) {
        changes.env = Object.create(null);
        for (const line of draft.agentEnv.split("\n")) {
          if (!line.trim()) continue;
          const index = line.indexOf("=");
          const key = line.slice(0, index).trim();
          if (index <= 0 || !key || Object.hasOwn(changes.env, key)) {
            agentStatus.textContent = "Use KEY=VALUE once per environment name.";
            return;
          }
          changes.env[key] = line.slice(index + 1);
        }
      }
      if (draft.agentArgs !== displayed.agentArgs) changes.args = draft.agentArgs ? draft.agentArgs.split("\n") : [];
      if (draft.agentPreset !== displayed.agentPreset) changes.preset = draft.agentPreset;
      if (draft.agentCommand !== displayed.agentCommand) changes.command = draft.agentCommand.trim();
      const timeout = Number(draft.agentTimeout);
      if (!draft.agentTimeout || !Number.isInteger(timeout) || timeout < 0 || timeout > 86400) {
        agentStatus.textContent = "Enter a whole number of seconds from 0 (no timeout) to 86400.";
        return;
      }
      if (draft.agentTimeout !== displayed.agentTimeout) changes.timeout_secs = timeout;
      for (const key of ["Kind", "Module", "Mount", "Path", "Url", "Title"]) {
        const id = `agentViewer${key}`;
        if (draft[id] !== displayed[id]) (changes.viewer ??= {})[key.toLowerCase()] = draft[id].trim();
      }
      saveAgent.disabled = true;
      build.inert = true;
      agentStatus.textContent = "Saving…";
      let stale = false;
      try {
        const result = await saveBuildAgent(changes, agent);
        if (!build.isConnected) return;
        agent = result.agent;
        $("agentArgs").value = (agent.args || []).join("\n");
        $("agentEnv").value = Object.entries(agent.env || {}).map(([key, value]) => `${key}=${value}`).join("\n");
        $("agentCommand").value = agent.command;
        $("agentPreset").value = agent.preset;
        $("usePresetArgs").hidden = true;
        credentialHint();
        displayed = values();
        const savedPreset = agentPresets.find((item) => item.id === result.agent.preset);
        agentCurrent.textContent = savedPreset?.name || result.agent.preset;
        agentStatus.textContent = result.agent_available === false ? "Saved. Command not found on the hub. Install it or enter its full path." : "Saved";
        saveAgent.textContent = "Save agent";
        toast("Agent updated", result.agent.preset, "ok");
      } catch (error) {
        agentStatus.textContent = error.message;
        stale = error.status === 409;
        saveAgent.textContent = stale ? "Refresh required" : "Retry save";
        toast("Could not update agent", error.message, "bad");
      } finally {
        build.inert = false;
        saveAgent.disabled = stale;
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
          try {
            state.info = await api("/api/v1/info");
            if (installOpencode.isConnected) {
              // Preserve unsaved settings inside the module document.
              agentPresets = state.info.config.agent_presets || [];
              for (const option of $("agentPreset").options) {
                const preset = agentPresets.find(item => item.id === option.value);
                if (preset) option.textContent = preset.name + (preset.detected ? " · detected" : "");
              }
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

    if (harness) {
      if (hubSelected) panel.querySelectorAll("[data-open-workspace]").forEach((button) => button.onclick = () => selectModule(harness.id));
      if (hubSelected) panel.querySelectorAll("[data-open-module-details]").forEach((button) => button.onclick = () => {
        state.settingsModule = harness.id;
        showSettingsTab("modules");
      });
      panel.querySelectorAll("[data-review-agent-permissions]").forEach((button) => button.onclick = () => openPermissions(harness.id));
    }
    if (hubSelected) panel.querySelectorAll("[data-open-install]").forEach((button) => button.onclick = () => openModuleIndex("Agent Harness"));
  }

  const machineReviews = new WeakMap();
  const receiptKey = "orqella.daemon.results.v1";
  let receiptStore;
  const receipts = new Map();
  const pendingUpdates = new Set();

  function renderReceipts() {
    const root = $("daemonResults");
    if (!root) return;
    root.replaceChildren();
    for (const row of receipts.values()) {
      const line = document.createElement("p");
      line.textContent = `${machineName(row.node)} (${row.machine}) · v${row.latest} · ${row.message}`;
      root.append(line);
    }
  }

  function recordUpdate(review, message, store) {
    if (store !== receiptStore || store !== global.OrqellaStore.tab()) return;
    const { node, machine, latest, sha256 } = review;
    receipts.set(node, { node, machine, latest, sha256, review: review.review, message });
    try { store.setItem(receiptKey, JSON.stringify([...receipts.values()])); } catch {}
    renderReceipts();
  }

  // Read only. A saved receipt cannot authorize another submission.
  async function refreshDaemonResults() {
    const store = receiptStore;
    const previous = [...receipts.values()];
    if (!previous.length) return;
    try {
      const client = await global.OrqellaApi.updates("daemon", state.info);
      const [local, peers] = await Promise.all([
        receipts.has("local") ? client.status().catch(() => null) : null,
        previous.some(r => r.node !== "local") ? client.peers().catch(() => []) : [],
      ]);
      for (const row of previous) {
        if (receipts.get(row.node) !== row) continue;
        const value = row.node === "local" ? local : peers.find(p => p.id === row.node && p.ok)?.status;
        if (!value || value.review !== row.review || (value.machine_id && value.machine_id !== row.machine)) continue;
        const exact = value.version === row.latest && value.sha256 === row.sha256;
        let message;
        if (value.status === "succeeded" && exact) message = value.running_version === row.latest && value.machine_id === row.machine
          ? "Running the new version. Open your app to check readiness."
          : "Update completed. Check the running version and app before continuing.";
        if (value.status === "failed") message = "Update failed. Check the destination log.";
        if (value.status === "pending_restart" && exact) message = "Installed · restart required.";
        if (value.status === "running") message = ({
          downloading: "Downloading…", downloaded: "Downloaded · verifying and unpacking…",
          installing: "Installing…", installed: "Installed · checking restart…",
        })[value.phase] || "Update in progress…";
        if (message) recordUpdate(row, message, store);
      }
    } catch { /* Retain the last confirmation when the hub is unavailable. */ }
  }

  function machineName(nodeId, nodes = state.nodes) {
    const node = nodes?.find((candidate) => candidate.id === nodeId);
    if (node && nodes.some(n => n.id !== node.id && n.name === node.name)) return `${node.name} (${node.machine_id || node.id})`;
    return node?.name || (nodeId === "local" ? "this machine" : nodeId);
  }

  function setMachineButton(button, label, { disabled = false, ghost = true, phase = "idle" } = {}) {
    if (!button) return;
    button.dataset.phase = phase;
    // machineAction ignores activation while busy. Keep focus on this machine
    // when its check becomes an update offer, unless the user moves away.
    button.setAttribute("aria-disabled", String(disabled));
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
      const paused = !online && !node.active_transport && node.transports?.includes("tailnet");
      const meta = paused && node.error ? node.error : `${transport}${checked ? ` · checked ${checked}` : ""}`;
      const status = online ? "online" : node.access_denied ? "access denied" : paused ? "paused" : "offline";
      return `<article class="peer-card machine-row" data-machine="${esc(node.id)}"><div class="peer-main"><b>${esc(machineName(node.id))}</b><small>${esc(meta)}</small></div><div class="machine-actions"><span class="chip ${online ? "ok" : "bad"}">${status}</span><button class="button ghost small-button" data-machine-action="${esc(node.id)}" ${online && !pendingUpdates.has(node.id) ? "" : "disabled"}>Check for updates</button></div></article>`;
    }).join("");
    list.querySelectorAll("[data-machine-action]").forEach((button) => {
      button.onclick = () => machineAction(button.dataset.machineAction, button);
    });
    const store = global.OrqellaStore.tab();
    if (receiptStore !== store) {
      receiptStore = store;
      receipts.clear();
      try {
        for (const row of JSON.parse(store.getItem(receiptKey) || "[]")) {
          if (row?.node && row.machine && row.latest && row.review && row.sha256 && typeof row.message === "string") receipts.set(row.node, row);
        }
      } catch {}
    }
    $("refreshDaemonResults").onclick = refreshDaemonResults;
    renderReceipts();
    void refreshDaemonResults();
  }

  async function reloadMachines() {
    state.nodes = await global.OrqellaApi.nodes();
    renderMachineList();
  }

  let pairingRead = 0;
  async function refreshPairings() {
    const list = $("pairedDevices");
    const refresh = $("refreshPairings");
    if (!list || !refresh) return;
    // A claim or revocation can finish while the panel's first read is pending.
    const request = ++pairingRead;
    refresh.disabled = true;
    list.textContent = "Checking devices…";
    try {
      const { pairedDevices, revokePairing } = await import("./admin.js");
      const inventory = await pairedDevices(global.OrqellaApi);
      const devices = inventory.filter(d => !d.revoked);
      if (!list.isConnected || request !== pairingRead) return;
      list.textContent = devices.length ? "" : "No active pairings on this hub.";
      const revoked = inventory.filter(d => d.revoked);
      if (revoked.length) {
        const previous = document.createElement("p");
        previous.textContent = `Revoked: ${revoked.map(d => d.name || d.machine_id).join(", ")}`;
        list.append(previous);
      }
      for (const device of devices) {
        const row = document.createElement("article");
        row.className = "peer-card machine-row";
        const title = device.name || device.machine_id;
        row.innerHTML = `<div class="peer-main"><b>${esc(title)}${device.current ? " (this device)" : ""}</b>
          <small>${esc(device.kind)} · ${esc(device.transport)} · ${esc(device.machine_id)}</small>
          <small>${device.revocation_pending ? "Revocation pending" : device.current ? "Connected" : "Paired"} · Last seen: ${esc(device.last_seen_at || "unknown")}</small></div>
          <button class="button ghost small-button">Revoke pairing</button>`;
        const revoke = row.querySelector("button");
        if (device.revocation_pending) {
          const warning = document.createElement("p");
          warning.setAttribute("role", "alert");
          warning.textContent = device.revocation_pending === "cleanup"
            ? "Access blocked. Fix storage on this hub and retry to finish removal."
            : "Access blocked in memory only. Restarting may restore access. Fix storage on this hub and retry before restarting.";
          row.querySelector(".peer-main").append(warning);
          revoke.textContent = "Retry revocation";
        }
        if (!device.revision || !state.info.platform?.features?.includes("pairing.disconnect")) {
          revoke.disabled = true;
          revoke.textContent = "Update hub to revoke";
        }
        revoke.onclick = async () => {
          if (!confirm(`Revoke ${title} (${device.machine_id}) on ${machineName("local")}?${device.current ? " This signs you out." : ""} This closes connections and removes the saved pairing route on this hub. Independent Tailscale access is unaffected.`)) return;
          revoke.disabled = true;
          try {
            await revokePairing(global.OrqellaApi, state.info, device);
          } catch (error) {
            toast("Could not confirm revocation", `${error.message} Refresh devices to review.`, "bad");
            if (list.isConnected) void refreshPairings();
            return;
          }
          if (device.current) return location.reload();
          toast("Pairing revoked", title, "ok");
          void refreshPairings();
          try { await reloadMachines(); }
          catch (error) { toast("Could not refresh machines", error.message, "bad"); }
        };
        list.append(row);
      }
    } catch (error) {
      if (request === pairingRead) list.textContent = `Could not check devices. ${error.message}`;
    } finally {
      if (request === pairingRead) refresh.disabled = false;
    }
  }

  async function pairThisMachine(event) {
    const button = event.currentTarget;
    const box = $("pairCodeBox");
    button.disabled = true;
    button.textContent = "Creating code…";
    try {
      const { startPairing } = await import("./admin.js");
      const result = await startPairing(global.OrqellaApi);
      if (box) {
        box.hidden = false;
        box.textContent = `Code ${result.code} · expires in ${Math.round(result.expires_in_secs / 60)} min. On the other hub, enter this code and a URL it can reach for ${machineName("local")}.`;
        clearTimeout(pairExpiry);
        pairExpiry = setTimeout(() => { box.textContent = "Code expired. Create a new code to pair."; }, result.expires_in_secs * 1000);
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
    const input = $("pairCodeInput");
    const code = input.value.trim();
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
      const { connectPairing } = await import("./admin.js");
      const target = await connectPairing(global.OrqellaApi, { code, target_url: targetUrl, transport });
      if (status) status.textContent = `Added ${target.name || target.machine_id}.`;
      if (input.value.trim() === code) input.value = "";
      void refreshPairings();
      try {
        await reloadMachines();
        toast("Machine paired", "The machine is available in the selector.", "ok");
      } catch (error) {
        toast("Machine paired, but the list could not refresh", error.message, "bad");
      }
    } catch (error) {
      // Only local validation proves the code never left the form. A hub
      // can accept it even when saving the route here fails.
      if (error.code === "field" && !error.status) {
        status.textContent = error.message;
        return;
      }
      if (input.value.trim() === code) input.value = "";
      const reason = error.status === 410 ? "The code expired or was already used. "
        : error.status === 429 ? "Wait a minute before trying again. "
        : error.status === 409 && transport === "tailnet" ? "Check Direct and the Tailscale address on both hubs. "
        : "";
      status.textContent = `Pairing not confirmed. ${reason}Refresh Paired devices on both hubs and compare machine IDs. If only one hub lists the other, revoke that incomplete pairing there. Use a fresh code to pair again.`;
      toast("Pairing not confirmed", "Check Paired devices on both hubs before trying again.", "bad");
      void refreshPairings();
    } finally {
      button.disabled = false;
      button.textContent = "Add machine";
    }
  }


  let pairExpiry;
  let tailnetBusy = "";
  let tailnetError = "";
  const forwardingHint = "Manual or shared Serve routes may still expose this hub. Remove forwarding in Tailscale to stop access.";

  async function requestTailnetStatus(action = "refresh") {
    if (tailnetBusy) return renderTailnetStatus();
    const disabling = action === "disable";
    if (disabling && !confirm(`Disable Direct on the serving hub? Remote clients may disconnect. ${forwardingHint}`)) return;
    tailnetBusy = action;
    tailnetError = "";
    renderTailnetStatus();
    try {
      const { directStatus } = await import("./admin.js");
      const status = await directStatus(global.OrqellaApi, action);
      state.tailnetStatus = status;
      if (action === "refresh") return;
      if (disabling && !status.enabled && !status.serve_configured && !status.error) {
        toast("Direct disabled", forwardingHint, "ok");
      } else if (!disabling && status.serving) {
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
    const serving = status.serving;
    const missing = Boolean(status.enabled && status.installed === false);
    const needsHttps = status.running && status.https_enabled === false;
    hint.textContent = "";
    $("serveAddress").hidden = true;
    if (tailnetBusy) {
      line.textContent = { refresh: "Checking…", enable: "Configuring Direct…", disable: "Disabling Direct…" }[tailnetBusy];
    } else if (!known) {
      line.textContent = "Direct status unavailable";
      hint.textContent = "Refresh to check the hub again.";
    } else if (!status.enabled) {
      line.textContent = "Off";
      if (state.info?.config?.tailnet?.auto_serve === false) hint.textContent = forwardingHint;
    } else if (missing || !status.running) {
      line.textContent = missing ? "Tailscale not installed" : "Tailscale is not connected";
      hint.textContent = `${missing ? "Install Tailscale and sign in" : "Connect Tailscale"} on the serving hub, then retry setup.`;
    } else if (serving && !tailnetError) {
      line.textContent = "Serving this dashboard on your tailnet";
      hint.textContent = status.serve_url || status.dns_name || "";
      try {
        const url = new URL(status.serve_url || `https://${status.dns_name || ""}`);
        if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) {
          if (status.serve_port) url.port = String(status.serve_port);
          hint.textContent = url.origin;
          $("serveAddress").hidden = false;
          $("copyServe").onclick = async () => {
            try { await navigator.clipboard.writeText(url.origin); toast("Dashboard address copied", url.origin, "ok"); }
            catch { toast("Copy this dashboard address", url.origin, "warn"); }
          };
        }
      } catch { /* Keep the raw status available for diagnosis. */ }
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
    const protocol = (peer) => peer.hybrid_handshake === true ? " · Hybrid PQ WireGuard"
      : peer.hybrid_handshake === false ? " · Classical WireGuard" : "";
    list.innerHTML = peers.map((peer) =>
      `<article class="peer-card machine-row"><div class="peer-main"><b>${esc(peer.hostname || peer.dns_name || peer.node_id)}</b><small>${esc(peer.dns_name || peer.node_id)}${protocol(peer)}</small></div><div class="machine-actions"><span class="chip ${peer.online ? "ok" : "bad"}">${peer.online ? "online" : "offline"}</span>${peer.fleet ? `<span class="chip ok">Orqella</span>` : ""}${peer.paired ? `<span class="chip ok">Manual route</span>` : ""}</div></article>`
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

  async function checkMachine(nodeId, button) {
    machineReviews.delete(button);
    setMachineButton(button, "Checking…", { disabled: true, phase: "checking" });
    try {
      const client = await global.OrqellaApi.updates("daemon", state.info);
      const review = await client.check(nodeId);
      if (!button.isConnected) return;
      if (review.available) {
        machineReviews.set(button, { client, review });
        setMachineButton(button, "Update", { ghost: false, phase: "update" });
        toast("Daemon update available", `${machineName(nodeId)} · v${review.latest}`, "ok");
      } else {
        resetMachineButton(button);
        if (review.reason === "pending_restart") manualRestart(nodeId);
        else toast("Up to date", machineName(nodeId), "ok");
      }
    } catch (error) {
      resetMachineButton(button);
      toast("Could not check for updates", `${machineName(nodeId)}: ${error.message}`, "bad");
    }
  }

  function manualRestart(nodeId) {
    toast("Restart required", `Restart the daemon on ${machineName(nodeId)}, then run orqella update apply to confirm.`, "warn");
  }

  async function updateMachine(nodeId, button) {
    if (pendingUpdates.has(nodeId)) return;
    const checked = machineReviews.get(button);
    if (!checked || checked.review.node !== nodeId) return checkMachine(nodeId, button);
    const { client, review } = checked;
    const name = machineName(nodeId);
    if (global.OrqellaBuild?.hasDrafts()) return toast("Update deferred", "Copy or clear unsent Build drafts first.", "warn");
    if (!window.confirm(`Update the daemon on ${name} (${review.machine}) and restart Orqella?\n\n` +
        `Restarting ${name} ends its Terminal sessions and interrupts apps. Live activity counts are unavailable. Save work first or cancel to update later.\n\n` +
        `v${review.current} → v${review.latest}\n${review.repository} · ${review.asset}\nSigned SHA-256: ${review.sha256}`)) return;
    machineReviews.delete(button);
    const store = receiptStore;
    const report = message => recordUpdate(review, message, store);
    pendingUpdates.add(nodeId);
    report("Delivery unknown · check status before retrying.");
    setMachineButton(button, "Updating…", { disabled: true, phase: "updating" });
    try {
      const result = await client.apply(review);
      if (result.action !== "accepted" && result.action !== "unconfirmed") {
        report("Update declined or failed. Check again before retrying.");
        toast("Could not update", `${name}: ${result.error || (result.reason === "review_changed" ? "Release changed. Check again." : result.reason)}`, "bad");
        return;
      }
      if (result.action === "accepted") {
        report("Accepted · checking progress. Refresh status after reconnecting.");
        toast("Update queued", name, "ok");
      }
      else toast("Checking update status", result.error, "warn");
      const status = await client.wait(review, { onReconnect: () =>
        setMachineButton(button, "Reconnecting…", { disabled: true, phase: "updating" }) });
      if (status.status === "pending_restart") {
        report("Installed · restart required.");
        return manualRestart(nodeId);
      }
      if (status.status === "failed") {
        report("Update failed. Check the destination log.");
        return toast("Update failed", `${name}: ${status.error}`, "bad");
      }
      report("Update completed. Check the running version and app before continuing.");
      void refreshDaemonResults();
      toast("Update finished", `${name} · v${status.version}. Check app status after reconnecting.`, "ok");
      if (nodeId === "local") setTimeout(() => {
        if (global.OrqellaBuild?.hasDrafts()) return toast("Reload deferred", "Save your Build drafts before reloading.", "warn");
        location.reload();
      }, 1800);
    } catch (error) {
      report("Outcome unknown · check status before retrying.");
      toast("Could not confirm the update", `${name}: ${error.message}`, "bad");
    } finally {
      pendingUpdates.delete(nodeId);
      resetMachineButton(button);
      if (!button.isConnected) renderMachineList();
    }
  }

  function renderSettingsModule(id, root = $("settingsPanel")) {
    global.OrqellaRemembered?.abortReads?.("settings");
    const owner = state.node;
    const panel = root;
    const module = selectedModules().find((entry) => entry.id === id);
    const previous = panel.settingsSnapshot;
    if (previous) {
      const same = module && previous.source === module.source &&
        JSON.stringify(previous.config_schema) === JSON.stringify(module.config_schema) &&
        (sameModuleDocument(previous, module) || (!previous.enabled && !module.enabled &&
          previous.version === module.version && previous.instance_id === module.instance_id));
      const revision = panel.querySelector("[data-config-form]")?.dataset.configRevision || previous.config_revision;
      if (same && revision === module.config_revision && panel.dataset.stale !== "true") {
        refreshAccess(module);
        panel.querySelector("[data-remembered-detail]")?.__orqellaRememberedRefresh?.();
        return;
      }
      if (!same) global.OrqellaFrames.releaseFrame("settings", id);
      panel.dataset.stale = "true";
      let notice = panel.querySelector("[data-settings-changed]");
      if (!notice) {
        notice = document.createElement("aside");
        notice.dataset.settingsChanged = "";
        notice.className = "card stack-sm";
        notice.setAttribute("role", "status");
        panel.prepend(notice);
      }
      notice.textContent = module
        ? "This app or its saved settings changed. Your draft is kept below. Reload to edit the current installation."
        : "This app is no longer installed. Your draft is kept below for copying.";
      for (const button of panel.querySelectorAll("button")) button.disabled = true;
      for (const link of panel.querySelectorAll("a")) link.removeAttribute("href");
      if (module) {
        const reload = document.createElement("button");
        reload.className = "button ghost";
        reload.textContent = "Reload app settings";
        reload.onclick = () => {
          if (!confirm(`Reload ${module.name} settings on ${machineName(owner)}? Unsaved work in this app’s settings will be lost.`)) return;
          global.OrqellaFrames.releaseFrame("settings", id);
          state.settingsFrames.delete(id);
          delete panel.settingsSnapshot;
          delete panel.dataset.stale;
          renderSettingsModule(id, panel);
          global.OrqellaFrames.updateSettingsVisibility();
        };
        notice.append(reload);
      }
      return;
    }
    if (!module) {
      state.settingsModule = null;
      state.settingsTab = "modules";
      return renderSettings();
    }
    panel.settingsSnapshot = { ...module };
    const fields = module.config_schema?.fields || [];
    const showGenericSettings = fields.length > 0;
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
    const unsupported = module.backend_supported === false;
    const sidecarState = unsupported ? "unsupported" : sidecar.state || "stopped";
    const canRestart = module.enabled && !unsupported && module.granted_permissions?.includes("backend");
    const sidecarChip = sidecarState === "running" ? "ok" : sidecarState === "failed" ? "bad" : "warn";
    const indexManaged = String(module.source || "").startsWith("index:");
    const rememberedEligible = global.OrqellaRemembered?.localEligible(state) && owner === "local" &&
      module.has_page && module.enabled && !module.remote_node;
    const gitLine = git.is_repo
      ? `${git.repository_name ? `<b>${esc(git.repository_name)}</b> · ` : "No remote · "}${esc(git.branch || "detached")} · <span class="mono">${esc(git.commit_short || "no commit")}</span>${git.dirty ? ` · <span class="chip warn">uncommitted</span>` : ""}${git.behind ? ` · ${git.behind} behind` : ""}${git.ahead ? ` · ${git.ahead} ahead` : ""}`
      : "Not a git repository";
    panel.innerHTML = `<div class="stack">
      <article class="card">
        <div class="row spread"><h3>${esc(module.name)}</h3><span class="chip ${module.enabled ? "ok" : "bad"}">${module.enabled ? "enabled" : "disabled"}</span></div>
        <div class="row wrap module-meta"><span class="chip">${esc(module.version)}</span>${module.has_page ? `<span class="chip">page</span>` : ""}${module.has_overview ? `<span class="chip">card</span>` : ""}<span class="chip">${esc(machineName(owner))}</span></div>
        <p class="small" data-access-summary>${esc(accessSummary(module))}</p>
        ${recoverySummary(owner)}
        <div class="row wrap" style="margin-top:14px">
          ${module.enabled && module.has_overview ? `<button class="button" data-locate-card>View or add card</button>` : ""}
          ${module.permissions?.length || module.permission_changes?.removed?.length ? `<button class="button ghost" data-review="${esc(module.id)}">Review permissions</button>` : ""}
          ${module.has_page && module.enabled ? `<button class="button ghost" data-open="${esc(module.id)}" ${pageVisible(module) ? "" : "hidden"}>Open</button>` : ""}
          <button class="button ghost" data-build-edit>Edit with AI</button>
          <button class="button ghost" data-toggle="${esc(module.id)}" data-enabled="${module.enabled}">${module.enabled ? "Disable" : "Enable"}</button>
        </div>
        ${module.has_page ? `<label class="config-check" style="margin-top:12px"><input type="checkbox" data-page-toggle="${esc(module.id)}" ${pageVisible(module) ? "checked" : ""}><span><b>Show page tab</b> <small class="muted">This device only</small></span></label>` : ""}
        <details class="app-settings-details" data-app-details="access"><summary>Access &amp; technical details</summary>
        <div class="perm-list">${(module.permissions || []).map((permission) => `<span class="perm" title="${esc(permission === "agent" ? "Runs your configured coding agent with your user privileges" : permission === "backend" ? "Runs a sidecar process" : permission === "downloads" ? "Saves sidecar files to your device" : permission === "mcp" ? "Exposes this module's declared tools to Orqella MCP clients" : permission.startsWith("node.proxy.manage:") ? `Changes the upstream URL for the ${permission.slice("node.proxy.manage:".length)} app proxy` : permission.startsWith("node.proxy:") ? `Uses the ${permission.slice("node.proxy:".length)} app proxy` : "")}">${esc(permission)}</span>`).join("") || '<span class="small muted">No host permissions</span>'}</div>
        ${(module.permissions || []).includes("agent") ? `<p class="small bad" style="margin:8px 0 0">The agent permission can run your configured coding agent, which can execute commands and read files as you. Grant it only to code you trust.</p>` : ""}
        ${(module.permissions || []).includes("mcp") ? `<p class="small bad" style="margin:8px 0 0">The mcp permission exposes this module's declared tools to connected MCP clients. Read the tool descriptions before granting it; mutating tools are only available in the dev profile.</p>` : ""}
        ${(module.mcp?.tools || []).length ? `<div class="stack-sm small" style="margin-top:10px"><b>Agent tools</b><div class="stack-sm">${(module.mcp.tools || []).map((tool) => `<div class="row wrap"><span class="perm mono">module.${esc(module.id)}.${esc(tool.name)}</span><span>${esc(tool.description)}</span><span class="chip ${tool.mutating ? "warn" : "ok"}">${tool.mutating ? "mutating" : "read-only"}</span></div>`).join("")}</div></div>` : ""}
        ${dependencies.length ? `<div class="stack-sm small" style="margin-top:10px"><b>Dependencies</b><div class="row wrap">${dependencyChips}</div></div>` : ""}
        ${settingChanges(module.config_changes).map(line => `<p class="small muted">Last module change · ${esc(line)}</p>`).join("")}
        </details>
      </article>
      ${rememberedEligible ? `<article class="card flat settings-section" data-remembered-detail="${esc(module.id)}" hidden></article>` : ""}
      ${showGenericSettings ? `<article class="card flat"><h3>Settings</h3><form class="form-grid config-form" data-config-form="${esc(module.id)}" style="margin-top:12px">${fields.map((field) => fieldControl(module, field)).join("")}<div class="row wrap"><button class="button" type="submit">Save</button><button class="button ghost" type="button" data-reset-config="${esc(module.id)}">Reset</button><span class="small muted" role="status" data-config-status="${esc(module.id)}"></span></div></form></article>` : ""}
      ${showCustomSettings ? `<article class="card flat settings-ui-card">${settingsFrame(module)}</article>` : ""}
      <details class="card flat app-settings-details" data-app-details="repository">
        <summary>Source &amp; developer tools</summary>
        <p class="small muted">Source: ${esc(module.source || "unknown")}${module.git_signer ? `<br>Last Git release: <span class="mono">${esc(module.git_signer)}</span>` : ""}</p>
        <p class="small muted" style="margin:8px 0 10px">${gitLine}</p>
        ${indexManaged ? '<button class="button ghost small-button" data-open-index type="button" style="margin-bottom:10px">View in Browse apps</button>' : ""}
        <div class="row wrap"><button class="button ghost small-button" data-git-update="${esc(module.id)}" ${git.is_repo && String(module.source || "").startsWith("git:") ? "" : "disabled"}>Update from git (developer)</button><button class="button ghost small-button" data-git-checkpoint="${esc(module.id)}">Checkpoint</button></div>
      </details>
      ${module.backend === "sidecar" ? `<details class="card flat app-settings-details" data-app-details="troubleshooting">
        <summary>Troubleshooting</summary>
        <div class="row spread"><h3>Background program</h3><span data-sidecar-state class="chip ${sidecarChip}">${esc(sidecarState)}</span></div>
        <p class="small muted" style="margin:8px 0 0">${unsupported ? `No compatible backend on ${esc(module.backend_platform || "this platform")}. Other module features remain available.` : sidecar.attempts ? `${sidecar.attempts} failed attempt${sidecar.attempts === 1 ? "" : "s"}${sidecar.next_retry_in_secs ? ` · retry in ${sidecar.next_retry_in_secs}s` : ""}` : "Process is managed by the daemon supervisor."}</p>
        ${sidecar.last_error ? `<p class="small bad" style="margin:8px 0 0">${esc(sidecar.last_error)}</p>` : ""}
        <p class="small muted" style="margin:8px 0 0">Command <span class="mono">${esc((module.backend_command || []).join(" ") || "none")}</span> · ${module.backend_network ? "network opt-in requested" : "network policy pending"}${(module.backend_sandbox_effective ?? module.backend_sandbox) === false ? " · unsandboxed" : " · sandboxed"}</p>
        ${(module.backend_read_paths || []).length ? `<p class="small muted" style="margin:8px 0 0">Host read access: ${module.backend_read_paths.map((path) => `<span class="mono">${esc(path)}</span>`).join(", ")}</p>` : ""}
        <div class="row wrap" style="margin-top:12px"><button class="button ghost small-button" data-sidecar-restart="${esc(module.id)}" ${canRestart ? "" : "disabled"}>Restart sidecar</button><button class="button ghost small-button" data-sidecar-log="${esc(module.id)}">Show log</button></div>
        <pre class="build-log" data-sidecar-log-panel="${esc(module.id)}" hidden style="margin-top:10px"></pre>
      </details>` : ""}
      <details class="card flat app-settings-details" data-app-details="recovery">
        <summary>Data &amp; recovery</summary>
        <p class="small muted">${esc(module.name)} · ${esc(machineName(state.node))}</p>
        <p class="small muted" style="margin:8px 0 12px">Export saves code only. For a <a href="https://orqella.io/docs/#/guides/maintenance" target="_blank" rel="noopener noreferrer">full backup</a>, run <code>orqella backup create</code> on ${esc(machineName(state.node))}.</p>
        <div class="row wrap"><a class="button ghost" data-export>Export code</a><button class="button danger" data-remove="${esc(module.id)}">Uninstall and keep data</button></div>
      </details>
    </div>`;
    mountSettingsFrames(panel);
    const rememberedDetail = panel.querySelector("[data-remembered-detail]");
    if (rememberedDetail && rememberedEligible) {
      rememberedDetail.hidden = false;
      global.OrqellaRemembered.mountAppDetail(rememberedDetail, { state, module, node: owner });
    }
    panel.querySelector("[data-locate-card]")?.addEventListener("click", () => {
      openCard(owner, module.id).catch(error => toast("Could not show card", error.message, "bad"));
    });
    const download = panel.querySelector("[data-export]");
    const admin = management(owner);
    admin.then(client => { download.href = client.exportPath(module.id); })
      .catch(error => { download.textContent = error.message; });
    panel.querySelector("[data-open-index]")?.addEventListener("click", () => {
      const source = module.source.split("@").slice(1).join("@").split("#")[0] || "official";
      indexChoices.set(owner, source);
      openModuleIndex(module.id);
    });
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
        if (node !== owner) return;
        await (await admin).remove(module);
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
        await (await admin).checkpoint(button.dataset.gitCheckpoint, message);
        await refresh();
        toast("Module checkpointed", module.name, "ok");
      } catch (error) { toast("Could not checkpoint module", error.message, "bad"); }
    });
    panel.querySelectorAll("[data-sidecar-restart]").forEach((button) => button.onclick = async () => {
      button.disabled = true;
      try {
        await (await admin).restart(button.dataset.sidecarRestart);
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
        log.textContent = await (await admin).log(button.dataset.sidecarLog) || "No sidecar log yet.";
        log.hidden = false;
        button.textContent = "Hide log";
        log.scrollTop = log.scrollHeight;
      } catch (error) {
        toast("Could not read sidecar log", error.message, "bad");
      } finally { button.disabled = false; }
    });
    bindModuleConfigForm(module, panel);
  }

  function settingsFrame(module) {
    return `<iframe class="settings-frame" data-settings-frame="${esc(module.id)}" title="${esc(module.name)} settings" allow="clipboard-write; fullscreen" allowfullscreen sandbox="${moduleFrameSandbox(module)}"></iframe>`;
  }

  function bindModuleConfigForm(module, root, node = state.node || "local") {
    const form = root.querySelector(`[data-config-form="${CSS.escape(module.id)}"]`);
    if (!form) return;
    const status = form.querySelector("[data-config-status]");
    const inputs = [...form.querySelectorAll("[data-config-field]")];
    if (!module.config_revision || !inputs.length) {
      status.textContent = !module.config_revision ? "Update Orqella on this machine to edit settings." : "Update this dashboard to edit settings.";
      for (const control of form.elements) control.disabled = true;
      return;
    }
    const read = input => input.dataset.configType === "boolean" ? input.checked
      : input.dataset.configType === "number" ? input.valueAsNumber : input.value;
    const snapshot = () => new Map(inputs.map(input => [input, read(input)]));
    let displayed = snapshot();
    form.settingsDirty = () => inputs.some(input => read(input) !== displayed.get(input));
    let original = { ...module };
    form.dataset.configRevision = module.config_revision;
    let blocked = false;
    form.noValidate = true;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (form.inert || blocked || node !== state.node || root.dataset.stale === "true") return;
      const changes = Object.fromEntries(inputs.filter(input => read(input) !== displayed.get(input))
        .map(input => [input.dataset.configField, read(input)]));
      form.inert = true;
      status.textContent = "Saving…";
      try {
        const { saveModuleSettings } = await import("./admin.js");
        if (!form.isConnected || node !== state.node) return;
        const response = await saveModuleSettings(global.OrqellaApi.target(node), original, changes);
        if (node !== state.node) return;
        const { config, config_revision } = response.module;
        for (const modules of new Set([selectedModules(), state.modules])) {
          const entry = modules.find(item => item.id === module.id);
          if (entry?.config_revision === original.config_revision) Object.assign(entry, { config, config_revision });
        }
        original = response.module;
        form.dataset.configRevision = config_revision;
        displayed = snapshot();
        if (state.module === module.id) sendContext();
        sendSettingsContext(module.id);
        status.textContent = response.sidecar_error || "Saved";
        toast(response.sidecar_error ? "Settings saved · needs attention" : "Settings saved",
          response.sidecar_error || module.name, response.sidecar_error ? "bad" : "ok");
      } catch (error) {
        if (!form.isConnected || node !== state.node) return;
        status.textContent = error.message;
        blocked = error.status === 409 || ["unsupported", "unconfirmed", "target"].includes(error.code);
        form.querySelector("[type=submit]").disabled = blocked;
        if (error.code === "unchanged") return;
        toast("Could not save settings", error.message, "bad");
      } finally {
        form.inert = false;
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
    if (!["boolean", "number", "select", "text"].includes(field.type)) {
      return `<p class="small muted">${esc(field.label)} · Update this dashboard to edit this setting.</p>`;
    }
    const value = Object.hasOwn(module.config || {}, field.key) ? module.config[field.key] : field.default;
    const help = field.help ? `<small class="config-help">${esc(field.help)}</small>` : "";
    if (field.type === "boolean") {
      return `<label class="config-check"><input type="checkbox" data-config-field="${esc(field.key)}" data-config-type="boolean" ${value ? "checked" : ""}><span><b>${esc(field.label)}</b>${help}</span></label>`;
    }
    if (field.type === "select") {
      return `<label class="config-field"><span class="form-label">${esc(field.label)}</span><select class="field" data-config-field="${esc(field.key)}" data-config-type="select">${(field.options || []).map((option) => `<option value="${esc(option.value)}" ${String(value) === String(option.value) ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select>${help}</label>`;
    }
    const type = field.type === "number" ? "number" : "text";
    const min = Number.isFinite(field.min) ? ` min="${field.min}"` : "";
    const max = Number.isFinite(field.max) ? ` max="${field.max}"` : "";
    const step = type === "number" ? ` step="${Number.isFinite(field.step) && field.step > 0 ? field.step : "any"}"` : "";
    return `<label class="config-field"><span class="form-label">${esc(field.label)}</span><input class="field" type="${type}" data-config-field="${esc(field.key)}" data-config-type="${type}" value="${esc(value)}"${min}${max}${step}>${help}</label>`;
  }

  global.OrqellaSettings = {
    pageForTask,
    focusPage,
    focusCatalogPage,
    openTask,
    refreshAccess,
    get themeBusy() { return themeBusy; },
    refreshHubTheme,
    openModuleIndex,
    saveBuildAgent,
    installOpenCode,
    tailnetAccessHint,
    reconcileOwner,
    endSession,
    hasDrafts,
    confirmTargetChange,
    install,
    renderSettings,
    renderSettingsCatalog,
    renderSettingsModules,
    renderSettingsDashboards,
    renderSettingsGeneral,
    renderSettingsModule,
    fieldControl,
  };
})(typeof window !== "undefined" ? window : globalThis);
