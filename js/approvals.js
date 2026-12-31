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
    const list = element("div", "stack-sm");
    body.append(element("p", "small muted", `Serving hub: ${hub} · Approvals made with this sign-in`),
      element("p", "small", "These devices can reopen the reviewed app or board without Home. Revoking ends that access; the app’s own account remains separate."),
      status, list);
    card.append(header, body);
    container.replaceChildren(card);
    let sequence = 0, writing = false;
    const current = () => card.isConnected && state.info?.config?.machine_id === machine
      && state.info?.platform?.features?.includes(feature) && global.__orqellaSessionReady !== false;

    function row(record) {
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

    async function load() {
      if (!current() || writing) return;
      const read = ++sequence;
      refresh.disabled = true;
      status.textContent = "Checking remembered access…";
      try {
        const result = await api(root);
        if (!current() || read !== sequence) return;
        if (!Array.isArray(result?.approvals) || result.approvals.length > 4096
            || !result.approvals.every(valid)) throw new Error("Invalid approval inventory");
        const active = result.approvals.filter(record => !record.revoked_at);
        const revoked = result.approvals.filter(record => record.revoked_at);
        list.replaceChildren(...active.map(row));
        if (revoked.length) {
          const history = element("details", "small");
          history.append(element("summary", "", `Revoked approvals (${revoked.length})`), ...revoked.map(row));
          list.append(history);
        }
        status.textContent = active.length ? `${active.length} active ${active.length === 1 ? "approval" : "approvals"}.`
          : "No active remembered approvals for this sign-in.";
      } catch {
        if (current() && read === sequence) status.textContent = "Could not check remembered access. Check the connection and hub storage, then refresh.";
      } finally {
        if (current() && read === sequence) refresh.disabled = false;
      }
    }
    refresh.onclick = load;
    return load();
  }

  global.OrqellaApprovals = Object.freeze({ mount });
})(typeof window !== "undefined" ? window : globalThis);
