(function (global) {
  "use strict";

  global.OrqellaFleet = function ({ state, $, esc, toast, refresh, previewChange, machineName, checkedAge, FLEET_TAB }) {
    let fleetCache = null;
    let fleetLoading = false;
    let fleetIndexLoading = false;
    let fleetError = "";
    let fleetOnlyUpdates = false;
    let fleetSearch = "";
    let fleetRequest = 0;
    const fleetUpdating = new Set();
    const fleetResults = new Map();

    // ---------------------------------------------------------------------------
    // Fleet: versions and updates across every machine
    // ---------------------------------------------------------------------------

    function fleetSortNodes(nodes) {
      return [...nodes].sort((a, b) => {
        const aLocal = a.id === "local" ? 0 : 1;
        const bLocal = b.id === "local" ? 0 : 1;
        if (aLocal !== bLocal) return aLocal - bLocal;
        const aOnline = a.online === false ? 1 : 0;
        const bOnline = b.online === false ? 1 : 0;
        if (aOnline !== bOnline) return aOnline - bOnline;
        return String(a.name || a.id).localeCompare(String(b.name || b.id), undefined, { sensitivity: "base" });
      });
    }

    function fleetRowMap() {
      const rows = new Map();
      if (!fleetCache) return rows;
      for (const node of fleetCache.nodes) {
        for (const module of fleetCache.modules.get(node.id) || []) {
          let row = rows.get(module.id);
          if (!row) {
            row = { id: module.id, name: module.name || module.id, byNode: new Map() };
            rows.set(module.id, row);
          }
          row.byNode.set(node.id, module);
        }
      }
      return rows;
    }

    function fleetUpdateFor(row, nodeId) {
      if (!fleetCache || !row) return null;
      const node = fleetCache.nodes.find((entry) => entry.id === nodeId);
      if (!node || node.online === false) return null;
      const module = row.byNode.get(nodeId);
      if (!module) return null;
      const index = fleetCache.index?.get(nodeId)?.get(row.id);
      if (index?.change_action === "update" && !index.customized
        && String(module.source || "").startsWith("index:")
        && index.latest_version) {
        return { kind: "index", latest: index.latest_version, module };
      }
      if (String(module.source || "").startsWith("git:") && !module.git?.dirty && !module.git?.ahead
        && module.git?.is_repo && Number(module.git.behind) > 0) {
        return {
          kind: "git",
          behind: Number(module.git.behind),
          upstream: module.git.upstream || module.git.repository || "origin",
          module,
        };
      }
      return null;
    }

    function fleetUpdateTarget(row, nodeId) {
      const update = fleetUpdateFor(row, nodeId);
      if (!update) return null;
      return {
        nodeId,
        moduleId: row.id,
        name: row.name,
        kind: update.kind,
        latest: update.latest || "",
      };
    }

    function fleetFilteredRows() {
      let rows = [...fleetRowMap().values()];
      if (fleetOnlyUpdates) {
        rows = rows.filter((row) => fleetCache.nodes.some((node) => node.online !== false && fleetUpdateFor(row, node.id)));
      }
      const search = fleetSearch.trim().toLowerCase();
      if (search) {
        rows = rows.filter((row) =>
          row.name.toLowerCase().includes(search) || row.id.toLowerCase().includes(search)
        );
      }
      return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    }

    function fleetMachineUpdates(nodeId) {
      return [...fleetRowMap().values()]
        .map((row) => fleetUpdateTarget(row, nodeId))
        .filter(Boolean);
    }

    function fleetRowUpdates(row) {
      if (!fleetCache) return [];
      return fleetCache.nodes
        .filter((node) => node.online !== false)
        .map((node) => fleetUpdateTarget(row, node.id))
        .filter(Boolean);
    }

    function fleetUpdateLabel(update, nodeId) {
      if (!update) return "";
      if (update.kind === "index") {
        return `Update to v${update.latest} from the module index`;
      }
      return `Update ${update.behind} commit${update.behind === 1 ? "" : "s"} from ${update.upstream}`;
    }

    function fleetKey(nodeId, moduleId) {
      return `${nodeId}\u0000${moduleId}`;
    }

    function fleetCellState(row, node) {
      const nodeOnline = node.online !== false;
      const missingTitle = !nodeOnline
        ? `${node.name || node.id} is offline`
        : fleetCache.errors.get(node.id)
          ? fleetCache.errors.get(node.id)
          : `Not installed on ${node.name || node.id}`;
      if (!nodeOnline || fleetCache.errors.get(node.id)) {
        return {
          missing: true,
          missingTitle,
          missingLabel: !nodeOnline ? "Offline" : "Read error",
          offline: !nodeOnline,
        };
      }
      const module = row.byNode.get(node.id);
      if (!module) {
        return { missing: true, missingTitle, missingLabel: "Not installed", offline: false };
      }
      const update = fleetUpdateTarget(row, node.id);
      const catalog = fleetCache.index.get(node.id)?.get(row.id);
      const review = catalog?.customized || module.git?.dirty || module.git?.ahead
        ? "Customized" : catalog?.change_action === "switch_source" ? "Different source" : "";
      const key = fleetKey(node.id, row.id);
      const updating = fleetUpdating.has(key);
      const version = module.version ? `v${module.version}` : "unknown";
      const label = `${module.name || row.name}${module.version ? ` ${version}` : ""}${module.enabled === false ? " · disabled" : ""}`;
      return {
        missing: false,
        module,
        update,
        review,
        key,
        updating,
        version,
        label,
        disabled: module.enabled === false,
        offline: false,
      };
    }

    function paintFleetResults() {
      const panel = $("fleetResults");
      if (!panel) return;
      panel.hidden = !fleetResults.size;
      panel.innerHTML = [...fleetResults.values()].map(({ target, message, tone }) =>
        `<div class="small ${tone}"><b>${esc(machineName(target.nodeId))} (${esc(target.nodeId)}) · ${esc(target.moduleId)}</b> — ${esc(message)}</div>`
      ).join("");
    }

    function paintFleetTable() {
      if (state.settingsTab !== FLEET_TAB) return;
      const table = $("fleetTable");
      const status = $("fleetStatus");
      if (!table || !status) return;
      paintFleetResults();
      if (fleetError) {
        table.innerHTML = `<div class="empty"><h3>Fleet unavailable</h3><p>${esc(fleetError)}</p></div>`;
        status.textContent = "";
        return;
      }
      if (!fleetCache) {
        table.innerHTML = `<div class="empty"><h3>${fleetLoading ? "Reading fleet…" : "No fleet data yet"}</h3><p>${fleetLoading ? "Checking versions across every machine." : "Refresh to read the installed modules."}</p></div>`;
        status.textContent = "";
        return;
      }
      const allRows = [...fleetRowMap().values()];
      const allUpdates = allRows.reduce((total, row) => total + fleetRowUpdates(row).length, 0);
      const nodes = fleetCache.nodes;
      const online = nodes.filter((node) => node.online !== false).length;
      const rows = fleetFilteredRows();
      const parts = [
        `${allRows.length} module${allRows.length === 1 ? "" : "s"}`,
        `${allUpdates} update${allUpdates === 1 ? "" : "s"}`,
        `${online}/${nodes.length} machine${nodes.length === 1 ? "" : "s"} online`,
      ];
      if (fleetLoading) parts.unshift("reading…");
      else if (fleetIndexLoading) parts.unshift("checking index…");
      if (fleetCache.indexErrors.size) parts.push(`Index unavailable: ${[...fleetCache.indexErrors].join(", ")}`);
      status.textContent = parts.join(" · ");

      if (!nodes.length) {
        table.innerHTML = `<div class="empty"><h3>No machines</h3><p>No local or linked machines are configured.</p></div>`;
        return;
      }
      if (!rows.length) {
        table.innerHTML = `<div class="empty"><h3>${allRows.length ? "No matching modules" : "No modules installed"}</h3><p>${allRows.length ? "Clear the filter to see the rest of the fleet." : "Install a module on a machine to populate the fleet matrix."}</p></div>`;
        return;
      }

      const machineState = (node) => {
        const nodeOnline = node.online !== false;
        const updates = nodeOnline ? fleetMachineUpdates(node.id) : [];
        const checked = checkedAge(node.checked_at);
        return {
          nodeOnline,
          updates,
          stateText: nodeOnline ? "online" : `offline${checked ? ` · ${checked}` : ""}`,
        };
      };
      const machineUpdateButton = (node, updates, extraClass = "") => updates.length
        ? `<button class="fleet-update fleet-machine-update${extraClass}" type="button" data-fleet-machine-update="${esc(node.id)}" title="${esc(`Update all ${updates.length} available module${updates.length === 1 ? "" : "s"} on ${node.name || node.id}`)}">↑ ${updates.length}</button>`
        : "";
      const moduleCopy = (row) =>
        `<span class="fleet-module-copy"><span class="fleet-module-name">${esc(row.name)}</span><span class="fleet-module-id">${esc(row.id)}</span></span>`;
      const rowUpdateButton = (row, updates) => updates.length
        ? `<button class="fleet-update fleet-row-update" type="button" data-fleet-row-update="${esc(row.id)}" title="${esc(`Update this module on ${updates.length} machine${updates.length === 1 ? "" : "s"}`)}">↑ ${updates.length}</button>`
        : "";
      const cellReview = (cell, node) =>
        cell.review ? `<span class="chip warn" title="Review individually in Settings on ${esc(node.name || node.id)}">${esc(cell.review)}</span>` : "";
      const cellUpdateButton = (cell, row, node, extraClass = "") =>
        cell.update ? `<button class="fleet-update${extraClass}" type="button" data-fleet-cell-update="${esc(node.id)}" data-fleet-module="${esc(row.id)}" title="${esc(fleetUpdateLabel(cell.update, node.id))}" ${cell.updating ? "disabled" : ""}>${cell.updating ? "…" : "↑"}</button>` : "";

      const header = `<th class="fleet-module-head">Module</th>${nodes.map((node) => {
        const { nodeOnline, updates, stateText } = machineState(node);
        return `<th class="fleet-machine-head ${nodeOnline ? "" : "is-offline"}">
          <span class="fleet-machine-line"><span class="status-dot ${nodeOnline ? "online" : ""}"></span><span class="fleet-machine-name" title="${esc(node.name || node.id)}">${esc(node.name || node.id)}</span>${node.id === "local" ? '<span class="chip">local</span>' : ""}</span>
          <span class="fleet-machine-meta"><span>${esc(stateText)}</span>${machineUpdateButton(node, updates)}</span>
          ${fleetCache.errors.get(node.id) ? `<span class="fleet-error" title="${esc(fleetCache.errors.get(node.id))}">read error</span>` : ""}
        </th>`;
      }).join("")}`;

      const body = rows.map((row) => {
        const rowUpdates = fleetRowUpdates(row);
        const modules = nodes.map((node) => {
          const cell = fleetCellState(row, node);
          if (cell.missing) {
            return `<td class="fleet-cell${cell.offline ? " is-offline" : ""}"><span class="fleet-missing" title="${esc(cell.missingTitle)}">—</span></td>`;
          }
          return `<td class="fleet-cell${cell.disabled ? " is-disabled" : ""}">
            <span class="fleet-version" title="${esc(cell.label)}">${esc(cell.version)}</span>
            ${cellReview(cell, node)}
            ${cellUpdateButton(cell, row, node)}
          </td>`;
        }).join("");
        return `<tr>
          <th class="fleet-module" scope="row">
            ${moduleCopy(row)}
            ${rowUpdateButton(row, rowUpdates)}
          </th>
          ${modules}
        </tr>`;
      }).join("");

      const mobileMachines = nodes.map((node) => {
        const { nodeOnline, updates, stateText } = machineState(node);
        return `<div class="fleet-mobile-machine${nodeOnline ? "" : " is-offline"}">
          <span class="fleet-machine-line"><span class="status-dot ${nodeOnline ? "online" : ""}"></span><span class="fleet-machine-name" title="${esc(node.name || node.id)}">${esc(node.name || node.id)}</span>${node.id === "local" ? '<span class="chip">local</span>' : ""}</span>
          <span class="fleet-mobile-machine-meta"><span>${esc(stateText)}</span>${machineUpdateButton(node, updates)}</span>
          ${fleetCache.errors.get(node.id) ? `<span class="fleet-error" title="${esc(fleetCache.errors.get(node.id))}">read error</span>` : ""}
        </div>`;
      }).join("");

      const mobileCards = rows.map((row) => {
        const rowUpdates = fleetRowUpdates(row);
        const cells = nodes.map((node) => {
          const cell = fleetCellState(row, node);
          const nodeOnline = node.online !== false;
          const machine = `<span class="fleet-mobile-cell-machine"><span class="status-dot ${nodeOnline ? "online" : ""}"></span><span class="fleet-machine-name" title="${esc(node.name || node.id)}">${esc(node.name || node.id)}</span>${node.id === "local" ? '<span class="chip">local</span>' : ""}</span>`;
          if (cell.missing) {
            return `<div class="fleet-mobile-cell${cell.offline ? " is-offline" : ""}">
              ${machine}
              <span class="fleet-mobile-cell-value fleet-mobile-missing" title="${esc(cell.missingTitle)}">${esc(cell.missingLabel)}</span>
            </div>`;
          }
          return `<div class="fleet-mobile-cell${cell.disabled ? " is-disabled" : ""}">
            ${machine}
            <span class="fleet-mobile-cell-value">
              <span class="fleet-version" title="${esc(cell.label)}">${esc(cell.version)}</span>
              ${cellReview(cell, node)}
              ${cellUpdateButton(cell, row, node)}
            </span>
          </div>`;
        }).join("");
        return `<article class="fleet-mobile-card">
          <header class="fleet-mobile-card-head">
            ${moduleCopy(row)}
            ${rowUpdateButton(row, rowUpdates)}
          </header>
          <div class="fleet-mobile-cells">${cells}</div>
        </article>`;
      }).join("");

      table.innerHTML = `<div class="fleet-table-wrap"><table class="fleet-table"><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table></div>
        <div class="fleet-mobile">
          <div class="fleet-mobile-machines" aria-label="Machines">${mobileMachines}</div>
          <div class="fleet-mobile-modules">${mobileCards}</div>
        </div>`;
      table.querySelectorAll("[data-fleet-cell-update]").forEach((button) => {
        button.onclick = () => {
          const row = fleetRowMap().get(button.dataset.fleetModule);
          const target = row ? fleetUpdateTarget(row, button.dataset.fleetCellUpdate) : null;
          if (target) void runFleetUpdates([target], { bulk: false });
        };
      });
      table.querySelectorAll("[data-fleet-row-update]").forEach((button) => {
        button.onclick = () => {
          const row = fleetRowMap().get(button.dataset.fleetRowUpdate);
          if (!row) return;
          const targets = fleetRowUpdates(row);
          if (!targets.length) return;
          void runFleetUpdates(targets, { bulk: true });
        };
      });
      table.querySelectorAll("[data-fleet-machine-update]").forEach((button) => {
        button.onclick = () => {
          const targets = fleetMachineUpdates(button.dataset.fleetMachineUpdate);
          if (!targets.length) return;
          void runFleetUpdates(targets, { bulk: true });
        };
      });
    }

    function fleetShell() {
      return `<div class="stack">
        <article class="card">
          <div class="row spread fleet-head">
            <div>
              <p class="eyebrow">Settings</p>
              <h2>Fleet</h2>
              <p class="small muted" style="margin:7px 0 0;max-width:640px">Installed module versions across every machine. Update a single cell, a whole module, or one machine. Index-managed modules update from the module index; git checkouts update from their origin.</p>
            </div>
            <button class="button ghost small-button" id="fleetRefresh" type="button">Refresh</button>
          </div>
          <div class="fleet-toolbar">
            <input class="field" id="fleetSearch" placeholder="Filter modules" autocomplete="off" value="${esc(fleetSearch)}">
            <label class="config-check fleet-only-updates"><input id="fleetOnlyUpdates" type="checkbox" ${fleetOnlyUpdates ? "checked" : ""}><span><b>Only updates</b></span></label>
            <span class="small muted" id="fleetStatus"></span>
          </div>
          <div id="fleetResults" class="stack-sm" role="status" hidden></div>
          <div id="fleetTable"></div>
          <p class="small muted fleet-help">Bulk updates skip customized code, source or signer changes, and releases needing individual approval. Review these in General or Modules.</p>
        </article>
      </div>`;
    }

    function bindFleetControls(panel) {
      $("fleetRefresh")?.addEventListener("click", () => void loadFleet({ force: true }));
      const search = $("fleetSearch");
      search?.addEventListener("input", () => {
        fleetSearch = search.value;
        paintFleetTable();
      });
      $("fleetOnlyUpdates")?.addEventListener("change", (event) => {
        fleetOnlyUpdates = event.target.checked;
        paintFleetTable();
      });
    }

    async function loadFleet({ force = false } = {}) {
      if (fleetLoading) return;
      if (!force && fleetCache && Date.now() - fleetCache.loadedAt < 30000) {
        paintFleetTable();
        return;
      }
      const request = ++fleetRequest;
      fleetLoading = true;
      fleetError = "";
      fleetIndexLoading = false;
      paintFleetTable();
      try {
        const rawNodes = await global.OrqellaApi.nodes();
        if (request !== fleetRequest) return;
        const nodes = fleetSortNodes(rawNodes).map(node => ({
          ...node, name: machineName(node.id, rawNodes),
        }));
        const { moduleAdmin } = await import("./admin.js");
        const modules = new Map();
        const errors = new Map();
        await Promise.all(
          nodes
            .filter((node) => node.id === "local" || node.online !== false)
            .map(async (node) => {
              try {
                const list = await moduleAdmin(global.OrqellaApi, node.id).inventory();
                if (!Array.isArray(list)) throw new Error("Invalid module inventory.");
                modules.set(node.id, list);
              } catch (error) {
                errors.set(node.id, error.message);
              }
            }),
        );
        if (request !== fleetRequest) return;
        fleetCache = { nodes, modules, index: new Map(), indexErrors: new Set(), errors, loadedAt: Date.now() };
        fleetLoading = false;
        paintFleetTable();

        fleetIndexLoading = true;
        paintFleetTable();
        await Promise.all(
          nodes
            .filter((node) => node.id === "local" || node.online !== false)
            .map(async (node) => {
              try {
                const catalog = await moduleAdmin(global.OrqellaApi, node.id).catalog();
                if (request !== fleetRequest || !fleetCache) return;
                const index = new Map(
                  (Array.isArray(catalog?.modules) ? catalog.modules : [])
                    .map((entry) => [entry.id, entry]),
                );
                fleetCache.index.set(node.id, index);
              } catch {
                if (request === fleetRequest) fleetCache.indexErrors.add(node.id);
              }
            }),
        );
        if (request !== fleetRequest) return;
        fleetIndexLoading = false;
        if (fleetCache) fleetCache.loadedAt = Date.now();
        paintFleetTable();
      } catch (error) {
        if (request !== fleetRequest) return;
        fleetLoading = false;
        fleetIndexLoading = false;
        fleetError = error.message;
        paintFleetTable();
      }
    }

    function patchFleetModule(nodeId, module) {
      if (!fleetCache || !module?.id) return;
      const list = fleetCache.modules.get(nodeId);
      const index = Array.isArray(list) ? list.findIndex((entry) => entry.id === module.id) : -1;
      if (index >= 0) list[index] = { ...list[index], ...module };
      if (nodeId === state.node) {
        const source = nodeId === "local" ? state.localModules : state.modules;
        const current = Array.isArray(source) ? source.findIndex((entry) => entry.id === module.id) : -1;
        if (current >= 0) source[current] = { ...source[current], ...module };
      }
      const catalog = fleetCache.index.get(nodeId)?.get(module.id);
      if (catalog) {
        catalog.update_available = false;
        catalog.change_action = "installed";
      }
    }

    async function runFleetUpdates(targets, { bulk = false } = {}) {
      const queue = [];
      const seen = new Set();
      for (const target of targets) {
        if (!target) continue;
        const key = fleetKey(target.nodeId, target.moduleId);
        if (seen.has(key) || fleetUpdating.has(key)) continue;
        seen.add(key);
        queue.push(target);
      }
      if (!queue.length) return;
      if (!fleetUpdating.size) fleetResults.clear();
      const report = (target, message, tone = "muted") => {
        fleetResults.set(fleetKey(target.nodeId, target.moduleId), { target, message, tone });
      };
      let installed = 0;
      let attention = 0;
      let uncertain = false;
      const ready = [];
      for (const target of queue) {
        fleetUpdating.add(fleetKey(target.nodeId, target.moduleId));
        report(target, "Checking release…");
      }
      paintFleetTable();
      try {
        for (const target of queue) {
          try {
            const change = await previewChange(target.nodeId, { action: "update", id: target.moduleId, index_version: target.latest }, bulk);
            if (change) ready.push({ target, change });
            else report(target, "Skipped — review individually.", "warn");
          } catch (error) {
            attention++;
            report(target, `Could not preview: ${error.message}`, "bad");
          }
        }
        const confirmed = ready.length && state.view === "settings" && state.settingsTab === FLEET_TAB &&
          window.confirm(`${ready.map(({ change }) => change.text).join("\n\n")}\n\nApply ${ready.length} update(s)?`);
        for (const { target, change } of ready) {
          if (!confirmed) {
            report(target, "Cancelled.");
            continue;
          }
          report(target, "Installing…");
          paintFleetResults();
          try {
            const result = await change.apply();
            installed++;
            patchFleetModule(target.nodeId, result.module);
            const version = `Installed v${result.module.version}`;
            if (result.sidecar_error) {
              attention++;
              report(target, `${version} · backend failed to start: ${result.sidecar_error}`, "bad");
            } else report(target, version, "ok");
          } catch (error) {
            attention++;
            uncertain ||= error.code === "unconfirmed";
            report(target, error.message, "bad");
          }
        }
      } finally {
        for (const target of queue) fleetUpdating.delete(fleetKey(target.nodeId, target.moduleId));
        paintFleetTable();
      }
      if (installed || uncertain) {
        try { await refresh(); } catch {}
        await loadFleet({ force: true });
      }
      if (attention) toast(`${installed} installed · ${attention} need attention`, "See each result in Fleet.", "bad");
      else if (installed) toast("Fleet updated", `${installed} module${installed === 1 ? "" : "s"} updated.`, "ok");
    }

    function renderSettingsFleet() {
      const panel = $("settingsPanel");
      if (!panel) return;
      panel.innerHTML = fleetShell();
      bindFleetControls(panel);
      if (!fleetCache && !fleetLoading) {
        void loadFleet();
      } else if (fleetCache && Date.now() - fleetCache.loadedAt > 60000 && !fleetLoading) {
        void loadFleet();
      }
      paintFleetTable();
    }

    // Shell installs are acknowledged per machine. Keep the last outcome separate
    // from live version checks: a status refresh cannot confirm a failed install.
    const shellResults = new Map();
    const shellStorageKey = "orqella.shell.results.v1";
    let shellStorage;
    let shellBusy = "";
    let shellCheckError = "";
    let shellStatusRequest = 0;
    let shellPeers = [];
    let shellReloadPending = false;

    function bindShellSettings() {
      const tab = global.OrqellaStore.tab();
      if (shellStorage !== tab) {
        shellStorage = tab;
        shellResults.clear();
        shellCheckError = "";
        shellPeers = [];
        shellReloadPending = false;
        try {
          for (const row of JSON.parse(tab.getItem(shellStorageKey) || "[]")) {
            if (row?.id && typeof row.id === "string" && typeof row.ok === "boolean") shellResults.set(row.id, row);
          }
        } catch { /* Storage may be unavailable; keep results in memory. */ }
      }
      $("shellCheck").onclick = checkShell;
      $("shellUpdate").onclick = () => applyShell("local");
      $("shellUpdateFleet").onclick = () => applyShell("fleet");
      $("shellRetry").onclick = () => applyShell("retry");
      $("shellReload").onclick = () => {
        if (confirm("Reload the dashboard? Unsaved work in this tab may be lost.")) location.reload();
      };
      renderShellResults();
      loadShellStatus();
    }

    function shellUpdateText(update) {
      if (update?.error) return `Last check failed: ${update.error}`;
      if (update?.update_available && update.below_previous_high) return `Manual only: v${update.latest} is below previously installed v${update.below_previous_high}`;
      if (update?.update_available) return `Update available${update.latest ? `: v${update.latest}` : ""}`;
      if (update?.latest && update.update_available === false) return `Up to date (latest v${update.latest})`;
      return update?.checked_at ? `Checked ${update.checked_at}` : "Not checked yet";
    }

    const skipReasons = new Map([
      ["unsigned_local", "Unsigned local installation"],
      ["publisher_unavailable", "Publisher unavailable"],
      ["pinned", "Version pinned"],
      ["unsupported_peer", "Update policy unknown on this machine"],
      ["up_to_date", "Already up to date"],
      ["review_changed", "Selection or release changed. Check again."],
      ["unknown_machine", "Machine no longer configured"],
    ]);

    function shellPolicy(status) {
      const policy = status.config;
      if (!policy) return shellUpdateText(status.update);
      if (policy.blocked) return skipReasons.get(policy.blocked) || "Updates unavailable";
      return [policy.repository, policy.auto_apply ? "Automatic updates" : "Manual updates",
        shellUpdateText(status.update)].filter(Boolean).join(" · ");
    }

    function shellName(status) {
      const name = status.product?.name;
      if (!name) return "";
      return status.active.source === "bundle" ? `${name} · ` : `Default: ${name} · Serving: `;
    }

    function loadShellStatus() {
      const line = $("shellStatusLine");
      if (!line) return;
      const detail = $("shellDetail");
      const fleet = $("shellFleet");
      const request = ++shellStatusRequest;
      const client = global.OrqellaApi.updates("shell", state.info);
      client.then(admin => admin.status()).then((status) => {
        if (request !== shellStatusRequest) return;
        const active = status?.active;
        if (!active?.version) throw new Error("No active version reported");
        const source = active.source === "directory" ? "development directory override" : active.source;
        const bits = [`v${active.version} (${source || "unknown"})`];
        if (active.bundled_version && active.bundled_version !== active.version) bits.push(`hub ships v${active.bundled_version}`);
        if (active.api_min || active.api_max) bits.push(`API ${active.api_min || "?"}–${active.api_max || "?"}`);
        line.textContent = `Active ${shellName(status)}${bits.join(" · ")}`;
        detail.textContent = shellPolicy(status);
      }).catch((error) => {
        if (request !== shellStatusRequest) return;
        line.textContent = `Shell status unavailable: ${error.message}`;
        detail.textContent = "";
      });
      client.then(admin => admin.peers()).then((peers) => {
        if (request !== shellStatusRequest) return;
        if (!Array.isArray(peers)) throw new Error("No machine list returned");
        shellPeers = peers;
        fleet.innerHTML = peers.map((peer) => {
          const status = peer.result;
          const marker = peer.ok && status?.active?.version
            ? `${shellName(status)}v${status.active.version} · ${shellPolicy(status)}`
            : peer.error || status?.error || "Status unavailable";
          return `<div class="row wrap spread small" style="overflow-wrap:anywhere"><span>${esc(peer.name || peer.id)}</span><span class="muted">${esc(marker)}</span></div>`;
        }).join("") || `<p class="small muted" style="margin:0">No other machines.</p>`;
      }).catch((error) => {
        if (request === shellStatusRequest) fleet.textContent = `Fleet status unavailable: ${error.message}`;
      });
    }

    async function checkShell() {
      if (shellBusy) return;
      shellBusy = "check";
      shellCheckError = "";
      renderShellResults();
      try {
        const client = await global.OrqellaApi.updates("shell", state.info);
        await client.check("local");
        loadShellStatus();
      } catch (error) {
        shellCheckError = `Could not check for shell updates: ${error.message}`;
      } finally {
        shellBusy = "";
        renderShellResults();
      }
    }

    function renderShellResults() {
      const list = $("shellResults");
      if (!list) return;
      const rows = [...shellResults.values()];
      const failed = rows.filter((row) => row.ok === false).length;
      for (const id of ["shellCheck", "shellUpdate", "shellUpdateFleet", "shellRetry", "shellReload"]) {
        $(id).disabled = Boolean(shellBusy);
      }
      $("shellCheck").textContent = shellBusy === "check" ? "Checking…" : "Check hub for updates";
      $("shellError").hidden = !shellCheckError;
      $("shellError").textContent = shellCheckError;
      $("shellRetry").hidden = !failed;
      $("shellReload").hidden = !shellReloadPending;
      list.hidden = !rows.length;
      list.innerHTML = `<b class="small">Last shell update${failed ? ` · ${failed} failed or unconfirmed` : ""}</b>` + rows.map((row) => {
        const label = row.skipped ? "Skipped" : row.ok == null ? "Updating…" : row.ok ? "Installed" : row.uncertain ? "Unconfirmed" : "Failed";
        return `<div class="peer-card" data-shell-result="${esc(row.id)}"><div class="peer-main"><b>${esc(row.name)}</b><small>${esc(row.detail)}</small></div><span class="chip ${row.skipped ? "" : row.ok == null ? "warn" : row.ok ? "ok" : "bad"}">${label}</span></div>`;
      }).join("");
    }

    function saveShellResults() {
      // A reload during an install loses the response. Never restore a spinner
      // or assume that the interrupted request succeeded.
      try {
        const rows = [...shellResults.values()].map((row) => row.ok == null
          ? { ...row, ok: false, uncertain: true, detail: "Install not confirmed. Check the active version before retrying." }
          : row);
        shellStorage.setItem(shellStorageKey, JSON.stringify(rows));
      } catch { /* Navigation within the shell still preserves the results. */ }
      renderShellResults();
    }

    function reviewShellUpdates(checks, names) {
      const dialog = document.createElement("dialog");
      dialog.className = "modal-box";
      dialog.setAttribute("aria-labelledby", "shellReviewTitle");
      dialog.innerHTML = `<form method="dialog" class="stack-sm" style="color:var(--ink);overflow-wrap:anywhere">
        <h2 id="shellReviewTitle">Review shell updates</h2>
        <p class="small muted">Each machine will install only the signed release shown for its default shell. A changed release or selection will be skipped.</p>
        ${checks.map(item => `<div class="peer-card"><div class="peer-main">
          <b>${esc(names.get(item.node))} · ${esc(item.node)}</b>
          ${item.available ? `<small>${esc(item.product)} · v${esc(item.current)} → v${esc(item.latest)}</small>
            ${item.belowPreviousHigh ? `<strong>Manual only: below previously installed v${esc(item.belowPreviousHigh)}</strong>` : ""}
            <details class="small"><summary>Release details</summary>Machine: ${esc(item.machine)}<br>
            Installation: ${esc(item.installation)}<br>Signed manifest: ${esc(item.manifest)}</details>`
            : `<small>Skipped: ${esc(item.error || skipReasons.get(item.reason) || item.reason)}</small>`}
        </div></div>`).join("")}
        <div class="row wrap"><button class="button ghost" value="cancel" autofocus>Cancel</button>
          <button class="button" id="confirmShellUpdates" value="apply">Install reviewed releases</button></div>
        </form>`;
      document.body.append(dialog);
      return new Promise(resolve => {
        dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue === "apply"); };
        dialog.showModal();
      });
    }

    async function applyShell(scope) {
      if (shellBusy) return;
      const retry = scope === "retry";
      const fleet = scope === "fleet";
      const targets = retry
        ? [...shellResults.values()].filter((row) => !row.ok)
        : [{ id: "local", name: machineName("local") }];
      if (!targets.length) return;
      if (fleet) {
        for (const peer of [...(state.nodes || []), ...shellPeers]) {
          if (peer?.id && !peer.local && peer.id !== "local") targets.push(peer);
        }
      }
      const names = new Map(targets.map(({id, name}) =>
        [id, state.nodes.some(n => n.id === id) ? machineName(id) : name || id]));
      const owner = $("shellResults");
      shellBusy = "check";
      shellCheckError = "";
      renderShellResults();
      try {
        const client = await global.OrqellaApi.updates("shell", state.info);
        const checks = await client.checkFleet([...names.keys()]);
        const ready = checks.filter(item => item.available);
        if (!owner.isConnected) return;
        if (ready.length && !await reviewShellUpdates(checks, names)) return;
        if (!owner.isConnected) return;
        if (fleet) shellResults.clear();
        shellBusy = "apply";
        for (const { node: id, available, reason, error } of checks) {
          shellResults.set(id, { id, name: names.get(id), ok: available ? null : !error, skipped: !available && !error,
            detail: available ? "" : error || skipReasons.get(reason) || reason });
        }
        saveShellResults();
        if (!ready.length) return;
        const outcomes = fleet || ready.length > 1 ? await client.applyFleet(ready) : [await client.apply(ready[0])];
        for (const { node: id, action, version, ok, error, reason } of outcomes) {
          const skipped = action === "skipped";
          const detail = skipped ? skipReasons.get(reason) || reason : ok ? `v${version}` : error;
          shellResults.set(id, { id, name: names.get(id), ok, skipped, uncertain: action === "unconfirmed", detail });
          if (id === "local" && action === "installed") {
            if (global.OrqellaShell && state.info?.platform?.features?.includes("shell.products")) {
              global.dispatchEvent(new Event("orqella:shell-changed"));
            } else shellReloadPending = true;
          }
        }
      } catch (error) {
        shellCheckError = error.message;
        for (const row of shellResults.values()) {
          if (row.ok == null) Object.assign(row, { ok: false, uncertain: true, detail: error.message });
        }
      } finally {
        shellBusy = "";
        saveShellResults();
        loadShellStatus();
      }
    }


    function invalidate() {
      fleetRequest++;
      fleetCache = null;
      fleetLoading = fleetIndexLoading = false;
    }

    return { renderSettingsFleet, bindShellSettings, invalidate };
  };
})(window);
