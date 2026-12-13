(function (global) {
  "use strict";

  // Setup belongs to the hub, even if this browser remembers a peer. Each
  // optional action commits independently; Continue never applies a selection.
  global.OrqellaOnboarding = function ({ $, state, api, read, Settings, selectModule, selectView, switchNode, moduleUsable, browseApps }) {
    const root = $("onboarding");
    const config = state.info.config;
    const localPage = id => state.localModules.some(m => m.id === id && m.enabled && m.has_page && moduleUsable(m));
    const system = localPage("system");
    const harness = localPage("agent-harness");
    const name = state.info.node?.name || "this computer";
    $("welcomeInventory").textContent = `Your apps run on ${name}. Install ready-made apps (modules) and arrange their cards on a dashboard. You can start without AI or another device.`;
    if (system) {
      $("trySystem").textContent = "Open System";
      $("welcomeExample").textContent = "System is installed. Open it to check live CPU and memory use.";
    }
    if (harness) $("openHarness").textContent = "Open Agent Harness";
    $("welcomeAccess").textContent = Settings.tailnetAccessHint(config.tailnet);
    $("enableDirect").hidden = Boolean(config.tailnet?.enabled);
    if (config.tailnet?.enabled) $("welcomeDirectStatus").textContent = "Direct is enabled. Check its connection in Direct settings.";

    const presets = config.agent_presets || [];
    const picker = $("welcomeAgent");
    picker.add(new Option("Choose an agent…", ""));
    for (const p of presets) {
      if (p.id === "custom") continue;
      picker.add(new Option(p.name + (p.detected ? " · detected" : ""), p.id));
    }
    const selected = () => presets.find(p => p.id === picker.value);
    const needsInstall = p => p?.id === "opencode" && p.detected === false;
    picker.onchange = () => {
      const p = selected();
      const install = needsInstall(p);
      $("useAgent").textContent = install ? "Install OpenCode" : "Use agent";
      $("useAgent").disabled = !p || (!install && p.detected === false);
      $("welcomeAgentHelp").textContent = !p ? "Choosing an agent here only affects Build and background jobs."
        : install ? "Downloads OpenCode, starts its local service and tries to select a free default model."
        : p.detected === false ? `Install and sign in to ${p.name} on ${name}, then reload or use Agent settings.`
        : `Sign in to ${p.name} on ${name} before your first build.`;
    };
    picker.onchange();
    function showAgent(note = "") {
      const agent = state.info.config.agent;
      const label = presets.find(p => p.id === agent?.preset)?.name || "Custom agent";
      $("welcomeAgentPicker").hidden = Boolean(agent?.command) || !presets.length;
      $("buildApp").hidden = !state.info.agent_available;
      const status = !agent?.command ? "" : state.info.agent_available
        ? `${label} selected for Build.` : `${label} is configured but could not be found. Check Agent settings.`;
      $("welcomeAgentStatus").textContent = [status, note].filter(Boolean).join(" ");
    }
    showAgent();

    function bind(id, message, action) {
      const button = $(id);
      button.onclick = async () => {
        const controls = [...root.querySelectorAll("button:enabled,select:enabled")];
        controls.forEach(el => { el.disabled = true; });
        $("welcomeError").hidden = true;
        $("welcomeProgress").textContent = message;
        try {
          await action();
        } catch (error) {
          $("welcomeError").textContent = error.message;
          $("welcomeError").hidden = false;
          $("welcomeError").scrollIntoView({ block: "nearest" });
        } finally {
          controls.forEach(el => { el.disabled = false; });
          $("welcomeProgress").textContent = "";
          if (!root.hidden) {
            const target = !button.closest("[hidden]") ? button
              : id === "enableDirect" ? $("manageDirect") : $("setupAgents");
            target.focus({ preventScroll: true });
          }
        }
      };
    }

    bind("useAgent", "Setting up agent…", async () => {
      const p = selected();
      if (needsInstall(p)) {
        const result = await Settings.installOpenCode();
        state.info = await read("/api/v1/info");
        showAgent(result.warnings?.join(" ") || "OpenCode installed.");
      } else {
        await Settings.saveBuildAgent({ preset: p.id, command: p.command, args: p.args });
        showAgent();
      }
    });
    bind("enableDirect", "Configuring Direct…", async () => {
      const status = await api("/api/v1/tailnet/enable", { method: "POST", body: "{}" });
      if (!status?.enabled) throw new Error(status?.error || "Direct was not confirmed. Check Direct settings.");
      state.tailnetStatus = status;
      $("enableDirect").hidden = true;
      $("welcomeDirectStatus").textContent = Settings.tailnetServing(status)
        ? `Ready. Sign in to Tailscale on your other device and open ${status.serve_url || name}.`
        : `Direct is enabled but not ready. ${status.installed === false ? `Install Tailscale on ${name} and sign in.` : status.error || "Check Tailscale and HTTPS certificates."} Open Direct settings to retry or turn it off.`;
    });

    const destinations = {
      trySystem: () => system ? selectModule("system") : browseApps("System"),
      browseApps: () => browseApps(),
      openHarness: () => harness ? selectModule("agent-harness") : browseApps("Agent Harness"),
      buildApp: () => selectView("build"),
      setupAgents: () => selectView("settings", "agents"),
      manageDirect: () => {
        selectView("settings");
        const section = $("directSettings");
        const heading = section.querySelector("h2");
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        section.scrollIntoView({ block: "start" });
      },
      finishOnboarding: () => selectView("home"),
    };
    for (const [id, navigate] of Object.entries(destinations)) {
      bind(id, "Opening…", async () => {
        if (id !== "finishOnboarding" && !await switchNode("local")) return;
        const result = await api("/api/v1/onboarding/complete", { method: "POST", body: "{}" });
        if (result?.ok !== true) throw new Error(result?.error || "Could not save setup. Try again.");
        state.info.onboarding.completed = true;
        root.hidden = true;
        $("app").inert = false;
        // Let the modal focus trap close before focusing the destination.
        await Promise.resolve();
        navigate();
      });
    }
    root.hidden = false;
    $("app").inert = true;
    $("welcomeTitle").focus();
  };
})(window);
