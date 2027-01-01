(function (global) {
  "use strict";

  const feature = "views.approvals.local.v1";
  const root = "/api/v1/views/approvals";
  const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const receiptKeys = ["installation", "id", "generation", "action"];
  function valid(record) {
    return record && receiptKeys.every(key => uuid(record.receipt?.[key]))
      && typeof record.label === "string" && typeof record.created_at === "string"
      && (record.revoked_at === null || typeof record.revoked_at === "string")
      && typeof record.scope?.target?.machine === "string"
      && uuid(record.scope?.owner?.device)
      && ["module", "app", "board"].includes(record.scope?.resource?.kind)
      && typeof (record.scope.resource.id ?? record.scope.resource.mount) === "string";
  }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function mount({ container, state, api, confirm = global.confirm.bind(global) }) {
    if (!container || !state.info?.platform?.features?.includes(feature)) return;
    const machine = state.info.config?.machine_id;
    if (!machine) return;
    const hub = state.nodes?.find(node => node.local)?.name || machine;
    const card = element("article", "card flat settings-section");
    const header = element("div", "card-title settings-section-head row wrap spread");
    const refresh = element("button", "button ghost small-button", "Refresh approvals");
    refresh.type = "button";
    header.append(element("h2", "", "Remembered app access"), refresh);
    const body = element("div", "settings-section-body stack-sm");
    const status = element("p", "small muted", "Checking remembered access…");
    status.setAttribute("role", "status");
    const nativeNotice = element("p", "small bad", "");
    nativeNotice.setAttribute("role", "status");
    nativeNotice.hidden = true;
    const list = element("div", "stack-sm");
    body.append(
      element("p", "small muted", `Serving hub: ${hub} · Approvals made with this sign-in`),
      element("p", "small", "These devices can reopen the reviewed app or board without Home. Revoking ends that access; the app’s own account remains separate."),
      status, nativeNotice, list,
    );
    card.append(header, body);
    container.replaceChildren(card);

    let sequence = 0;
    let writing = false;
    let serverActive = [];
    let serverRevoked = [];
    let nativeSummaries = [];
    let serverError = false;
    let nativeWarning = "";
    let activeRead = null;
    const actionControllers = new Set();
    const busyActions = new Set();

    const current = () => card.isConnected && !card.closest("[hidden]")
      && state.info?.config?.machine_id === machine
      && state.info?.platform?.features?.includes(feature)
      && global.__orqellaSessionReady !== false
      && (typeof state.view !== "string" || (state.view === "settings" && state.settingsTab === "access"));

    function abortRead() {
      if (!activeRead) return;
      try { activeRead.abort(); } catch { /* Ignore. */ }
      activeRead = null;
    }
    function abortActions() {
      for (const controller of [...actionControllers]) {
        actionControllers.delete(controller);
        try { controller.abort(); } catch { /* Ignore. */ }
      }
    }
    function cleanup() {
      abortRead();
      abortActions();
      global.removeEventListener("orqella:navigation", onNavigation);
      unsubscribeRemembered?.();
      unsubscribeRemembered = null;
    }
    const onNavigation = () => {
      abortRead();
      abortActions();
      if (!card.isConnected) cleanup();
    };
    global.addEventListener("orqella:navigation", onNavigation);
    let unsubscribeRemembered = null;

    function nativeHelper() {
      return global.OrqellaRemembered;
    }
    function nativeClient() {
      const helper = nativeHelper();
      if (!helper || typeof helper.client !== "function") return null;
      return helper.client();
    }

    function serverRow(record) {
      const resource = record.scope.resource;
      const kind = { module: "App", app: "Forwarded app", board: "Board" }[resource.kind];
      const destination = resource.id ?? resource.mount;
      const item = element("article", "peer-card machine-row");
      const main = element("div", "peer-main");
      main.style.overflowWrap = "anywhere";
      main.append(element("b", "", record.label || destination),
        element("small", "", `${kind}: ${destination} · ${record.scope.target.machine}`));
      const details = element("details", "small");
      details.append(element("summary", "", "Device details"),
        element("p", "", `Device: ${record.scope.owner.device}`),
        element("p", "", `Approved: ${record.created_at}`));
      main.append(details);
      item.append(main);
      if (record.revoked_at) {
        main.append(element("small", "", `Revoked: ${record.revoked_at}`));
        return item;
      }
      const button = element("button", "button ghost small-button", "Revoke access");
      button.type = "button";
      const outcome = element("p", "small");
      outcome.setAttribute("role", "status");
      main.append(outcome);
      const receipt = Object.freeze(Object.fromEntries(receiptKeys.map(key => [key, record.receipt[key]])));
      button.onclick = async () => {
        if (!current() || writing || !confirm(`Revoke ${record.label || destination} on ${hub}? Its open views will lose access and it will need a new review to reconnect.`)) return;
        if (!current()) return;
        writing = true;
        refresh.disabled = true;
        button.disabled = true;
        ++sequence;
        outcome.textContent = "Revoking access…";
        try {
          const result = await api(`${root}/revoke`, { method: "POST", body: JSON.stringify(receipt) });
          if (!current()) return;
          if (result?.ok !== true) throw new Error("Revocation was not confirmed.");
          outcome.textContent = "Access revoked.";
          button.remove();
        } catch {
          if (!current()) return;
          outcome.textContent = "Revocation was not confirmed. Access may be paused. Check the hub connection and storage, then retry.";
          button.textContent = "Retry revocation";
          button.disabled = false;
        } finally {
          writing = false;
          if (current()) refresh.disabled = false;
        }
      };
      item.append(button);
      return item;
    }

    function nativeRow(item, serverRecord) {
      const helper = nativeHelper();
      const summary = helper.summaryStatus(item);
      const resource = serverRecord?.scope?.resource;
      const moduleId = item.module || (resource?.kind === "module" ? resource.id : "");
      const label = item.label || serverRecord?.label || moduleId || `Approval ${item.action.slice(0, 8)}`;
      const row = element("article", "peer-card machine-row");
      const main = element("div", "peer-main");
      main.style.overflowWrap = "anywhere";
      main.append(element("b", "", label));
      const meta = ["Local remembered app", moduleId && `App: ${moduleId}`,
        serverRecord?.scope?.target?.machine && `Hub: ${serverRecord.scope.target.machine}`]
        .filter(Boolean).join(" · ");
      main.append(element("small", "", meta));
      const details = element("details", "small");
      details.append(element("summary", "", "Device details"), element("p", "", `Action: ${item.action}`));
      if (serverRecord) {
        details.append(
          element("p", "", `Device: ${serverRecord.scope.owner.device}`),
          element("p", "", `Approved: ${serverRecord.created_at}`),
        );
        if (serverRecord.revoked_at) details.append(element("p", "", `Hub revoked: ${serverRecord.revoked_at}`));
      }
      main.append(details);
      main.append(element("p", "small", summary.description));
      if (summary.localLabel && summary.hubLabel) {
        const flags = element("div", "small muted");
        flags.append(
          element("p", "", `Local app data: ${summary.localLabel}`),
          element("p", "", `Hub approval: ${summary.hubLabel}`),
        );
        main.append(flags);
      }
      const outcome = element("p", "small");
      outcome.setAttribute("role", "status");
      const problem = element("p", "small bad");
      problem.setAttribute("role", "alert");
      problem.hidden = true;
      main.append(outcome, problem);
      row.append(main);

      const controls = element("div", "row wrap");
      row.append(controls);
      const canManageLocal = () => current() && state.node === "local" &&
        helper?.localEligible?.(state) === true;
      const setBusy = busy => {
        for (const child of controls.querySelectorAll("button")) child.disabled = busy;
      };
      const add = (text, className, attribute, onClick) => {
        const button = element("button", className, text);
        button.type = "button";
        if (attribute) button.dataset[attribute] = item.action;
        button.onclick = onClick;
        controls.append(button);
        return button;
      };
      const openModal = (name, options) => {
        const helperNow = nativeHelper();
        if (!helperNow || typeof helperNow[name] !== "function") {
          problem.textContent = "Remembered app management is unavailable in this client.";
          problem.hidden = false;
          return;
        }
        if (!canManageLocal()) {
          problem.textContent = "Select this local computer to manage this device-local remembered record.";
          problem.hidden = false;
          return;
        }
        if (helperNow[name](options) === false) {
          problem.textContent = "This remembered-app action is already open or unavailable.";
          problem.hidden = false;
        }
      };

      if (!canManageLocal()) {
        controls.remove();
        main.append(element("p", "small muted", "Select this local computer to manage this device-local remembered record."));
        return row;
      }

      if (item.phase === "remembered") {
        add("Forget", "button ghost small-button", "rememberedForget", () => openModal("openForget", {
          state, action: item.action, label, moduleId,
        }));
      } else if (item.phase === "preparing" || item.phase === "unconfirmed") {
        add("Cancel review", "button ghost small-button", "rememberedCancelPending", () => openModal("openCancelPending", {
          state, action: item.action, label, moduleId,
        }));
      } else if (item.phase === "uncertain") {
        add("Reconcile status", "button ghost small-button", "rememberedReconcile", () => openModal("openReconcile", {
          state, action: item.action, label, moduleId,
        }));
        add("Forget", "button ghost small-button", "rememberedForget", () => openModal("openForget", {
          state, action: item.action, label, moduleId,
        }));
      } else if (item.phase === "pending-forget" || item.phase === "pending-forget-commit" ||
          item.phase === "pending-forget-revoke" || item.phase === "forgotten") {
        if (item.phase !== "local-only" && !(helper?.forgetComplete?.(item))) {
          add("Retry Forget", "button small-button", "rememberedRetryForget", async () => {
            const adapter = nativeClient();
            if (!adapter || !canManageLocal() || busyActions.has(item.action)) return;
            busyActions.add(item.action);
            const controller = new AbortController();
            actionControllers.add(controller);
            setBusy(true);
            refresh.disabled = true;
            outcome.textContent = "Retrying Forget…";
            outcome.className = "small";
            problem.hidden = true;
            problem.textContent = "";
            try {
              const result = await adapter.retryRememberedModuleForget(item.action, controller.signal);
              if (!current() || controller.signal.aborted) return;
              const index = nativeSummaries.findIndex(entry => entry.action === item.action);
              if (index >= 0) {
                nativeSummaries[index] = {
                  ...nativeSummaries[index],
                  phase: result.phase === "forgotten" ? "forgotten"
                    : result.phase === "local-only" ? "local-only" : "pending-forget",
                  localPurgeComplete: result.localPurgeComplete === true,
                  hubRevokeComplete: result.hubRevokeComplete === true,
                };
              }
              renderContent();
            } catch (error) {
              if (!current() || controller.signal.aborted) return;
              outcome.textContent = "";
              problem.textContent = helper?.errorMessage?.(error, "Retry Forget was not confirmed. Check the connection and current status before trying again.")
                || "Retry Forget was not confirmed. Check the connection and current status before trying again.";
              problem.hidden = false;
              setBusy(false);
            } finally {
              actionControllers.delete(controller);
              busyActions.delete(item.action);
              if (current()) refresh.disabled = false;
            }
          });
        }
      }
      if (!controls.children.length) controls.remove();
      return row;
    }

    function renderContent() {
      const helper = nativeHelper();
      const nativeByAction = new Map(nativeSummaries.map(item => [item.action, item]));
      const serverByAction = new Map();
      for (const record of [...serverActive, ...serverRevoked]) serverByAction.set(record.receipt.action, record);
      const activeNative = nativeSummaries.filter(item => !helper?.forgetComplete?.(item));
      const historyNative = nativeSummaries.filter(item => helper?.forgetComplete?.(item));
      const activeServer = serverActive.filter(record => !nativeByAction.has(record.receipt.action));
      const revokedServer = serverRevoked.filter(record => !nativeByAction.has(record.receipt.action));
      const activeRows = [
        ...activeNative.map(item => nativeRow(item, serverByAction.get(item.action))),
        ...activeServer.map(serverRow),
      ];
      const historyRows = [
        ...historyNative.map(item => nativeRow(item, serverByAction.get(item.action))),
        ...revokedServer.map(serverRow),
      ];
      list.replaceChildren(...activeRows);
      if (historyRows.length) {
        const history = element("details", "small");
        history.append(element("summary", "", `Forgotten or revoked approvals (${historyRows.length})`), ...historyRows);
        list.append(history);
      }
      nativeNotice.hidden = !nativeWarning;
      nativeNotice.textContent = nativeWarning ? `Local remembered apps could not be checked. ${nativeWarning}` : "";
      const count = activeNative.length + activeServer.length;
      if (serverError) {
        status.textContent = activeNative.length
          ? "Could not check hub approval history. Local remembered apps on this device are shown below."
          : "Could not check remembered access. Check the connection and hub storage, then refresh.";
      } else {
        status.textContent = count ? `${count} active ${count === 1 ? "approval" : "approvals"}.`
          : "No active remembered approvals for this sign-in.";
      }
    }

    async function load() {
      if (!current() || writing) return;
      abortRead();
      const controller = new AbortController();
      activeRead = controller;
      const read = ++sequence;
      refresh.disabled = true;
      status.textContent = "Checking remembered access…";
      nativeNotice.hidden = true;
      let serverRequest;
      try { serverRequest = Promise.resolve(api(root)); }
      catch { serverRequest = Promise.resolve({}); }
      const serverPromise = serverRequest.then(result => {
        if (!Array.isArray(result?.approvals) || result.approvals.length > 4096
            || !result.approvals.every(valid)) return { ok: false };
        return { ok: true, approvals: result.approvals };
      }, () => ({ ok: false }));
      const adapter = nativeClient();
      const nativePromise = adapter ? (async () => {
        try {
          const availability = await adapter.rememberedModuleAvailability(controller.signal);
          if (controller.signal.aborted) return { aborted: true, supported: false };
          if (!availability?.available) return { supported: false, items: [] };
          const items = await adapter.listRememberedModules(controller.signal);
          return { supported: true, items };
        } catch (error) {
          if (controller.signal.aborted) return { aborted: true, supported: false };
          return { supported: true, items: [], error };
        }
      })() : Promise.resolve({ supported: false, items: [] });
      try {
        const [server, native] = await Promise.all([serverPromise, nativePromise]);
        if (!current() || read !== sequence || controller.signal.aborted || native.aborted) return;
        serverError = !server.ok;
        serverActive = server.ok ? server.approvals.filter(record => !record.revoked_at) : [];
        serverRevoked = server.ok ? server.approvals.filter(record => record.revoked_at) : [];
        nativeWarning = native.error
          ? nativeHelper()?.errorMessage?.(native.error, "Could not check local remembered apps.") || "Could not check local remembered apps."
          : "";
        nativeSummaries = native.supported && !native.error ? native.items : [];
        renderContent();
      } finally {
        if (activeRead === controller) activeRead = null;
        if (current() && read === sequence) refresh.disabled = false;
      }
    }
    refresh.onclick = load;
    container.__orqellaApprovalsRefresh = () => {
      if (current()) return load();
    };
    if (global.OrqellaRemembered?.subscribe) {
      unsubscribeRemembered = global.OrqellaRemembered.subscribe(() => {
        if (!card.isConnected) {
          cleanup();
          return;
        }
        if (current()) void load();
      });
    }
    return load();
  }

  global.OrqellaApprovals = Object.freeze({ mount });
})(typeof window !== "undefined" ? window : globalThis);
