(function (global) {
  "use strict";

  let state;
  let $;
  let host;
  let instanceTabs;
  let releaseInactiveViews;
  let returnFromApp;
  let peerEnded;
  let appRequest;
  let updateTitle;
  let ModuleOrigins;
  const bindings = new Map();
  const frameOrigins = new Map();
  const startups = new Map();

  function install(ctx) {
    ({ state, $, host, instanceTabs, releaseInactiveViews, returnFromApp, peerEnded, updateTitle } = ctx);
    ModuleOrigins = host.createOriginPolicy(global.OrqellaClient);
    if (!state.moduleBrokers) state.moduleBrokers = new Map();
  }

  function moduleById(id) {
    return state.modules.find((entry) => entry.id === id) || null;
  }

  function moduleOriginFor(module) {
    return ModuleOrigins ? ModuleOrigins.originFor(module) : "";
  }

  function moduleFrameSrc(module, surface, path, nonce) {
    return host.moduleFrameUrl(frameOrigins.get(nonce), module, surface, path || "/", nonce);
  }

  function moduleFrameSandbox(module) {
    return ModuleOrigins ? ModuleOrigins.sandbox(Boolean(moduleOriginFor(module))) : "allow-scripts allow-forms allow-popups";
  }

  function moduleUsable(module) {
    return ModuleOrigins ? ModuleOrigins.usable(module) : true;
  }

  function moduleMessageAllowed(module, origin, nonce) {
    return frameOrigins.get(nonce)?.messageOriginAllowed(module, origin) === true;
  }

  function frameTargetOrigin(frame, surface, id) {
    const module = frameModule(surface, id);
    const origin = frameOrigins.get(frame.dataset.frameNonce)?.messageOrigin(module);
    return !origin || origin === "null" ? "*" : origin;
  }

  function configureModuleFrame(frame, module) {
    if (!frame) return;
    frame.setAttribute("sandbox", moduleFrameSandbox(module));
  }

  function cleanModuleInnerPath(value) {
    return host.cleanModuleInnerPath(value);
  }

  function closeModuleBroker(surface, id) {
    const key = frameKey(surface, id);
    state.moduleBrokers.get(key)?.close();
    state.moduleBrokers.delete(key);
  }

  function disconnectFrame(surface, id) {
    const key = frameKey(surface, id);
    startups.get(key)?.close();
    startups.delete(key);
    state.releasePicker?.(surface, id);
    closeModuleBroker(surface, id);
    state.readyFrames.delete(key);
    state.framePorts.get(key)?.close();
    state.framePorts.delete(key);
  }

  function releaseFrame(surface, id) {
    const key = frameKey(surface, id);
    const frame = surface === "page" ? $("moduleFrame")
      : state.settingsFrames.get(id);
    frameOrigins.delete(frame?.dataset.frameNonce);
    const binding = bindings.get(key);
    binding?.stop();
    binding?.notice?.remove();
    binding?.pauseNotice?.remove();
    bindings.delete(key);
    disconnectFrame(surface, id);
  }

  function frameModule(surface, id) {
    const binding = bindings.get(frameKey(surface, id));
    return binding ? binding.current : moduleById(id);
  }

  function bindAccess(frame, surface, module, nonce) {
    if (!module) return;
    const { id } = module;
    const key = frameKey(surface, id);
    const machine = module.remote_node || "local";
    const target = global.OrqellaApi.target(machine);
    const binding = { current: module };
    const active = () => bindings.get(key) === binding && frame.isConnected &&
      frame.dataset.frameNonce === nonce && state.node === machine;
    function notice(message) {
      binding.current = null;
      binding.pauseNotice?.remove();
      binding.pauseNotice = null;
      disconnectFrame(surface, id);
      if (surface === "page") $("moduleLoading").hidden = true;
      binding.notice?.remove();
      const row = binding.notice = document.createElement("div");
      row.className = "module-disconnected";
      row.setAttribute("role", "status");
      row.textContent = message;
      frame.before(row);
      return row;
    }
    binding.stop = host.observeModule(target, module, surface, {
      paused() {
        if (!active() || !binding.current || binding.pauseNotice) return;
        state.framePorts.get(key)?.pause();
        state.moduleBrokers.get(key)?.pause();
        const row = binding.pauseNotice = document.createElement("div");
        row.className = "module-disconnected";
        row.setAttribute("role", "status");
        row.textContent = "Connection interrupted. Module access paused while reconnecting…";
        frame.before(row);
      },
      grants(next) {
        if (!active()) return;
        const resuming = !!binding.pauseNotice;
        if (resuming) {
          binding.pauseNotice.remove();
          binding.pauseNotice = null;
          if (!binding.hidden) {
            state.framePorts.get(key)?.resume();
            state.moduleBrokers.get(key)?.resume();
          }
        }
        const previous = binding.current;
        binding.current = next;
        const index = state.modules.findIndex(item => item.id === next.id &&
          (item.instance_id === previous.instance_id || item.instance_id === next.instance_id));
        if (index >= 0) state.modules[index] = next;
        global.OrqellaSettings?.refreshAccess?.(next);
        state.moduleBrokers.get(key)?.updateSocketToken(next.ws_token);
        sendContextTo(frame, id, surface);
        if (resuming && !binding.hidden) frame.contentWindow?.postMessage({ type: "orqella:ping", nonce }, frameTargetOrigin(frame, surface, id));
      },
      unavailable(withdrawal) {
        if (!active()) return;
        if (withdrawal) return peerEnded(machine, withdrawal);
        notice(`${module.name} was disabled or removed.`);
        frame.src = "about:blank";
        frame.hidden = true;
      },
      replaced(offer) {
        if (!active()) return;
        const row = notice(`Disconnected · ${module.name} ${offer.version} available. Copy any unsaved work.`);
        const button = document.createElement("button");
        button.className = "button small-button";
        button.textContent = "Reopen";
        button.onclick = async () => {
          if (!confirm(`Open ${module.name} ${offer.version}? Unsaved work in this view will be lost.`)) return;
          button.disabled = true;
          try {
            const next = await offer.review();
            if (!active() || row !== binding.notice) return;
            if (!moduleUsable(next)) throw new Error("Module isolation unavailable.");
            const index = state.modules.findIndex(item => item.id === id);
            if (index < 0) throw new Error("Refresh the module list first.");
            state.modules[index] = next;
            // A previous document must never receive a new release's private
            // link. Start the replacement at its own entry point.
            if (surface === "page") {
              state.modulePath = "";
              frame.dataset.module = `${machine === "local" ? "" : machine + ":"}${id}|`;
            }
            const fresh = setFrameNonce(frame, surface, id);
            configureModuleFrame(frame, next);
            frame.src = moduleFrameSrc(next, surface, "/", fresh);
          } catch (error) {
            row.firstChild.textContent = `Disconnected · ${error.message}`;
            button.disabled = false;
          }
        };
        row.append(button);
      },
    });
    bindings.set(key, binding);
  }

  // Detaching an iframe alone does not close the shell's end of its ports,
  // in-flight broker requests, or WebSockets. Release them before replacing DOM.
  function releaseSurface(surface) {
    const frames = state.settingsFrames;
    for (const id of frames.keys()) releaseFrame(surface, id);
    frames.clear();
  }

  function updateSettingsVisibility() {
    for (const [id, frame] of state.settingsFrames) {
      const key = frameKey("settings", id);
      const binding = bindings.get(key);
      if (!binding) continue;
      const hidden = state.view !== "settings" || !!frame.closest("#settingsView")?.hidden ||
        !!frame.closest("[data-settings-page]")?.hidden ||
        !!frame.closest("[data-app-settings]")?.hidden;
      if (!!binding.hidden === hidden) continue;
      binding.hidden = hidden;
      if (hidden) {
        state.releasePicker?.("settings", id);
        state.framePorts.get(key)?.pause();
        state.moduleBrokers.get(key)?.pause();
      } else if (!binding.pauseNotice && binding.current) {
        state.framePorts.get(key)?.resume();
        state.moduleBrokers.get(key)?.resume();
        sendSettingsContext(id);
        frame.contentWindow?.postMessage({ type: "orqella:ping", nonce: frame.dataset.frameNonce },
          frameTargetOrigin(frame, "settings", id));
      }
    }
  }

  function frameKey(surface, id) {
    return `${surface}:${id}`;
  }

  function newFrameNonce() {
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function trackStartup(frame, surface, id, nonce) {
    const key = frameKey(surface, id);
    const loading = surface === "page" && $("moduleLoading");
    let row;
    function clear() {
      if (loading) loading.hidden = true;
      row?.remove();
      row = null;
    }
    const tracker = host.surfaceStartup(({ type }) => {
      if (type === "progress") return;
      clear();
      const module = frameModule(surface, id);
      if (!module) return;
      if (type === "loading" && loading) {
        loading.textContent = `Opening ${module.name}…`;
        loading.hidden = false;
      }
      if (type !== "timeout" && type !== "error") return;
      if (!frameNonceMatches(frame, surface, id, nonce)) return;
      row = document.createElement("div");
      row.className = "module-disconnected";
      row.setAttribute("role", "status");
      row.textContent = type === "timeout" ? `${module.name} hasn’t responded yet.` : `Couldn’t load ${module.name}.`;
      const retry = document.createElement("button");
      retry.className = "button small-button";
      retry.textContent = "Retry";
      retry.onclick = () => {
        if (!row?.isConnected || !frameNonceMatches(frame, surface, id, nonce)) return;
        if (!confirm(`Restart ${module.name} at its entry page? Unsaved work in this view will be lost.`)) return;
        const current = frameModule(surface, id);
        if (!current || !host.sameModuleDocument(module, current)) return;
        if (surface === "page") {
          state.modulePath = "";
          frame.dataset.module = `${current.remote_node ? current.remote_node + ":" : ""}${id}|`;
        }
        const fresh = setFrameNonce(frame, surface, id);
        frame.src = moduleFrameSrc(current, surface, "/", fresh);
      };
      row.append(retry);
      frame.before(row);
    });
    startups.set(key, { ...tracker, close() { tracker.stop(); clear(); } });
    tracker.start();
  }

  function setFrameNonce(frame, surface, id) {
    if (frame.dataset.frameId) {
      const previousSurface = frame.dataset.frameSurface || surface;
      const previousId = frame.dataset.frameId;
      releaseFrame(previousSurface, previousId);
    }
    const nonce = newFrameNonce();
    // A worker and its browser storage belong to this document only. Never
    // let a new mount reuse the previous installation's isolated origin.
    frameOrigins.set(nonce, host.createOriginPolicy(global.OrqellaClient));
    frame.dataset.frameNonce = nonce;
    frame.dataset.frameSurface = surface;
    frame.dataset.frameId = id;
    delete frame.dataset.documentId;
    frame.hidden = false;
    bindAccess(frame, surface, moduleById(id), nonce);
    trackStartup(frame, surface, id, nonce);
    // A document change invalidates readiness and the private context port.
    // Ping the replacement document for a fresh frame-ready instead of
    // assuming the previous document still owns the iframe.
    if (!frame.dataset.frameGuard) {
      frame.dataset.frameGuard = "1";
      frame.addEventListener("load", () => {
        const surface = frame.dataset.frameSurface || "";
        const id = frame.dataset.frameId || "";
        try {
          frame.contentWindow?.postMessage(
            { type: "orqella:ping", nonce: frame.dataset.frameNonce || "" },
            frameTargetOrigin(frame, surface, id),
          );
        } catch (_) {}
      });
    }
    state.readyFrames.delete(frameKey(surface, id));
    return nonce;
  }

  function frameNonceMatches(frame, surface, id, nonce) {
    if (!nonce || !frame?.isConnected || frame.dataset.frameNonce !== nonce) return false;
    if (bindings.get(frameKey(surface, id))?.current === null) return false;
    if (surface === "page") return frame === $("moduleFrame") && frame.dataset.frameId === id;
    return surface === "settings" && state.settingsFrames.get(id) === frame;
  }

  function moduleContext(id, surface) {
    const module = frameModule(surface, id);
    if (!module) return null;
    const target = module.remote_node || "local";
    const node = state.nodes.find(entry => entry.id === target);
    if (!node) return null;
    const client = window.OrqellaClient?.client || "browser";
    const context = host.moduleContext({ module, node, surface, client, theme: currentTheme(), isolated: Boolean(moduleOriginFor(module)),
      instances: state.info?.platform?.features?.includes("modules.instances") });
    if (context.instances && instanceTabs) context.instances.tabs = 1;
    return context;
  }

  function currentTheme() {
    const selectedTheme = state.info?.themes?.find((theme) => theme.id === state.info?.config?.theme)
      || state.info?.themes?.[0]
      || { id: "nocturne", color_scheme: "dark" };
    return { ...selectedTheme, stamp: state.info?.theme_stamp };
  }

  function sendContextTo(frame, id, surface) {
    if (!frame?.contentWindow || !state.readyFrames.has(frameKey(surface, id))) return;
    const key = frameKey(surface, id);
    if (bindings.get(key)?.pauseNotice || bindings.get(key)?.hidden) return;
    const context = moduleContext(id, surface);
    if (!context) return releaseFrame(surface, id);
    const nonce = frame.dataset.frameNonce || "";
    const policy = frameOrigins.get(nonce);
    if (!policy) return;
    let entry = state.framePorts?.get(key);
    if (!entry || entry.nonce !== nonce) {
      entry?.close();
      const module = frameModule(surface, id);
      const target = module.remote_node || "local";
      const startup = startups.get(key);
      entry = host.openModuleChannel({
        frame, nonce, origin: policy.messageOrigin(module),
        onReady: startup?.ready,
        isCurrent: () => {
          const active = frameModule(surface, id);
          return active?.enabled && active.version === module.version &&
            (active.remote_node || "local") === target && state.framePorts.get(key) === entry &&
            frameNonceMatches(frame, surface, id, nonce);
        },
        request: (message, signal) => state.frameMessage(frame, surface, id, message, signal),
      });
      const unregister = window.OrqellaClient?.registerFrame?.({
        frame, kind: "module", origin: policy.messageOrigin(module),
      });
      if (unregister) entry.signal.addEventListener("abort", unregister, { once: true });
      state.framePorts?.set(key, entry);
    }
    entry.update(context, frameModule(surface, id).grant_ids);
    if (!frame.dataset.documentId) startups.get(key)?.ready();
  }

  function sendContext() {
    const frame = $("moduleFrame");
    if (!frame.contentWindow || !state.module) return;
    sendContextTo(frame, state.module, "page");
  }

  function sendSettingsContext(id) {
    const frame = state.settingsFrames.get(id);
    if (!frame) return;
    sendContextTo(frame, id, "settings");
  }

  function sendThemeContext() {
    if (state.module) sendContextTo($("moduleFrame"), state.module, "page");
    instanceTabs?.updateTheme(currentTheme());
    global.OrqellaDashboard.updateTheme(currentTheme());
    for (const [id, frame] of state.settingsFrames) sendContextTo(frame, id, "settings");
  }

  function handleModuleTransport(target, message, port) {
    const { id, surface, frame, nonce } = target;
    const binding = bindings.get(frameKey(surface, id));
    if (binding?.pauseNotice || binding?.hidden) return port?.close();
    const module = frameModule(surface, id);
    const policy = frameOrigins.get(nonce);
    const origin = policy?.originFor(module);
    if (!origin || !module?.enabled || message.nonce !== nonce || message.module !== id ||
        !frameNonceMatches(frame, surface, id, nonce)) return port?.close();
    const key = frameKey(surface, id);
    if (message.type === "orqella:module-bootstrap-error") return startups.get(key)?.failed();
    if (message.type === "orqella:module-bootstrap" && state.readyFrames.delete(key)) {
      state.releasePicker?.(surface, id);
      state.framePorts.get(key)?.close();
      state.framePorts.delete(key);
      startups.get(key)?.start();
    }
    let entry = state.moduleBrokers.get(key);
    if (!entry || entry.nonce !== nonce) {
      entry?.close();
      entry = host.createModuleBroker({
        module, origin, surface, nonce,
        isCurrent: () => {
          const active = frameModule(surface, id);
          return state.moduleBrokers.get(key) === entry && frameNonceMatches(frame, surface, id, nonce) &&
            host.sameModuleDocument(module, active) && policy.originFor(active) === origin;
        },
      });
      state.moduleBrokers.set(key, entry);
    }
    entry.receive(message, port);
  }

  // Stop a full app when the shell is no longer displaying it.
  //
  // The app frame is kept mounted while it is visible so switching between an
  // app and its in-app routes stays fast. Once the user goes back to the
  // dashboard or a module, however, the hidden document must be unloaded:
  // otherwise its timers, WebSockets, media, and animations keep running in a
  // webview that is merely hidden. On WebKitGTK that can keep a core busy and
  // eventually abort the web process.
  function unloadAppFrame() {
    appRequest?.abort();
    appRequest = null;
    const frame = $("appFrame");
    if (!frame) return;
    $("appLoading").hidden = true;
    $("appLoading").querySelector(".app-loading-spinner").hidden = false;
    $("appRetry").hidden = true;
    $("appRetry").disabled = false;
    $("appRetry").onclick = null;
    frame.classList.remove("app-frame-loading");
    const src = frame.getAttribute("src") || "";
    if (!src || src === "about:blank") return;
    frame.removeAttribute("allow");
    frame.src = "about:blank";
  }

  function unloadModuleFrame() {
    const frame = $("moduleFrame");
    if (!frame) return;
    const src = frame.getAttribute("src") || "";
    if ((!src || src === "about:blank") && !frame.dataset.frameId) return;
    const surface = frame.dataset.frameSurface || "page";
    const id = frame.dataset.frameId || "";
    if (id) releaseFrame(surface, id);
    frame.dataset.module = "";
    frame.dataset.frameNonce = "";
    frame.dataset.frameId = "";
    frame.dataset.frameSurface = "";
    // Discard the old browsing context instead of adding a blank page to
    // its history. Back must never reload a launcher behind the app.
    const parent = frame.parentNode, next = frame.nextSibling;
    frame.remove();
    frame.src = "about:blank";
    parent?.insertBefore(frame, next);
  }

  function retireSession() {
    if (!state) return;
    global.OrqellaDashboard.unmount();
    unloadAppFrame();
    unloadModuleFrame();
    const mounted = [...state.settingsFrames.values()];
    releaseSurface("settings");
    for (const frame of mounted) frame.remove();
  }

  async function openApp(payload, { retry, caller } = {}) {
    caller?.throwIfAborted();
    unloadAppFrame();
    const controller = appRequest = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    caller?.addEventListener("abort", cancel, { once: true });
    const loading = $("appLoading");
    const button = $("appRetry");
    let shown = false;
    const previous = { node: state.node, view: state.view, module: state.module, settingsTab: state.settingsTab };
    function takeOver({ title }) {
      // The app now owns the launch. Disposing the source page must not
      // cancel it, but further shell navigation always does.
      caller?.removeEventListener("abort", cancel);
      shown = true;
      state.app = { title, mount: payload.mount, node: payload.node };
      updateTitle?.();
      global.OrqellaStore.saveViewState(state);
      releaseInactiveViews();
      unloadModuleFrame();
      $("appSurface").hidden = false;
      $("coreView").hidden = $("moduleHost").hidden = true;
    }
    try {
      const { presentApp } = await import("./apps.js");
      if (global.OrqellaClient?.appWindows && global.OrqellaClient.openApp) {
        // The window belongs to Desktop after acceptance. Keep the launcher
        // mounted; closing a window must never navigate the dashboard.
        await presentApp(payload, { hub: global.OrqellaApi, info: state.info, signal });
        return;
      }
      await presentApp(payload, {
        hub: global.OrqellaApi, info: state.info, signal,
        onNative: takeOver,
        onReturn() {
          if (!signal.aborted && appRequest === controller) returnFromApp(previous);
        },
        show({ title }) {
          takeOver({ title });
          $("appLoadingText").textContent = `Opening ${title}…`;
          loading.hidden = false;
          const frame = $("appFrame");
          frame.classList.add("app-frame-loading");
          return frame;
        },
      });
      if (signal.aborted || !shown) return;
      loading.hidden = true;
      $("appFrame").classList.remove("app-frame-loading");
    } catch (error) {
      if (signal.aborted) return;
      if (!shown) {
        if (!retry || !(window.OrqellaClient?.openApp || window.OrqellaClient?.appUnavailable)) throw error;
        takeOver({ title: payload.title });
        loading.hidden = false;
      }
      loading.querySelector(".app-loading-spinner").hidden = true;
      $("appLoadingText").textContent = error.message;
      if (retry) {
        button.hidden = false;
        button.onclick = () => {
          if (signal.aborted) return;
          button.disabled = true;
          retry();
        };
        button.focus();
      }
    } finally {
      caller?.removeEventListener("abort", cancel);
    }
  }

  function frameTarget(source) {
    if (source === $("moduleFrame").contentWindow && state.module) {
      return {
        id: state.module,
        surface: "page",
        nonce: $("moduleFrame").dataset.frameNonce || "",
        frame: $("moduleFrame"),
      };
    }
    for (const [id, frame] of state.settingsFrames) {
      if (frame.contentWindow === source) {
        return { id, surface: "settings", nonce: frame.dataset.frameNonce || "", frame };
      }
    }
    return null;
  }

  global.OrqellaFrames = {
    updateSettingsVisibility,
    install,
    frameKey,
    frameModule,
    newFrameNonce,
    setFrameNonce,
    frameNonceMatches,
    moduleFrameSrc,
    moduleFrameSandbox,
    moduleUsable, currentTheme,
    cleanModuleInnerPath,
    moduleMessageAllowed,
    configureModuleFrame,
    handleModuleTransport,
    closeModuleBroker,
    releaseFrame,
    releaseSurface,
    retireSession,
    moduleContext,
    sendContextTo,
    sendContext,
    sendSettingsContext,
    sendThemeContext,
    openApp,
    unloadAppFrame,
    unloadModuleFrame,
    frameTarget,
  };
})(typeof window !== "undefined" ? window : globalThis);
