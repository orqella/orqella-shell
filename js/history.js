(function (global) {
  "use strict";

  const titles = {
    "build.edit": "Agent edit",
    "build.module": "Agent build",
    "module.current": "Current installation",
    "module.install": "Module installed",
    "module.index_install": "Module installed",
    "module.import": "Module imported",
    "module.update": "Module updated",
    "module.checkpoint": "Git checkpoint saved",
    "module.permissions": "Permissions saved",
    "module.config": "Settings saved",
    "module.enable": "Module enabled",
    "module.disable": "Module disabled",
    "module.remove": "Module uninstalled",
    "module.restore": "Code restored",
    "module.restore_data": "Data restored",
    "module.delete_data": "Saved data permanently deleted",
    "module.sidecar.restart": "Sidecar restarted",
    "backup.code": "Previous code saved",
    "backup.data": "Module data retained",
    "peer.module.install": "Module installation requested",
    "peer.update": "Daemon update requested",
    "update.applied": "Daemon updated",
    "update.failed": "Daemon update failed",
    "update.running": "Daemon update in progress",
    "update.pending_restart": "Daemon update awaiting restart",
  };

  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function button(label, run) {
    const el = element("button", "button ghost small-button", label);
    el.type = "button";
    el.onclick = run;
    return el;
  }

  function mount({ container, state, toast, render, defer = false }) {
    const current = state.info?.api?.current || state.info?.api_version;
    if (!container || String(current).split(".")[0] !== "1") return;
    const hub = state.info?.node?.name || state.nodes?.find((node) => node.local)?.name || "this machine";
    const card = element("article", "card flat settings-section");
    const header = element("div", "card-title settings-section-head row wrap spread");
    const refresh = button(defer ? "Show changes" : "Refresh", load);
    header.append(element("h2", "", "Change history"), refresh);
    const body = element("div", "settings-section-body stack-sm");
    const status = element("p", "small muted");
    status.setAttribute("role", "status");
    const list = element("div", "stack-sm");
    body.append(element("p", "small muted", `Serving hub: ${hub} · Local records only`), status, list);
    card.append(header, body);
    container.replaceChildren(card);

    // Settings can be open while a peer is selected. Never resolve a local
    // module ID against that machine, even if it has a module with the same ID.
    function localAction(run) {
      return () => {
        if (state.node !== "local") {
          toast("Select the serving hub", `Choose ${hub} in the machine menu first.`, "bad");
          return;
        }
        run();
      };
    }

    function modules(id, destination) {
      state.settingsModule = id;
      state.settingsTab = "modules";
      render();
      let target = document.getElementById("settingsModuleSelect");
      if (destination === "recovery") {
        target = document.getElementById("showModuleHistory");
        target?.click();
      } else if (destination === "log" && state.settingsModule === id) {
        // Take the user to the log control. Only the existing Show log
        // action should request potentially sensitive sidecar output.
        target = document.querySelector("#settingsModulePanel [data-sidecar-log]") || target;
        const details = target?.closest("details");
        if (details) details.open = true;
      }
      target?.focus();
      target?.scrollIntoView({ block: "center" });
    }

    function row(event, copies) {
      const { action, module: id } = event;
      const item = element("article", "peer-card wrap");
      const main = element("div", "peer-main");
      main.style.overflowWrap = "anywhere";
      main.append(element("b", "", [titles[action], id].filter(Boolean).join(" · ")));
      const who = event.initiator ? `By ${event.initiator}` : "Initiator not recorded";
      main.append(element("small", "", [new Date(event.at).toLocaleString(), event.source, who].join(" · ")));
      if (event.detail) main.append(element("small", "", event.detail));
      const actions = element("div", "machine-actions");
      const installed = id && state.localModules?.find((module) => module.id === id);
      if (action.startsWith("build.")) {
        actions.append(button("Build sessions", localAction(() => {
          document.querySelector('[data-view="build"]')?.click();
          document.getElementById("jobList")?.scrollIntoView({ block: "center" });
        })));
      } else if (action.startsWith("update.") || action === "peer.update") {
        main.append(element("small", "", "No manual rollback here."));
        actions.append(button("Update controls", () => {
          global.OrqellaSettings.openTask("updates");
          const control = document.querySelector('[data-machine-action="local"]');
          control?.focus();
          control?.scrollIntoView({ block: "center" });
        }));
      } else if (installed && !action.startsWith("backup.")) {
        actions.append(button("Module settings", localAction(() => modules(id))));
      }
      if (installed?.backend === "sidecar" && (action === "module.sidecar.restart" || installed.sidecar?.state === "failed")) {
        actions.append(button("Go to sidecar log", localAction(() => modules(id, "log"))));
      }
      if (action === "backup.code") {
        main.append(element("small", "", "Code can be restored. Data migrations are not reversed."));
      } else if (action === "backup.data") {
        main.append(element("small", "", installed ? "Data can be restored separately." : "Reinstall or restore code before restoring data."));
      }
      if (copies.has(id) && !["module.permissions", "module.config", "module.sidecar.restart",
        "module.enable", "module.disable", "module.delete_data"].includes(action)) {
        actions.append(button("Review saved copies", localAction(() => modules(id, "recovery"))));
      }
      item.append(main);
      if (actions.childElementCount) item.append(actions);
      return item;
    }

    async function load() {
      refresh.disabled = true;
      refresh.textContent = "Refresh";
      list.replaceChildren();
      status.hidden = false;
      status.textContent = "Reading local history…";
      try {
        const feed = await global.OrqellaApi.activity.history();
        if (!card.isConnected) return;
        if (!Array.isArray(feed?.events)) throw new Error();
        const events = feed.events.filter((event) => Object.hasOwn(titles, event?.action));
        const copies = new Set(events.filter((event) => event.action.startsWith("backup.")).map((event) => event.module));
        status.textContent = [
          !feed.audit_enabled && "Log Events is off. Audit entries are hidden.",
          feed.partial && "Some local records could not be read.",
          !events.length && "No recent changes found.",
          feed.truncated && `Showing the latest ${events.length} records.`,
          state.node !== "local" && `Select ${hub} to open module or build actions.`,
        ].filter(Boolean).join(" ");
        status.hidden = !status.textContent;
        let shown = 0;
        const more = button("Show more", showMore);
        function showMore() {
          more.remove();
          for (const event of events.slice(shown, shown + 6)) {
            list.append(row(event, copies));
            shown++;
          }
          if (shown < events.length) list.append(more);
        }
        showMore();
      } catch (error) {
        status.textContent = error?.status === 404
          ? "Update the serving hub to view change history."
          : "Could not read local history. Try refreshing.";
      } finally {
        refresh.disabled = false;
      }
    }
    if (!defer) return load();
  }

  global.OrqellaHistory = { mount };
})(window);
