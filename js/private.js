// Only public enrollment material goes into the request. Approval contains a
// secret. Never put either document in history, diagnostics or local storage.
export async function digest(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

export async function inspect(raw) {
  if (raw.length > 8192) throw Error("Request too large.");
  let value;
  try { value = JSON.parse(raw); } catch { throw Error("Paste the complete request from the new device."); }
  const { key, expires } = value || {};
  if (!/^[0-9a-f]{3904}$/.test(key) || !Number.isSafeInteger(expires) ||
      JSON.stringify({ key, expires }) !== raw.trim()) throw Error("Use an unmodified Orqella request.");
  const left = expires - Math.floor(Date.now() / 1000);
  if (left < 1) throw Error("Request expired. Create a new one on the device.");
  if (left > 600) throw Error("Request is ahead of this clock. Wait a moment and check the device time.");
  return { request: value, fingerprint: await digest(raw.trim()) };
}

export async function mount(panel, api, review, streamTurn = false, phone = false, discovery = false, pairRelay = false) {
  const send = (path, value) => api(`/api/v1/private/${path}`, { method: "POST", body: JSON.stringify(value) });
  const net = await api("/api/v1/private/network");
  if (!panel.isConnected) return;
  panel.innerHTML = `
    <div class="row wrap"><b data-mode></b><span class="small muted" data-node></span></div>
    <p class="small">Pair a device you own to give it full dashboard access. This is separate from Tailscale. Revoke lost devices before pairing replacements.</p>
    <div class="row wrap"><button class="button" data-add>Pair a device</button>
      ${phone ? `<button class="button" data-phone>Invite a phone</button>` : ""}
      <button class="button ghost" data-review>Review or revoke</button></div>
    <div data-invitation hidden></div>
    <form class="stack" data-pair hidden>
      <h3>1 · Identify the device</h3>
      <div class="row wrap"><input class="field" aria-label="Device name" placeholder="Device name" maxlength="80" required name="device" autocomplete="off">
        <select class="field" aria-label="Device type" name="kind"><option value="mobile">Phone or tablet</option><option value="browser">Browser</option><option value="desktop">Desktop</option></select></div>
      <label data-entry class="small">Pairing request<textarea class="field" placeholder="Paste the request from your device" name="raw" rows="3" maxlength="8192" spellcheck="false" autocomplete="off" required></textarea></label>
      <button class="button ghost" type="button" data-check>Check request</button>
      <div data-verify hidden>
        <h3>2 · Compare on both screens</h3>
        <p class="mono" data-hash style="overflow-wrap:anywhere"></p>
        <label class="small"><input type="checkbox" required name="matched"> I compared the entire fingerprint with the device and trust it with full access.</label>
        <div class="row wrap"><button class="button" type="submit">Approve full access</button>
          <button class="button ghost" type="button" data-change>Change request</button></div>
      </div>
    </form>
    <div data-finish hidden>
      <h3>3 · Return the approval</h3>
      <p class="small">Send this secret privately to the same device. Verify the fingerprint separately. If delivery fails, revoke the device.</p>
      <textarea class="field" aria-label="Secret approval" readonly rows="3" style="width:100%" spellcheck="false" autocomplete="off"></textarea>
      <p class="mono" data-result style="overflow-wrap:anywhere"></p>
      <button class="button ghost" data-done>Clear approval</button>
    </div>
    <p class="small" role="status" data-status></p>
    <details class="small"><summary>Discovery &amp; relay settings</summary>
      <p data-servers></p>
      <form class="stack" data-settings>
        <label>Local Freenet port <input name="port" class="field" type="number" min="1" max="65535" required></label>
        <label>Connection <select name="policy" class="field"><option value="direct">Direct only</option><option value="auto">Direct first · TURN fallback</option><option value="relay">TURN only</option></select></label>
        <div class="stack" data-turn hidden>
          ${streamTurn ? `<label>Connection to relay <select name="transport" class="field">
            <option value="tls">TLS over TCP</option><option value="udp">UDP</option><option value="tcp">TCP</option>
          </select></label>` : ""}
          <label>Self-hosted TURN address <input class="field" name="address" placeholder="relay.example.org:3478" autocomplete="off"></label>
          <label>Username <input class="field" name="user" autocomplete="off"></label>
          <label>Password <input class="field" name="credential" type="password" autocomplete="new-password"></label>
          <span class="muted" data-transport-help></span>
          <span class="muted">Credentials are stored on this hub and never returned to the dashboard.</span>
        </div>
        <span>Saving replaces the entire ICE server list. Restart the hub to apply changes to existing devices.</span>
        <button class="button ghost">Save network settings</button>
        <span role="status" data-saved></span>
      </form>
    </details>`;
  const get = key => panel.querySelector(`[data-${key}]`);
  const pair = get("pair"), fields = pair.elements, output = get("finish").querySelector("textarea");
  const format = hash => hash.match(/.{8}/g).join(" ");
  const status = message => { get("status").textContent = message; };
  get("review").onclick = () => {
    if (!get("finish").hidden) get("done").click();
    review();
  };
  get("node").textContent = net.helper ? `Local Freenet · port ${net.port}` : discovery
    ? "Local Freenet unavailable. For a phone, stage an invitation with --https-discovery."
    : "Install orqella-freenet next to the daemon to pair";
  get("add").disabled = !net.helper;
  if (phone) phoneInvitation(panel, get, send, net.helper || discovery, discovery, pairRelay);
  const reset = () => {
    get("entry").hidden = get("check").hidden = false;
    get("verify").hidden = true;
    fields.matched.checked = false;
    get("hash").textContent = "";
    status("");
  };
  fields.raw.oninput = reset;
  get("change").onclick = () => { reset(); fields.raw.select(); };
  get("add").onclick = () => {
    pair.hidden = !pair.hidden;
    if (phone) get("phone").hidden = !pair.hidden;
    get("add").textContent = pair.hidden ? "Pair a device" : "Cancel pairing";
    pair.reset();
    reset();
    if (!pair.hidden) fields.device.focus();
  };
  get("check").onclick = async () => {
    reset();
    const raw = fields.raw.value;
    try {
      const { fingerprint } = await inspect(raw);
      if (raw !== fields.raw.value || pair.hidden) return;
      get("hash").textContent = format(fingerprint);
      get("entry").hidden = get("check").hidden = true;
      get("verify").hidden = false;
    } catch (e) { status(e.message); }
  };
  let busy = false;
  pair.onsubmit = async event => {
    event.preventDefault();
    if (busy || get("verify").hidden || !fields.matched.checked) return;
    busy = get("add").disabled = get("change").disabled = pair.querySelector("[type=submit]").disabled = true;
    try {
      const input = await inspect(fields.raw.value);
      if (!fields.matched.checked || format(input.fingerprint) !== get("hash").textContent) return;
      const result = await send("approve", { ...input, name: fields.device.value.trim(), kind: fields.kind.value });
      pair.reset();
      reset();
      pair.hidden = get("add").hidden = true;
      get("add").textContent = "Pair a device";
      output.value = JSON.stringify(result);
      get("result").textContent = format(await digest(output.value));
      get("finish").hidden = false;
      const timer = setTimeout(() => get("done").click(), Math.min(600000, result.expires * 1000 - Date.now()));
      get("done").onclick = () => {
        clearTimeout(timer);
        output.value = get("result").textContent = "";
        get("finish").hidden = true;
        get("add").hidden = false;
        if (phone) get("phone").hidden = false;
      };
    } catch {
      pair.reset();
      reset();
      if (phone) get("phone").hidden = !pair.hidden;
      output.value = get("result").textContent = "";
      status("Could not confirm approval. Review paired devices before starting a fresh request.");
    }
    finally { busy = get("add").disabled = get("change").disabled = pair.querySelector("[type=submit]").disabled = false; }
  };
  const form = get("settings"), s = form.elements;
  get("mode").textContent = net.relay_only ? "Relay only" : net.urls.length ? "Direct first" : "Direct only";
  get("servers").textContent = net.urls.join(", ") || "No external ICE servers configured.";
  s.port.value = net.port;
  const relay = net.urls.find(u => /^turns?:/.test(u));
  s.policy.value = net.relay_only ? "relay" : relay ? "auto" : "direct";
  s.address.value = relay?.replace(/^turns?:/, "").split("?")[0] || "";
  const clearRelayLogin = () => { s.user.value = s.credential.value = ""; };
  s.address.oninput = clearRelayLogin;
  s.user.oninput = () => { s.credential.value = ""; };
  if (streamTurn) {
    s.transport.value = !relay || relay.startsWith("turns:") ? "tls" : relay.endsWith("?transport=tcp") ? "tcp" : "udp";
    s.transport.onchange = () => {
      clearRelayLogin();
      const tls = s.transport.value === "tls";
      s.address.placeholder = tls ? "relay.example.org:5349" : "relay.example.org:3478";
      get("transport-help").textContent = tls
        ? "Use the certificate name and port. The relay needs a trusted certificate and hybrid TLS 1.3 (X25519MLKEM768)."
        : "Relay control traffic is unencrypted. Use TLS when available.";
    };
    s.transport.onchange();
  } else {
    get("transport-help").textContent = "This hub supports UDP only.";
    if (relay?.startsWith("turns:") || relay?.endsWith("?transport=tcp")) {
      form.hidden = true;
      get("servers").textContent += " Reopen with a compatible hub to edit these settings.";
      return;
    }
  }
  s.policy.onchange = () => {
    get("turn").hidden = s.policy.value === "direct";
    if (get("turn").hidden) s.credential.value = "";
    for (const el of [s.address, s.user, s.credential]) el.required = !get("turn").hidden;
  };
  s.policy.onchange();
  form.onsubmit = async e => {
    e.preventDefault();
    if (form.querySelector("button").disabled || !confirm("Replace all private network settings on this hub?")) return;
    form.querySelector("button").disabled = true;
    try {
      const transport = streamTurn ? s.transport.value : "udp";
      const url = `${transport === "tls" ? "turns" : "turn"}:${s.address.value.trim()}?transport=${transport === "udp" ? "udp" : "tcp"}`;
      await send("network", { port: Number(s.port.value), relay_only: s.policy.value === "relay",
        ice_servers: get("turn").hidden ? [] : [{ urls: [url], username: s.user.value, credential: s.credential.value }] });
      get("saved").textContent = "Saved. Restart the hub to apply, then reopen settings.";
    } catch { get("saved").textContent = "Could not confirm the change. Check the address, port and credentials."; }
    finally {
      s.credential.value = "";
      form.querySelector("button").disabled = false;
    }
  };
}

function phoneInvitation(panel, get, send, available, discovery, pairRelay) {
  const open = get("phone"), box = get("invitation");
  const manual = get("add"), devices = get("review");
  const call = (action, fields = {}) => send("invitation", { action, ...fields });
  const recovery = "Review paired devices and revoke any abandoned grant. Retire this mailbox before starting over.";
  open.disabled = !available;
  open.onclick = async () => {
    if (open.hidden || !get("pair").hidden || !get("finish").hidden) return;
    open.hidden = manual.hidden = devices.hidden = true;
    box.hidden = false;
    box.innerHTML = `
      <p class="small" data-info role="status">Checking for a staged mailbox…</p>
      <div data-steps hidden>
        <p class="mono" data-origin style="overflow-wrap:anywhere"></p>
        <form data-start class="stack">
          <label>Phone name <input class="field" name="phone" maxlength="80" autocomplete="off" required></label>
          <label class="small"><input type="checkbox" name="trusted" required> I checked this mailbox address and trust its operator.</label>
          <button class="button" type="submit">Show QR code</button>
        </form>
        <img data-image hidden alt="Private phone invitation" draggable="false" style="max-width:100%;height:auto;image-rendering:pixelated">
        <p class="mono" data-fingerprint style="overflow-wrap:anywhere"></p>
        <form data-authorize class="stack" hidden>
          <label class="small"><input type="checkbox" name="compared" required> I checked the entire fingerprint on my phone and trust it with full dashboard access.</label>
          <label class="small">Type APPROVE, a space and the last 8 characters from the phone.
            <input class="field" name="confirmation" autocomplete="off" spellcheck="false" maxlength="16" required></label>
          <button class="button" type="submit">Approve full access</button>
        </form>
        <p class="small muted" data-time></p>
      </div>
      <button class="button ghost" data-cancel type="button">Close</button>`;
    const el = key => box.querySelector(`[data-${key}]`);
    const info = el("info"), cancel = el("cancel"), image = el("image");
    const start = el("start"), authorize = el("authorize"), fingerprint = el("fingerprint");
    let id, expires, poll, clock, closed = false, approving = false, approved = false;
    const hide = () => {
      image.hidden = true;
      image.removeAttribute("src");
      clearTimeout(poll);
      clearInterval(clock);
      start.reset();
      authorize.reset();
    };
    const close = () => {
      if (closed) return;
      closed = true;
      hide();
      window.removeEventListener("pagehide", close);
      watcher.disconnect();
      box.replaceChildren();
      box.hidden = true;
      open.hidden = manual.hidden = devices.hidden = false;
      if (id && !approving) void call("cancel", { id }).catch(() => {});
    };
    const watcher = new MutationObserver(() => {
      if (!box.isConnected || panel.closest("[hidden]")) close();
    });
    watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("pagehide", close, { once: true });
    cancel.onclick = close;
    const fail = message => {
      if (closed) return;
      hide();
      fingerprint.textContent = "";
      el("steps").hidden = true;
      info.textContent = message;
      cancel.disabled = false;
      cancel.textContent = "Close";
    };
    const tick = () => {
      if (closed) return;
      const left = Math.ceil((expires * 1000 - Date.now()) / 1000);
      if (!(left > 0)) return fail(approved
        ? "The comparison window closed. Access was granted. If you did not verify the approval on the phone, revoke the device and retire the mailbox."
        : `Invitation expired. ${recovery}`);
      el("time").textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} remaining`;
    };
    const read = async () => {
      try {
        const result = await call("read", { id });
        if (closed || el("steps").hidden) return;
        if (result.fingerprint === null) {
          poll = setTimeout(read, 1000);
          return;
        }
        const digest = result.fingerprint;
        if (!/^[a-f0-9]{64}$/.test(digest)) throw Error();
        image.hidden = true;
        image.removeAttribute("src");
        info.textContent = `Compare this whole request fingerprint with ${start.elements.phone.value}.`;
        fingerprint.textContent = digest.match(/.{8}/g).join(" ");
        authorize.hidden = false;
        authorize.onsubmit = async event => {
          event.preventDefault();
          if (closed || approving || el("steps").hidden || authorize.hidden || !authorize.elements.compared.checked) return;
          const confirmation = authorize.elements.confirmation.value;
          if (confirmation !== `APPROVE ${digest.slice(-8)}`) {
            info.textContent = "Confirmation does not match. Compare the whole fingerprint again.";
            authorize.reset();
            return;
          }
          approving = cancel.disabled = authorize.hidden = true;
          fingerprint.textContent = "";
          authorize.reset();
          info.textContent = "Sending approval…";
          try {
            const result = await call("approve", { id, fingerprint: digest, confirmation });
            if (closed || el("steps").hidden) return;
            if (!/^[a-f0-9]{64}$/.test(result.fingerprint)) throw Error();
            approved = true;
            info.textContent = "Access granted. Compare the entire approval fingerprint on the phone before connecting. If it differs or never arrives, revoke the device and retire the mailbox. If it matches but login fails, check Saved pairing on the phone before starting over.";
            fingerprint.textContent = result.fingerprint.match(/.{8}/g).join(" ");
            cancel.disabled = false;
            cancel.textContent = "Done";
          } catch { fail(`Could not confirm delivery. ${recovery}`); }
        };
      } catch { fail(`Could not read the phone request. ${recovery}`); }
    };
    try {
      const staged = await call("review");
      if (closed) return;
      id = staged.id;
      expires = staged.expires;
      info.textContent = discovery && staged.https_discovery
        ? "Check this address carefully. This hub will keep contacting this mailbox for future connections from this phone. Keep this screen private."
        : "Check the exact mailbox address before showing the code. Keep this screen private.";
      el("origin").textContent = staged.origin;
      const relay = pairRelay && staged.relay;
      if (relay) {
        info.textContent += ` This phone must use the dedicated relay ${relay}. Enter its separate client password on the phone.`;
      }
      el("steps").hidden = false;
      cancel.textContent = "Cancel invitation";
      clock = setInterval(tick, 1000);
      tick();
      start.onsubmit = async event => {
        event.preventDefault();
        const name = start.elements.phone.value.trim();
        if (closed || el("steps").hidden || start.hidden || !start.elements.trusted.checked) return;
        if (!name || new TextEncoder().encode(name).length > 80) {
          info.textContent = "Choose a shorter, nonempty phone name.";
          return;
        }
        start.hidden = cancel.disabled = true;
        info.textContent = "Preparing the invitation…";
        try {
          const active = await call("begin", { id, name, origin: staged.origin, ...(relay ? { relay } : {}) });
          if (closed || el("steps").hidden) {
            void call("cancel", { id: active.id }).catch(() => {});
            return;
          }
          id = active.id;
          expires = active.expires;
          tick();
          if (el("steps").hidden) return;
          info.textContent = "On your phone, choose Private network → Scan hub invitation. Verify the address before sending.";
          image.src = `data:image/png;base64,${active.image}`;
          image.hidden = cancel.disabled = false;
          poll = setTimeout(read, 1000);
        } catch { fail(`Could not start the invitation. Check the mailbox and hub clock. ${recovery}`); }
      };
    } catch (error) {
      fail(error.status === 410
        ? "First run orqella private stage-invite ORIGIN OWNER_FILE on this hub. Then close this message and choose Invite a phone within five minutes."
        : "Check that you opened this hub with orqella open and that another invitation is not already in progress.");
    }
  };
}
