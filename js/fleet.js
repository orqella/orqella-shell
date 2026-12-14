(function (global) {
  "use strict";

  global.OrqellaFleet = function ({ state, $, esc, api, toast, refresh, previewChange, machineName, checkedAge, FLEET_TAB }) {
    let fleetCache = null;
    let fleetLoading = false;
    let fleetIndexLoading = false;
    let fleetError = "";
    let fleetOnlyUpdates = false;
    let fleetSearch = "";
    let fleetRequest = 0;
    const fleetUpdating = new Set();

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

    function paintFleetTable() {
      if (state.settingsTab !== FLEET_TAB) return;
      const table = $("fleetTable");
      const status = $("fleetStatus");
      if (!table || !status) return;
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
          <div id="fleetTable"></div>
          <p class="small muted fleet-help">Review changes before applying. Bulk updates skip customizations and source switches. Review those individually in General.</p>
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
        const rawNodes = await api("/api/v1/nodes");
        if (request !== fleetRequest) return;
        const nodes = fleetSortNodes(Array.isArray(rawNodes) ? rawNodes : []);
        const modules = new Map();
        const errors = new Map();
        await Promise.all(
          nodes
            .filter((node) => node.id === "local" || node.online !== false)
            .map(async (node) => {
              try {
                const list = await api(`/api/v1/nodes/${encodeURIComponent(node.id)}/modules`);
                modules.set(node.id, Array.isArray(list) ? list : []);
              } catch (error) {
                errors.set(node.id, error.message);
              }
            }),
        );
        if (request !== fleetRequest) return;
        fleetCache = { nodes, modules, index: new Map(), errors, loadedAt: Date.now() };
        fleetLoading = false;
        paintFleetTable();

        fleetIndexLoading = true;
        paintFleetTable();
        await Promise.all(
          nodes
            .filter((node) => node.id === "local" || node.online !== false)
            .map(async (node) => {
              try {
                const catalog = await api(`/api/v1/nodes/${encodeURIComponent(node.id)}/module-index`);
                if (request !== fleetRequest || !fleetCache) return;
                const index = new Map(
                  (Array.isArray(catalog?.modules) ? catalog.modules : [])
                    .map((entry) => [entry.id, entry]),
                );
                fleetCache.index.set(node.id, index);
              } catch {
                // The module index is optional for Fleet. Git updates still work.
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
      let updated = 0;
      const failures = [];
      const ready = [];
      for (const target of queue) fleetUpdating.add(fleetKey(target.nodeId, target.moduleId));
      paintFleetTable();
      for (const target of queue) {
        try {
          const change = await previewChange(target.nodeId, { action: "update", id: target.moduleId, index_version: target.latest }, bulk);
          if (change) ready.push({ target, change });
          else if (bulk) toast("Skipped — review individually", `${target.name} · ${machineName(target.nodeId)}`);
        } catch (error) {
          failures.push(`${machineName(target.nodeId)} · ${target.name}: ${error.message}`);
        }
      }
      if (ready.length && window.confirm(`${ready.map(({ change }) => change.text).join("\n\n")}\n\nApply ${ready.length} update(s)?`)) {
        for (const { target, change } of ready) {
          try {
            const result = await change.apply();
            patchFleetModule(target.nodeId, result.module);
            if (result.sidecar_error) throw new Error(`Installed · needs attention: ${result.sidecar_error}`);
            updated += 1;
          } catch (error) {
            failures.push(`${machineName(target.nodeId)} · ${target.name}: ${error.message}`);
          }
        }
      }
      for (const target of queue) fleetUpdating.delete(fleetKey(target.nodeId, target.moduleId));
      paintFleetTable();
      if (updated) {
        try { await refresh(); } catch {}
        await loadFleet({ force: true });
        if (!failures.length) toast("Fleet updated", `${updated} module${updated === 1 ? "" : "s"} updated.`, "ok");
      }
      if (failures.length) {
        toast(
          `${updated} updated · ${failures.length} need attention`,
          failures[0] + (failures.length > 1 ? ` (+${failures.length - 1} more)` : ""),
          "bad",
        );
      }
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
    let shellStorageKey;
    let shellBusy = "";
    let shellCheckError = "";
    let shellStatusRequest = 0;
    let shellPeers = [];
    let shellReloadPending = false;

    function bindShellSettings() {
      const key = `orqella.shell.results.v1:${state.info?.config?.machine_id || state.info?.node?.name || "local"}`;
      if (shellStorageKey !== key) {
        shellStorageKey = key;
        shellResults.clear();
        shellCheckError = "";
        shellPeers = [];
        shellReloadPending = false;
        try {
          for (const row of JSON.parse(sessionStorage.getItem(key) || "[]")) {
            if (row?.id && typeof row.id === "string" && typeof row.ok === "boolean") shellResults.set(row.id, row);
          }
        } catch { /* Storage may be unavailable; keep results in memory. */ }
      }
      $("shellCheck").onclick = checkShell;
      $("shellUpdate").onclick = () => applyShell("local");
      $("shellUpdateFleet").onclick = () => applyShell("fleet");
      $("shellRetry").onclick = () => applyShell("retry");
      $("shellReload").onclick = () => location.reload();
      renderShellResults();
      loadShellStatus();
    }

    function shellUpdateText(update) {
      if (update?.error) return `Last check failed: ${update.error}`;
      if (update?.update_available) return `Update available${update.latest ? `: v${update.latest}` : ""}`;
      if (update?.latest && update.update_available === false) return `Up to date (latest v${update.latest})`;
      return update?.checked_at ? `Checked ${update.checked_at}` : "Not checked yet";
    }

    function loadShellStatus() {
      const line = $("shellStatusLine");
      if (!line) return;
      const detail = $("shellDetail");
      const fleet = $("shellFleet");
      const request = ++shellStatusRequest;
      api("/api/v1/shell/status").then((status) => {
        if (request !== shellStatusRequest) return;
        const active = status?.active;
        if (!active?.version) throw new Error("No active version reported");
        const source = active.source === "directory" ? "development directory override" : active.source;
        const bits = [`v${active.version} (${source || "unknown"})`];
        if (active.bundled_version && active.bundled_version !== active.version) bits.push(`hub ships v${active.bundled_version}`);
        if (active.api_min || active.api_max) bits.push(`API ${active.api_min || "?"}–${active.api_max || "?"}`);
        line.textContent = `Active ${bits.join(" · ")}`;
        detail.textContent = shellUpdateText(status.update);
      }).catch((error) => {
        if (request !== shellStatusRequest) return;
        line.textContent = `Shell status unavailable: ${error.message}`;
        detail.textContent = "";
      });
      api("/api/v1/shell/peer-status").then((peers) => {
        if (request !== shellStatusRequest) return;
        if (!Array.isArray(peers)) throw new Error("No machine list returned");
        shellPeers = peers;
        fleet.innerHTML = peers.map((peer) => {
          const status = peer.result;
          const marker = peer.ok && status?.active?.version
            ? `v${status.active.version} · ${shellUpdateText(status.update)}`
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
        const result = await api("/api/v1/shell/check", { method: "POST", body: "{}" });
        if (result?.ok !== true || result.update?.error) throw new Error(result?.error || result?.update?.error || "No confirmation from hub");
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
        const label = row.ok == null ? "Updating…" : row.ok ? "Installed" : "Failed";
        return `<div class="peer-card" data-shell-result="${esc(row.id)}"><div class="peer-main"><b>${esc(row.name)}</b><small>${esc(row.detail)}</small></div><span class="chip ${row.ok == null ? "warn" : row.ok ? "ok" : "bad"}">${label}</span></div>`;
      }).join("");
    }

    function saveShellResults() {
      // A reload during an install loses the response. Never restore a spinner
      // or assume that the interrupted request succeeded.
      try {
        const rows = [...shellResults.values()].map((row) => row.ok == null
          ? { ...row, ok: false, detail: "Install not confirmed. Check the active version before retrying." }
          : row);
        sessionStorage.setItem(shellStorageKey, JSON.stringify(rows));
      } catch { /* Navigation within the shell still preserves the results. */ }
      renderShellResults();
    }

    function recordShellResult(id, entry) {
      const result = entry?.result || entry;
      const error = entry?.error || result?.error;
      const version = result?.shell?.version;
      const action = entry?.action || result?.action;
      const ok = entry?.ok === true && result?.ok !== false && !error
        && (action ? action === "installed" : Boolean(version));
      const name = entry?.name || shellResults.get(id)?.name || machineName(id);
      const detail = ok ? (version ? `v${version}` : "Install confirmed") : (error || "Install not confirmed by this machine.");
      shellResults.set(id, { id, name, ok, detail });
      if (id === "local" && ok) shellReloadPending = true;
    }

    async function applyShell(scope) {
      if (shellBusy) return;
      const retry = scope === "retry";
      const fleet = scope === "fleet";
      const targets = retry
        ? [...shellResults.values()].filter((row) => !row.ok)
        : [{ id: "local", name: machineName("local") }];
      if (!targets.length) return;
      if (!retry && !confirm(`Install the latest shell bundle on the serving hub${fleet ? " and all fleet machines" : ""}?`)) return;
      if (fleet) {
        shellResults.clear();
        for (const peer of [...(state.nodes || []), ...shellPeers]) {
          if (peer?.id && !peer.local && peer.id !== "local") targets.push(peer);
        }
      }
      shellBusy = "apply";
      for (const { id, name } of targets) shellResults.set(id, { id, name: name || machineName(id), ok: null, detail: "" });
      saveShellResults();
      const post = (suffix) => api(`/api/v1/shell/apply${suffix}`, { method: "POST", body: "{}" });
      try {
        if (fleet) {
          const response = await post("");
          if (!response?.local && !Array.isArray(response?.peers)) throw new Error(response?.error || "Incomplete fleet response");
          recordShellResult("local", response.local);
          for (const peer of Array.isArray(response.peers) ? response.peers : []) {
            const id = peer?.id || peer?.node;
            if (typeof id === "string" && id && id !== "local") recordShellResult(id, peer);
          }
          for (const row of shellResults.values()) {
            if (row.ok == null) recordShellResult(row.id, { error: "Machine missing from fleet response." });
          }
        } else {
          for (const { id } of targets) {
            try {
              recordShellResult(id, await post(`/${encodeURIComponent(id)}`));
            } catch (error) {
              recordShellResult(id, { error: error.message });
            }
            saveShellResults();
          }
        }
      } catch (error) {
        for (const { id } of targets) recordShellResult(id, { error: `Install not confirmed: ${error.message}` });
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
