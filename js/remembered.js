(function (global) {
  "use strict";

  // Distinct local Linux Desktop remembered-module management UI. This is
  // not the forwarded-app openApp/focusApp path and never advertises the
  // forwarded-app destination feature.
  const FEATURE = "views.approvals.local.v1";
  const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const COPIES = {
    keychain_unavailable: "Remembered access isn’t available because the system keychain is locked or unavailable. Approval was not confirmed. Unlock or open your keyring, then check status before trying again, or open the app normally.",
    cleanup_pending: "Keychain cleanup is still pending. The operation did not complete; check status or Access & devices before trying again.",
    uncertain_commit: "Approval could not be confirmed. Check status before trying again; do not repeat confirmation.",
    review_expired: "This permission review expired. Confirmation was not accepted here; check remembered status before starting a new review.",
    review_changed: "This review changed before it could be confirmed. The operation did not complete here; check status before trying again.",
    connection_changed: "The dashboard session or computer changed. The operation’s status couldn’t be confirmed; check remembered status before trying again.",
    not_remembered: "This app is not remembered on this device.",
    ambiguous: "More than one remembered approval matches this app. Choose the exact approval.",
    forget_pending: "Forget is still pending. Retry to finish local cleanup and hub revocation.",
    unsupported: "Remembered app windows are not available on this computer or connection.",
    unavailable: "Remembered access is temporarily unavailable. Check the connection and try again.",
    invalid_input: "This app or review request is invalid.",
    storage_unavailable: "Local remembered-access storage is unavailable. The operation’s status couldn’t be confirmed; check remembered status before trying again.",
    storage_corrupt: "Local remembered-access storage could not be read safely. The operation’s status couldn’t be confirmed; check remembered status before trying again.",
    invalid_state: "This remembered-app operation is not available in its current state.",
    not_found: "That remembered approval was not found on this device.",
    identity_mismatch: "This approval belongs to a different hub identity. Check status before trying again.",
    denied: "The hub denied this operation.",
    hidden_purge_unavailable: "Local app data could not be cleared. Forget is not complete; check Access & devices and retry.",
    window_unavailable: "The native app window could not be opened. Check the app and try again.",
    profile_unavailable: "The app-window profile is unavailable. Close other remembered windows or restart Orqella, then try again.",
    listener_unavailable: "The native app-window service is unavailable. Restart Orqella and try again.",
    not_pending_review: "This review is no longer pending. Check status before trying again; do not repeat confirmation.",
    unauthorized: "The Dashboard session is not authorized.",
    internal: "Remembered access could not complete. Check the status before trying again.",
  };

  const listeners = new Set();
  const readControllers = new Set();
  let active = null;
  let modalBound = false;
  let navigationGeneration = 0;

  const el = (tag, className = "", text = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  function button(label, className, id = "") {
    const node = el("button", className, label);
    node.type = "button";
    if (id) node.id = id;
    return node;
  }

  function paragraph(text, className = "small") {
    return el("p", className, text);
  }

  function nativeClient() {
    const adapter = global.OrqellaClient;
    if (!adapter || adapter.rememberedModuleViews !== true || adapter.client !== "desktop") return null;
    if (typeof adapter.rememberedModuleAvailability !== "function" ||
        typeof adapter.listRememberedModules !== "function" ||
        typeof adapter.statusRememberedModule !== "function" ||
        typeof adapter.reviewRememberedModule !== "function" ||
        typeof adapter.confirmRememberedModule !== "function" ||
        typeof adapter.reconcileRememberedModule !== "function" ||
        typeof adapter.cancelRememberedModule !== "function" ||
        typeof adapter.openRememberedModule !== "function" ||
        typeof adapter.forgetRememberedModule !== "function" ||
        typeof adapter.retryRememberedModuleForget !== "function") return null;
    return adapter;
  }

  function hasFeature(state) {
    return state?.info?.platform?.features?.includes(FEATURE) === true;
  }

  function capable(state) {
    return Boolean(nativeClient()) && hasFeature(state) && global.__orqellaSessionReady !== false;
  }

  function localEligible(state) {
    return capable(state) && state?.node === "local";
  }

  function modalContext(state, scope, moduleId = "") {
    return {
      hub: state?.info?.config?.machine_id || "",
      node: state?.node,
      view: state?.view,
      settingsTab: state?.settingsTab,
      settingsModule: state?.settingsModule,
      app: state?.app,
      scope,
      moduleId,
    };
  }

  function actionModalContext(state, moduleId) {
    return state?.settingsTab === "access"
      ? modalContext(state, "access", moduleId || "")
      : modalContext(state, "app", moduleId || state?.settingsModule || "");
  }

  function contextMatches(state, context) {
    if (!state || !context || global.__orqellaSessionReady === false) return false;
    if ((state.info?.config?.machine_id || "") !== context.hub) return false;
    if (state.node !== context.node) return false;
    if (state.view !== context.view || state.settingsTab !== context.settingsTab) return false;
    if (state.settingsModule !== context.settingsModule || state.app !== context.app) return false;
    if (context.scope === "app" &&
        (state.view !== "settings" || state.settingsTab !== "modules" || state.settingsModule !== context.moduleId)) return false;
    if (context.scope === "access" &&
        (state.view !== "settings" || state.settingsTab !== "access" || state.node !== "local")) return false;
    if (context.scope === "launch" && state.node !== "local") return false;
    return true;
  }

  function errorMessage(error, fallback = "") {
    const code = typeof error?.code === "string" ? error.code : "";
    if (code && Object.hasOwn(COPIES, code)) return COPIES[code];
    if (error?.name === "AbortError") return "The operation was cancelled.";
    if (error?.name === "TimeoutError") return "The operation timed out. Check the connection and current status before trying again.";
    return fallback || "Remembered access operation failed. Check the connection and try again.";
  }

  function failed(error, fallback = "") {
    const code = typeof error?.code === "string" ? error.code : "";
    return Object.assign(new Error(errorMessage(error, fallback)), code ? { code } : {});
  }

  function abortException() {
    const error = new Error("The operation was cancelled.");
    error.name = "AbortError";
    return error;
  }

  function forgetComplete(value) {
    if (!value || value.localPurgeComplete !== true || value.hubRevokeComplete !== true) return false;
    return value.phase === "forgotten";
  }

  function summaryStatus(summary) {
    const phase = summary?.phase;
    const local = summary?.localPurgeComplete === true;
    const hub = summary?.hubRevokeComplete === true;
    const complete = phase === "forgotten" && local && hub;
    const localLabel = local ? "Cleared on this device" : "Cleanup pending";
    const hubLabel = hub ? "Hub approval revoked" : "Hub revocation pending";
    switch (phase) {
      case "remembered":
        return { label: "Remembered", chip: "ok", complete: false,
          description: "Remembered on this device. Closing windows does not revoke it; Forget clears local drafts, access and data on this device and revokes the hub approval." };
      case "preparing":
      case "unconfirmed":
        return { label: "Review pending", chip: "warn", complete: false,
          description: "This review has not been confirmed. It is not remembered yet." };
      case "uncertain":
        return { label: "Unconfirmed", chip: "warn", complete: false,
          description: "Approval outcome is unconfirmed. Check status before trying again; confirmation is not repeated." };
      case "pending-forget":
      case "pending-forget-commit":
      case "pending-forget-revoke":
        return { label: complete ? "Forgotten" : "Forget pending", chip: complete ? "ok" : "warn", complete,
          localLabel, hubLabel,
          description: complete ? "Forgotten on this device and hub approval revoked."
            : local && !hub ? "Cleared on this device; hub revocation pending."
            : !local && hub ? "Hub approval revoked; local cleanup pending."
            : "Forget pending: local cleanup and hub revocation are not complete." };
      case "local-only":
        return { label: "Local-only record", chip: "warn", complete: false,
          description: "Local-only old record: local access was cleared, but hub revocation was not verified. This is not complete Forget." };
      case "forgotten":
        return { label: complete ? "Forgotten" : "Forget incomplete", chip: complete ? "ok" : "warn", complete,
          localLabel, hubLabel,
          description: complete ? "Forgotten on this device and hub approval revoked."
            : "Forget incomplete: local cleanup or hub revocation is not verified." };
      default:
        return { label: "Unknown state", chip: "warn", complete: false,
          description: "Remembered access state is unknown." };
    }
  }

  function forgetStatus(forget) {
    const local = forget?.localPurgeComplete === true;
    const hub = forget?.hubRevokeComplete === true;
    const localLabel = local ? "Cleared on this device" : "Cleanup pending";
    const hubLabel = hub ? "Hub approval revoked" : "Hub revocation pending";
    if (forget?.phase === "local-only") {
      return { label: "Local-only record", chip: "warn", complete: false, localLabel, hubLabel,
        description: "Local-only old record: local access was cleared, but hub revocation was not verified. This is not complete Forget." };
    }
    if (forgetComplete(forget)) {
      return { label: "Forgotten", chip: "ok", complete: true, localLabel, hubLabel,
        description: "Forgotten on this device and hub approval revoked." };
    }
    return { label: "Forget pending", chip: "warn", complete: false, localLabel, hubLabel,
      description: local && !hub ? "Cleared on this device; hub revocation pending."
        : !local && hub ? "Hub approval revoked; local cleanup pending."
        : "Forget pending: local cleanup and hub revocation are not complete." };
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function notifyChanged() {
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* A stale view cannot break other consumers. */ }
    }
    try { global.dispatchEvent(new Event("orqella:remembered-changed")); } catch { /* Ignore. */ }
  }

  function trackRead(controller) {
    readControllers.add(controller);
    return () => readControllers.delete(controller);
  }

  function abortReads() {
    navigationGeneration += 1;
    for (const controller of [...readControllers]) {
      readControllers.delete(controller);
      try { controller.abort(); } catch { /* Ignore. */ }
    }
    retireModalForNavigation();
  }

  function utf8Length(value) {
    let bytes = 0;
    for (const character of value) {
      const code = character.codePointAt(0);
      bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
  }

  function safeLabel(value) {
    return typeof value === "string" && value.length > 0 && utf8Length(value) <= 200 &&
      !/[\u0000-\u001f\u007f-\u009f]/.test(value) ? value : undefined;
  }

  function modalRoot() {
    return document.getElementById("rememberedModal");
  }

  function showModal(state) {
    const root = modalRoot();
    if (!root || !ensureModal()) return false;
    active = state;
    root.hidden = false;
    renderModal();
    return true;
  }

  function closeModal() {
    const root = modalRoot();
    const current = active;
    active = null;
    if (current?.controller && !current.controller.signal.aborted) {
      try { current.controller.abort(); } catch { /* Ignore. */ }
    }
    if (!root) return;
    root.hidden = true;
    const body = document.getElementById("rememberedBody");
    const actions = document.getElementById("rememberedActions");
    const error = document.getElementById("rememberedError");
    if (body) body.replaceChildren();
    if (actions) actions.replaceChildren();
    if (error) error.textContent = "";
  }

  function retireModalForNavigation() {
    const session = active;
    if (!session) return;
    session.stale = true;
    if (session.kind === "chooser") {
      session.onCancel?.();
      return;
    }
    if (session.busy || session.lockClose) {
      // A confirm/cancel/reconcile/forget/open mutation may already be in
      // flight. Retire the stale dialog without replaying or falsely rolling
      // back; handlers notify status refresh after the exact result settles.
      closeModal();
      return;
    }
    const adapter = nativeClient();
    const action = session.action;
    const cleanupPendingReview = session.kind === "review" || session.kind === "cancel-confirm";
    closeModal();
    if (cleanupPendingReview && adapter) bestEffortCancel(adapter, action);
  }

  function closeRequested() {
    if (!active) return;
    if (active.lockClose) return;
    if (typeof active.onCancel === "function") active.onCancel();
    else closeModal();
  }

  function ensureModal() {
    const root = modalRoot();
    if (!root) return false;
    if (modalBound) return true;
    modalBound = true;
    let backdropPress = false;
    root.addEventListener("pointerdown", (event) => {
      backdropPress = event.target === root;
    });
    root.addEventListener("pointercancel", () => {
      backdropPress = false;
    });
    root.addEventListener("click", (event) => {
      const shouldClose = backdropPress && event.target === root;
      backdropPress = false;
      if (shouldClose) closeRequested();
    });
    const close = document.getElementById("rememberedClose");
    if (close) close.onclick = () => closeRequested();
    return true;
  }

  function addAction(actions, s, { id, label, className, onClick, disabled = false }) {
    const node = button(label, className, id);
    node.disabled = Boolean(disabled) || Boolean(s.busy);
    node.onclick = onClick;
    actions.append(node);
    return node;
  }

  function renderReviewBody(body, s) {
    const review = s.review;
    body.append(paragraph(`${s.targetName} (${s.contextNode}) · ${s.moduleId} ${s.moduleVersion || ""}. Review the server-backed permissions below.`, "small muted"));
    if (review.resourceName) body.append(paragraph(`Server resource: ${review.resourceName}`, "small muted"));
    const list = el("div", "permission-list");
    if (review.permissions.length) {
      for (const permission of review.permissions) {
        const row = el("div", "permission-row");
        row.append(el("span", "perm", permission), el("span", "", "Allowed while remembered on this device"));
        list.append(row);
      }
    } else {
      list.append(el("div", "empty", "This app requests no host permissions."));
    }
    body.append(list);
    const copy = el("div", "stack-sm small");
    copy.append(
      paragraph("This approval lasts until you Forget or revoke it. Closing app windows does not revoke it."),
      paragraph("Local drafts and app data stay on this device."),
      paragraph("Forget clears this app’s drafts, access and local data on this device and revokes its hub approval."),
    );
    body.append(copy);
    body.append(paragraph(`Review confirmation expires in ${review.expiresInSecs} seconds; this is only the review timeout, not the approval lifetime.`, "small muted"));
  }

  function renderFlags(body, status) {
    if (!status.localLabel && !status.hubLabel) return;
    const flags = el("div", "stack-sm small");
    if (status.localLabel) flags.append(paragraph(`Local app data: ${status.localLabel}`));
    if (status.hubLabel) flags.append(paragraph(`Hub approval: ${status.hubLabel}`));
    body.append(flags);
  }

  function renderModal() {
    const s = active;
    const root = modalRoot();
    if (!s || !root) return;
    const eyebrow = document.getElementById("rememberedEyebrow");
    const title = document.getElementById("rememberedTitle");
    const body = document.getElementById("rememberedBody");
    const error = document.getElementById("rememberedError");
    const actions = document.getElementById("rememberedActions");
    const close = document.getElementById("rememberedClose");
    if (!eyebrow || !title || !body || !error || !actions || !close) return;
    body.replaceChildren();
    actions.replaceChildren();
    error.textContent = s.error || "";
    close.disabled = Boolean(s.lockClose);
    eyebrow.textContent = "Remembered app access";
    title.textContent = s.title || "Remember on this device";

    const cancel = (label = "Cancel") => addAction(actions, s, {
      id: "rememberedCancel", label, className: "button ghost", onClick: () => closeRequested(),
    });

    switch (s.kind) {
      case "loading-review": {
        title.textContent = "Remember on this device";
        body.append(paragraph("Starting permission review…", "small muted"));
        const status = paragraph("Starting permission review…", "small muted");
        status.setAttribute("role", "status");
        body.replaceChildren(status);
        cancel();
        break;
      }
      case "review": {
        title.textContent = `Remember ${s.moduleName} on this device?`;
        renderReviewBody(body, s);
        cancel();
        addAction(actions, s, {
          id: "rememberedConfirm", label: "Confirm and remember", className: "button",
          onClick: () => { void confirmReview(s); },
        });
        break;
      }
      case "confirming": {
        title.textContent = `Remember ${s.moduleName} on this device?`;
        const status = paragraph("Confirming approval… Do not repeat; waiting for the hub.", "small muted");
        status.setAttribute("role", "status");
        body.append(status);
        cancel("Cancel");
        const confirm = addAction(actions, s, {
          id: "rememberedConfirm", label: "Confirming…", className: "button", onClick: () => {}, disabled: true,
        });
        confirm.disabled = true;
        break;
      }
      case "error": {
        title.textContent = s.errorTitle || "Could not remember app";
        body.append(paragraph(s.message || "Remembered access could not complete.", "small"));
        cancel("Close");
        break;
      }
      case "unresolved": {
        title.textContent = s.errorTitle || "Approval not confirmed";
        body.append(paragraph(s.message || COPIES.uncertain_commit, "small"));
        body.append(paragraph("Checking status is read-only and never repeats confirmation.", "small muted"));
        cancel("Close");
        if (s.allowReconcile !== false) {
          addAction(actions, s, {
            id: "rememberedReconcile", label: s.busy ? "Checking status…" : "Reconcile status", className: "button",
            onClick: () => { void runReconcile(s); },
          });
        }
        break;
      }
      case "done-remembered": {
        title.textContent = "Remembered on this device";
        body.append(paragraph(s.message || "Approval remembered on this device.", "small"));
        cancel("Close");
        addAction(actions, s, {
          id: "rememberedOpen", label: s.busy ? "Opening…" : "Open app window", className: "button",
          onClick: () => { void openFromModal(s); },
        });
        break;
      }
      case "done-not-remembered": {
        title.textContent = "Not remembered";
        body.append(paragraph(s.message || "Approval was not remembered.", "small"));
        cancel("Close");
        break;
      }
      case "done-revoked": {
        title.textContent = "Approval revoked";
        body.append(paragraph(s.message || "Approval is revoked.", "small"));
        cancel("Close");
        break;
      }
      case "done-canceled": {
        title.textContent = "Review discarded";
        body.append(paragraph(s.message || "The pending review was cleared. Existing remembered approvals were not changed.", "small"));
        cancel("Close");
        break;
      }
      case "cancel-confirm": {
        title.textContent = "Discard pending review?";
        body.append(
          paragraph(`This review for ${s.moduleName} has not been committed to the hub. Discarding clears the exact pending local record and any stored credential.`, "small"),
          paragraph("Nothing will be remembered. You can start a new review later.", "small muted"),
        );
        cancel();
        addAction(actions, s, {
          id: "rememberedCancelConfirm", label: s.busy ? "Discarding…" : "Discard review", className: "button",
          onClick: () => { void runCancelPending(s); },
        });
        break;
      }
      case "forget-confirm": {
        title.textContent = `Forget ${s.label}?`;
        body.append(
          paragraph(`This clears ${s.label}’s local drafts, app data and access on this device and revokes its remembered hub approval.`, "small"),
          paragraph("Open remembered windows for this app will lose access. Close keeps the approval and drafts.", "small muted"),
          paragraph("If the hub is offline, local clearing can finish while hub revocation remains pending until you explicitly retry.", "small muted"),
        );
        cancel();
        addAction(actions, s, {
          id: "rememberedForgetConfirm", label: s.busy ? "Forgetting…" : "Forget on this device", className: "button danger",
          onClick: () => { void runConfirmForget(s); },
        });
        break;
      }
      case "forget-status": {
        title.textContent = s.title || "Forget app";
        const status = forgetStatus(s.forget);
        body.append(paragraph(s.message || status.description, "small"));
        if (s.forget) renderFlags(body, status);
        if (s.pendingForget && !s.forget) {
          body.append(paragraph("Local cleanup and hub revocation have not both been verified.", "small muted"));
        }
        cancel("Close");
        if (s.forget?.phase !== "local-only" && !(s.forget && forgetComplete(s.forget))) {
          addAction(actions, s, {
            id: "rememberedRetryForget", label: s.busy ? "Retrying…" : "Retry Forget", className: "button",
            onClick: () => { void runRetryForget(s); },
          });
        }
        break;
      }
      case "chooser": {
        title.textContent = `Choose a remembered approval for ${s.moduleName}`;
        if (s.error) body.append(paragraph(s.error, "small bad"));
        if (!s.entries) {
          const status = paragraph(s.error ? "No app window was opened." : "Reading remembered approvals…", "small muted");
          status.setAttribute("role", "status");
          body.append(status);
        } else if (!s.entries.length) {
          body.append(paragraph("The remembered approvals changed. No app window was opened.", "small muted"));
        } else {
          body.append(paragraph("More than one remembered approval matches this app. Choose the exact approval to open. This does not create another view.", "small muted"));
          const list = el("div", "stack-sm");
          for (const entry of s.entries) {
            const choice = button("", "pick-dir-row");
            choice.dataset.rememberedChoice = entry.action;
            choice.disabled = Boolean(s.busy);
            const label = entry.label || s.moduleName || entry.action;
            choice.append(el("b", "", label), el("span", "small muted", `${s.moduleId} · ${entry.action.slice(0, 8)}…`));
            choice.onclick = () => { void runChooserChoice(s, entry); };
            list.append(choice);
          }
          body.append(list);
        }
        cancel();
        break;
      }
      default:
        cancel("Close");
    }
  }

  async function openReview({ state, module, node = "local" }) {
    if (active) return;
    if (!localEligible(state) || node !== "local" || !module?.id || module.remote_node ||
        !module.has_page || !module.enabled) return;
    const adapter = nativeClient();
    if (!adapter || !ensureModal()) return;
    const hub = state.info.config.machine_id;
    const target = state.nodes?.find((entry) => entry.id === node);
    const targetName = node === "local" ? target?.name || hub : target?.name || node;
    const controller = new AbortController();
    const untrack = trackRead(controller);
    const session = {
      kind: "loading-review",
      controller,
      contextState: state,
      context: modalContext(state, "app", module.id),
      generation: navigationGeneration,
      contextHub: hub,
      contextNode: node,
      targetName,
      moduleId: module.id,
      moduleName: module.name || module.id,
      moduleVersion: module.version || "",
      action: null,
      review: null,
      busy: false,
      lockClose: false,
      error: "",
      onCancel: () => closeModal(),
    };
    showModal(session);
    const label = safeLabel(module.name);
    const input = { module: module.id, ...(label ? { label } : {}) };
    try {
      const review = await adapter.reviewRememberedModule(input, controller.signal);
      untrack();
      if (active !== session) {
        if (controller.signal.aborted) bestEffortCancel(adapter, review.action);
        return;
      }
      session.action = review.action;
      session.review = review;
      if (session.generation !== navigationGeneration || !contextMatches(state, session.context)) {
        closeModal();
        bestEffortCancel(adapter, review.action);
        return;
      }
      session.kind = "review";
      session.onCancel = () => { void cancelReview(session); };
      renderModal();
    } catch (error) {
      untrack();
      if (active !== session) return;
      if (controller.signal.aborted || session.generation !== navigationGeneration ||
          !contextMatches(state, session.context)) {
        closeModal();
        return;
      }
      session.kind = "error";
      session.errorTitle = "Could not remember app";
      session.message = errorMessage(error);
      session.onCancel = closeModal;
      renderModal();
    }
  }

  function bestEffortCancel(adapter, action) {
    if (!action || !UUID.test(action)) return;
    const notify = () => notifyChanged();
    try {
      const pending = adapter.cancelRememberedModule(action, new AbortController().signal);
      if (pending && typeof pending.then === "function") pending.then(notify, notify);
      else notify();
    } catch { notify(); }
  }

  async function cancelReview(s) {
    if (active !== s || s.kind !== "review" || s.busy || !s.action) return;
    const adapter = nativeClient();
    if (!adapter) { closeModal(); return; }
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      await adapter.cancelRememberedModule(s.action, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      closeModal();
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      const code = error?.code;
      s.kind = "unresolved";
      s.busy = false;
      s.lockClose = false;
      s.errorTitle = "Review not discarded";
      s.message = code === "uncertain_commit"
        ? "The pending review could not be discarded; approval outcome is unconfirmed. Check status before trying again; do not repeat confirmation."
        : ["keychain_unavailable", "cleanup_pending"].includes(code) ? errorMessage(error)
        : "The pending review could not be canceled automatically. Check status before trying again; do not repeat confirmation.";
      s.onCancel = closeModal;
      renderModal();
      notifyChanged();
    }
  }

  async function confirmReview(s) {
    if (active !== s || s.kind !== "review" || s.busy || !s.action) return;
    const adapter = nativeClient();
    if (!adapter) { closeModal(); return; }
    s.kind = "confirming";
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      const result = await adapter.confirmRememberedModule(s.action, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.busy = false;
      s.lockClose = false;
      if (result.phase === "remembered") {
        s.kind = "done-remembered";
        s.message = `Approval remembered for ${s.moduleName}. Ordinary Home activation opens or focuses its app window. Closing windows does not revoke it; Forget clears local drafts, access and data on this device and revokes the hub approval.`;
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      } else if (result.phase === "uncertain") {
        s.kind = "unresolved";
        s.errorTitle = "Approval not confirmed";
        s.message = COPIES.uncertain_commit;
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      } else if (result.phase === "pending-forget") {
        s.kind = "forget-status";
        s.title = "Approval not remembered";
        s.forget = null;
        s.pendingForget = true;
        s.message = "Approval was not remembered; cleanup is pending.";
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      }
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      const code = error?.code;
      s.busy = false;
      s.lockClose = false;
      if (["keychain_unavailable", "cleanup_pending"].includes(code)) {
        s.kind = "unresolved";
        s.errorTitle = code === "keychain_unavailable" ? "Keychain unavailable" : "Cleanup pending";
        s.message = errorMessage(error);
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      } else if (code === "uncertain_commit" || code === "connection_changed" || code === "unavailable" ||
          code === "storage_unavailable" || code === "storage_corrupt" || code === "hidden_purge_unavailable") {
        s.kind = "unresolved";
        s.errorTitle = "Approval not confirmed";
        s.message = code === "connection_changed"
          ? "The dashboard session or computer changed while confirming. Approval outcome could not be confirmed; check status before trying again; do not repeat confirmation."
          : "Confirmation outcome could not be verified. Check status before trying again; do not repeat confirmation.";
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      } else if (["review_expired", "review_changed", "not_pending_review", "not_found", "invalid_state", "not_remembered"].includes(code)) {
        s.kind = "error";
        s.errorTitle = "Could not remember app";
        s.message = errorMessage(error, "This review is no longer pending. Check remembered status before trying again.");
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      } else {
        s.kind = "unresolved";
        s.errorTitle = "Approval not confirmed";
        s.message = "Confirmation outcome could not be verified. Check status before trying again; do not repeat confirmation.";
        s.onCancel = closeModal;
        renderModal();
        notifyChanged();
      }
    }
  }

  async function runReconcile(s) {
    if (active !== s || s.kind !== "unresolved" || s.busy || !s.action) return;
    const adapter = nativeClient();
    if (!adapter) { closeModal(); return; }
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      const result = await adapter.reconcileRememberedModule(s.action, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.busy = false;
      s.lockClose = false;
      notifyChanged();
      if (result.phase === "remembered") {
        s.kind = "done-remembered";
        s.message = "Approval remembered on this device.";
        s.onCancel = closeModal;
        renderModal();
      } else if (result.phase === "not_remembered") {
        s.kind = "done-not-remembered";
        s.message = "Approval was not remembered. If a pending record remains, check Access & devices before trying again.";
        s.onCancel = closeModal;
        renderModal();
      } else if (result.phase === "revoked") {
        s.kind = "done-revoked";
        s.message = "Approval is revoked. If local cleanup is still pending, retry Forget under Access & devices before treating Forget as complete.";
        s.onCancel = closeModal;
        renderModal();
      } else {
        s.message = "Cleanup is still pending. No confirmation was replayed; check Access & devices and retry Forget.";
        s.allowReconcile = false;
        s.onCancel = closeModal;
        renderModal();
      }
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.busy = false;
      s.lockClose = false;
      s.message = errorMessage(error, "Status could not be checked. Nothing was confirmed or replayed. Check the connection and try again.");
      s.allowReconcile = true;
      s.onCancel = closeModal;
      renderModal();
    }
  }

  async function openFromModal(s) {
    if (active !== s || s.kind !== "done-remembered" || s.busy) return;
    const adapter = nativeClient();
    if (!adapter) return;
    s.busy = true;
    s.error = "";
    renderModal();
    try {
      const result = await adapter.openRememberedModule({ action: s.action, module: s.moduleId, duplicate: false }, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      if (result.state === "focused" || result.state === "opened") {
        closeModal();
      } else {
        s.busy = false;
        s.error = errorMessage(null, result.state === "not_remembered"
          ? "This approval is no longer remembered on this device. Refresh status before trying again."
          : result.state === "ambiguous"
            ? "More than one remembered approval matches this app. Choose the exact approval."
            : "The app window could not be opened.");
        renderModal();
      }
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.busy = false;
      s.error = errorMessage(error, "Could not open the app window.");
      renderModal();
    }
  }

  async function runCancelPending(s) {
    if (active !== s || s.kind !== "cancel-confirm" || s.busy || !s.action) return;
    const adapter = nativeClient();
    if (!adapter) { closeModal(); return; }
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      await adapter.cancelRememberedModule(s.action, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.kind = "done-canceled";
      s.busy = false;
      s.lockClose = false;
      s.onCancel = closeModal;
      renderModal();
      notifyChanged();
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      const code = error?.code;
      s.kind = "unresolved";
      s.busy = false;
      s.lockClose = false;
      s.errorTitle = "Review not discarded";
      s.message = code === "uncertain_commit"
        ? "The pending review could not be discarded; approval outcome is unconfirmed. Check status before trying again; do not repeat confirmation."
        : ["keychain_unavailable", "cleanup_pending"].includes(code) ? errorMessage(error)
        : "The pending review could not be discarded automatically. Check status before trying again; do not repeat confirmation.";
      s.onCancel = closeModal;
      renderModal();
      notifyChanged();
    }
  }

  async function runRetryForget(s) {
    if (active !== s || s.kind !== "forget-status" || s.busy || !s.action) return;
    const adapter = nativeClient();
    if (!adapter) return;
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      const result = await adapter.retryRememberedModuleForget(s.action, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.forget = result;
      s.pendingForget = false;
      s.busy = false;
      s.lockClose = false;
      s.message = "";
      s.onCancel = closeModal;
      renderModal();
      notifyChanged();
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.busy = false;
      s.lockClose = false;
      s.error = errorMessage(error, "Retry Forget was not confirmed. Check the connection and current status before trying again.");
      renderModal();
    }
  }

  async function runConfirmForget(s) {
    if (active !== s || s.kind !== "forget-confirm" || s.busy || !s.action) return;
    const adapter = nativeClient();
    if (!adapter) return;
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      const result = await adapter.forgetRememberedModule(s.action, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.kind = "forget-status";
      s.forget = result;
      s.pendingForget = result.phase === "pending";
      s.busy = false;
      s.lockClose = false;
      s.message = "";
      s.onCancel = closeModal;
      renderModal();
      notifyChanged();
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.kind = "error";
      s.errorTitle = "Forget not confirmed";
      s.message = errorMessage(error, "Forget was not confirmed. Check remembered status under Access & devices before trying again.");
      s.busy = false;
      s.lockClose = false;
      s.onCancel = closeModal;
      renderModal();
      notifyChanged();
    }
  }

  async function runChooserChoice(s, entry) {
    if (active !== s || s.kind !== "chooser" || s.busy) return;
    const adapter = nativeClient();
    if (!adapter) return;
    s.busy = true;
    s.lockClose = true;
    s.error = "";
    renderModal();
    try {
      const result = await adapter.openRememberedModule({
        action: entry.action, module: s.moduleId, duplicate: false,
      }, new AbortController().signal);
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      if (result.state === "focused" || result.state === "opened") {
        const resolved = s.resolve;
        closeModal();
        resolved?.({ handled: true, state: result.state, action: result.action });
      } else {
        s.busy = false;
        s.lockClose = false;
        s.error = result.state === "not_remembered"
          ? "That approval is no longer remembered. Choose another approval or close."
          : "That approval could not be opened uniquely. Check status before trying again.";
        renderModal();
      }
    } catch (error) {
      if (active !== s) { if (s.stale) notifyChanged(); return; }
      s.busy = false;
      s.lockClose = false;
      s.error = errorMessage(error, "Could not open the remembered app window.");
      renderModal();
    }
  }

  function openChooser({ state, module }) {
    const adapter = nativeClient();
    if (!adapter) return Promise.resolve({ handled: true, state: "canceled", action: null });
    return new Promise((resolve) => {
      const controller = new AbortController();
      const untrack = trackRead(controller);
      let resolved = false;
      const finish = (outcome) => {
        if (resolved) return;
        resolved = true;
        resolve(outcome);
      };
      const session = {
        kind: "chooser",
        controller,
        contextState: state,
        context: modalContext(state, "launch", module.id),
        generation: navigationGeneration,
        contextHub: state.info.config.machine_id,
        contextNode: "local",
        targetName: state.nodes?.find((entry) => entry.id === "local")?.name || state.info.config.machine_id,
        moduleId: module.id,
        moduleName: module.name || module.id,
        moduleVersion: module.version || "",
        entries: null,
        resolve: finish,
        busy: false,
        lockClose: false,
        stale: false,
        error: "",
        onCancel: () => {
          if (active !== session) return;
          closeModal();
          finish({ handled: true, state: "canceled", action: null });
        },
      };
      showModal(session);
      void (async () => {
        try {
          const items = await adapter.listRememberedModules(controller.signal);
          untrack();
          if (active !== session) return;
          if (session.generation !== navigationGeneration || !contextMatches(state, session.context)) {
            closeModal();
            finish({ handled: true, state: "canceled", action: null });
            return;
          }
          session.entries = items.filter((item) => item.module === module.id && item.phase === "remembered");
          renderModal();
        } catch (error) {
          untrack();
          if (active !== session) return;
          if (controller.signal.aborted) return;
          if (session.generation !== navigationGeneration || !contextMatches(state, session.context)) {
            closeModal();
            finish({ handled: true, state: "canceled", action: null });
            return;
          }
          session.busy = false;
          session.error = errorMessage(error, "Could not list remembered approvals.");
          renderModal();
        }
      })();
    });
  }

  async function openLocalModule({ state, module, signal }) {
    const adapter = nativeClient();
    if (!adapter || !localEligible(state) || !module || module.remote_node || !module.has_page ||
        !module.enabled || state.node !== "local") return { fallback: true };
    if (signal?.aborted) throw abortException();
    let result;
    try {
      result = await adapter.openRememberedModule({ module: module.id, duplicate: false }, signal);
    } catch (error) {
      if (error?.name === "AbortError" || signal?.aborted) throw error;
      const code = error?.code;
      if (code === "not_remembered" || code === "unsupported") return { fallback: true };
      if (code === "ambiguous") return openChooser({ state, module });
      throw failed(error, "Could not open the remembered app window.");
    }
    if (signal?.aborted) throw abortException();
    if (!result || typeof result !== "object" || typeof result.state !== "string") {
      throw failed(null, "Remembered app open returned an invalid response. The operation’s status couldn’t be confirmed; check status before trying again.");
    }
    if (result.state === "not_remembered") return { fallback: true };
    if (result.state === "ambiguous") return openChooser({ state, module });
    if (result.state === "focused" || result.state === "opened") {
      if (!UUID.test(result.action)) {
        throw failed(null, "Remembered app open returned an invalid action. The operation’s status couldn’t be confirmed; check status before trying again.");
      }
      return { handled: true, state: result.state, action: result.action };
    }
    throw failed(null, "Remembered app open returned an invalid state. The operation’s status couldn’t be confirmed; check status before trying again.");
  }

  async function openAction({ state, moduleId, action, duplicate = false, signal }) {
    const adapter = nativeClient();
    if (!adapter || !capable(state)) throw failed({ code: "unsupported" });
    if (signal?.aborted) throw abortException();
    const result = await adapter.openRememberedModule({
      action, module: moduleId, duplicate: duplicate === true,
    }, signal);
    if (!result || !["focused", "opened", "not_remembered", "ambiguous"].includes(result.state)) {
      throw failed(null, "Remembered app open returned an invalid state.");
    }
    return result;
  }

  function openForget({ state, action, label, moduleId }) {
    if (active || !localEligible(state) || !action || !UUID.test(action)) return false;
    if (!nativeClient() || !ensureModal()) return false;
    const controller = new AbortController();
    const session = {
      kind: "forget-confirm",
      controller,
      contextState: state,
      context: actionModalContext(state, moduleId),
      generation: navigationGeneration,
      contextHub: state.info.config.machine_id,
      contextNode: state.node,
      targetName: state.nodes?.find((entry) => entry.id === state.node)?.name || state.info.config.machine_id,
      action,
      label: label || moduleId || "this app",
      moduleId: moduleId || "",
      moduleName: moduleId || label || "this app",
      moduleVersion: "",
      busy: false,
      lockClose: false,
      error: "",
      onCancel: closeModal,
    };
    showModal(session);
    return true;
  }

  function openReconcile({ state, action, label, moduleId }) {
    if (active || !localEligible(state) || !action || !UUID.test(action)) return false;
    if (!nativeClient() || !ensureModal()) return false;
    const controller = new AbortController();
    const session = {
      kind: "unresolved",
      controller,
      contextState: state,
      context: actionModalContext(state, moduleId),
      generation: navigationGeneration,
      contextHub: state.info.config.machine_id,
      contextNode: state.node,
      targetName: state.nodes?.find((entry) => entry.id === state.node)?.name || state.info.config.machine_id,
      action,
      label: label || moduleId || "this app",
      moduleId: moduleId || "",
      moduleName: moduleId || label || "this app",
      moduleVersion: "",
      message: "Check the current status for this remembered approval. Checking status is read-only and does not repeat confirmation.",
      allowReconcile: true,
      busy: false,
      lockClose: false,
      error: "",
      onCancel: closeModal,
    };
    showModal(session);
    void runReconcile(session);
    return true;
  }

  function openCancelPending({ state, action, label, moduleId }) {
    if (active || !localEligible(state) || !action || !UUID.test(action)) return false;
    if (!nativeClient() || !ensureModal()) return false;
    const controller = new AbortController();
    const session = {
      kind: "cancel-confirm",
      controller,
      contextState: state,
      context: actionModalContext(state, moduleId),
      generation: navigationGeneration,
      contextHub: state.info.config.machine_id,
      contextNode: state.node,
      targetName: state.nodes?.find((entry) => entry.id === state.node)?.name || state.info.config.machine_id,
      action,
      label: label || moduleId || "this app",
      moduleId: moduleId || "",
      moduleName: moduleId || label || "this app",
      moduleVersion: "",
      busy: false,
      lockClose: false,
      error: "",
      onCancel: closeModal,
    };
    showModal(session);
    return true;
  }

  function mountAppDetail(panel, { state, module, node = "local" }) {
    if (!panel || !module) return;
    const adapter = nativeClient();
    if (!adapter || node !== "local" || !localEligible(state) || module.remote_node ||
        !module.has_page || !module.enabled) {
      panel.hidden = true;
      panel.replaceChildren();
      return;
    }
    const hub = state.info.config.machine_id;
    const moduleId = module.id;
    const moduleName = module.name || module.id;
    panel.hidden = false;
    panel.dataset.rememberedDetail = moduleId;
    panel.innerHTML = `<div class="card-title settings-section-head row wrap spread">
      <h2>Remembered access on this device</h2>
      <button type="button" class="button ghost small-button" data-remembered-refresh>Refresh status</button>
    </div>
    <div class="settings-section-body stack-sm" data-remembered-body></div>`;
    const body = panel.querySelector("[data-remembered-body]");
    const refresh = panel.querySelector("[data-remembered-refresh]");
    let sequence = 0;
    let controller = null;
    let entries = [];
    let unsubscribe = null;

    const current = () => panel.isConnected && !panel.closest("[hidden]") &&
      state.view === "settings" && state.settingsTab === "modules" &&
      state.settingsModule === moduleId && state.node === "local" &&
      state.info?.config?.machine_id === hub &&
      global.__orqellaSessionReady !== false &&
      localEligible(state) && adapter === nativeClient();

    const setRefreshDisabled = (disabled) => {
      if (refresh) refresh.disabled = Boolean(disabled);
    };

    function renderMessage(message, role = "status") {
      body.replaceChildren();
      const line = paragraph(message, "small");
      line.setAttribute("role", role);
      body.append(line);
      setRefreshDisabled(false);
    }

    function rowButton(label, className, attribute, action) {
      const btn = button(label, className);
      btn.dataset[attribute] = action;
      return btn;
    }

    function renderEntry(entry) {
      const status = summaryStatus(entry);
      const wrap = el("div", "remembered-entry stack-sm");
      const head = el("div", "row wrap spread");
      head.append(el("b", "", entry.label || moduleName), el("span", `chip ${status.chip}`, status.label));
      wrap.append(head, paragraph(status.description, "small muted"));
      if (status.localLabel && status.hubLabel) {
        const flags = el("div", "stack-sm small");
        flags.append(paragraph(`Local app data: ${status.localLabel}`), paragraph(`Hub approval: ${status.hubLabel}`));
        wrap.append(flags);
      }
      const actions = el("div", "row wrap");
      const note = paragraph("", "small");
      note.setAttribute("role", "status");
      note.dataset.rememberedRowStatus = entry.action;
      const error = paragraph("", "small bad");
      error.setAttribute("role", "alert");
      error.dataset.rememberedRowError = entry.action;
      error.hidden = true;
      wrap.append(actions, note, error);
      const buttons = [];
      const setBusy = (busy) => {
        for (const item of buttons) item.disabled = busy;
      };
      const add = (label, className, attribute, handler) => {
        const btn = rowButton(label, className, attribute, entry.action);
        btn.onclick = handler;
        buttons.push(btn);
        actions.append(btn);
        return btn;
      };
      const setNote = (text) => { note.textContent = text; };
      const setError = (text) => {
        error.textContent = text;
        error.hidden = !text;
      };
      const openEntry = async (duplicate) => {
        setBusy(true);
        setNote(duplicate ? "Opening another view…" : "Opening app window…");
        setError("");
        try {
          const result = await adapter.openRememberedModule({
            action: entry.action, module: moduleId, duplicate: duplicate === true,
          }, new AbortController().signal);
          if (!current() || !wrap.isConnected) return;
          if (result.state === "focused") setNote(duplicate ? "Focused an app window." : "Focused the existing app window.");
          else if (result.state === "opened") setNote(duplicate ? "Opened another app window." : "Opened a new app window.");
          else if (result.state === "not_remembered") setError(errorMessage({ code: "not_remembered" }));
          else if (result.state === "ambiguous") setError(errorMessage({ code: "ambiguous" }));
          else setError("Remembered app open returned an invalid state.");
        } catch (openError) {
          if (!current() || !wrap.isConnected) return;
          setError(errorMessage(openError, "Could not open the app window."));
        } finally {
          if (wrap.isConnected) setBusy(false);
        }
      };

      if (entry.phase === "remembered") {
        add("Open app window", "button small-button", "rememberedOpen", () => { void openEntry(false); });
        add("Open another view", "button ghost small-button", "rememberedDuplicate", () => { void openEntry(true); });
        add("Forget", "button ghost small-button", "rememberedForget", () => {
          openForget({ state, action: entry.action, label: entry.label || moduleName, moduleId });
        });
      } else if (entry.phase === "preparing" || entry.phase === "unconfirmed") {
        add("Cancel review", "button ghost small-button", "rememberedCancelPending", () => {
          openCancelPending({ state, action: entry.action, label: entry.label || moduleName, moduleId });
        });
      } else if (entry.phase === "uncertain") {
        add("Reconcile status", "button ghost small-button", "rememberedReconcile", () => {
          openReconcile({ state, action: entry.action, label: entry.label || moduleName, moduleId });
        });
        add("Forget", "button ghost small-button", "rememberedForget", () => {
          openForget({ state, action: entry.action, label: entry.label || moduleName, moduleId });
        });
      } else if (entry.phase === "pending-forget" || entry.phase === "pending-forget-commit" ||
          entry.phase === "pending-forget-revoke" || entry.phase === "forgotten") {
        if (entry.phase !== "local-only" && !forgetComplete(entry)) {
          add("Retry Forget", "button small-button", "rememberedRetryForget", async () => {
            setBusy(true);
            setNote("Retrying Forget…");
            setError("");
            try {
              const result = await adapter.retryRememberedModuleForget(entry.action, new AbortController().signal);
              if (!current() || !wrap.isConnected) return;
              const statusAfter = forgetStatus(result);
              setNote(statusAfter.description);
              notifyChanged();
            } catch (retryError) {
              if (!current() || !wrap.isConnected) return;
              setNote("");
              setError(errorMessage(retryError, "Retry Forget was not confirmed. Check the connection and current status before trying again."));
            } finally {
              if (wrap.isConnected) setBusy(false);
            }
          });
        }
      }
      if (entry.phase === "local-only") {
        wrap.append(paragraph("This old local-only record is not complete Forget. Hub revocation was not verified.", "small muted"));
      }
      return wrap;
    }

    function renderReady(items) {
      body.replaceChildren();
      if (!items.length) {
        body.append(paragraph("Not remembered on this device. Opening this app from Home uses the Dashboard page."));
        const remember = button("Remember on this device", "button");
        remember.dataset.rememberedReview = moduleId;
        remember.onclick = () => { void openReview({ state, module, node: "local" }); };
        body.append(remember);
        setRefreshDisabled(false);
        return;
      }
      const remembered = items.filter((item) => item.phase === "remembered").length;
      if (remembered > 1) {
        body.append(paragraph("Multiple remembered approvals match this app. Home opens a chooser before opening a window.", "small muted"));
      } else if (remembered === 1) {
        body.append(paragraph("Opening this app from Home uses its remembered app window. Closing windows does not revoke it.", "small muted"));
      }
      for (const entry of items) body.append(renderEntry(entry));
      setRefreshDisabled(false);
    }

    async function load() {
      if (!current()) return;
      if (controller && !controller.signal.aborted) controller.abort();
      const read = ++sequence;
      const next = new AbortController();
      controller = next;
      const untrack = trackRead(next);
      setRefreshDisabled(true);
      if (!entries.length) {
        body.replaceChildren();
        const status = paragraph("Checking remembered access…", "small muted");
        status.setAttribute("role", "status");
        body.append(status);
      }
      try {
        const availability = await adapter.rememberedModuleAvailability(next.signal);
        if (read !== sequence || !current() || next.signal.aborted) return;
        if (!availability || availability.available !== true) {
          const reason = availability?.reason || "unavailable";
          renderMessage(reason === "remote"
            ? "Remembered app windows are not available for this remote connection. Opening the app here uses the Dashboard page."
            : "Remembered app windows are not available on this computer right now.");
          return;
        }
        const items = await adapter.listRememberedModules(next.signal);
        if (read !== sequence || !current() || next.signal.aborted) return;
        entries = items.filter((item) => item.module === moduleId &&
          !(item.phase === "forgotten" && item.localPurgeComplete === true && item.hubRevokeComplete === true));
        renderReady(entries);
      } catch (error) {
        if (next.signal.aborted || error?.name === "AbortError") return;
        if (read !== sequence || !current()) return;
        renderMessage(errorMessage(error, "Could not check remembered access. Check the connection and try again."), "alert");
      } finally {
        untrack();
        if (controller === next) controller = null;
      }
    }

    refresh.onclick = () => { void load(); };
    panel.__orqellaRememberedRefresh = () => { if (panel.isConnected) void load(); };
    unsubscribe = subscribe(() => {
      if (!panel.isConnected) {
        unsubscribe?.();
        unsubscribe = null;
        return;
      }
      if (current()) void load();
    });
    void load();
  }

  global.OrqellaRemembered = Object.freeze({
    client: nativeClient,
    hasFeature,
    capable,
    localEligible,
    errorMessage,
    forgetComplete,
    summaryStatus,
    forgetStatus,
    subscribe,
    notifyChanged,
    abortReads,
    openReview,
    openForget,
    openReconcile,
    openCancelPending,
    openLocalModule,
    openAction,
    mountAppDetail,
  });
})(typeof window !== "undefined" ? window : globalThis);
