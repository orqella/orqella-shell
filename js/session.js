(function (global) {
  "use strict";

  global.OrqellaSession = function ({ $, nativeShell, nativeDisconnect, transportParam }) {
    window.__orqellaSessionReady = false;
    let sessionKind = "local";

    // Keep a lost connection from leaving the client on Checking access
    // indefinitely. Never retry a credential exchange automatically.
    async function sessionRequest(endpoint, options) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(`/__orqella/${endpoint}`, {
          ...options, cache: "no-store", signal: controller.signal,
        });
        const body = await response.json().catch(() => ({}));
        return { ok: response.ok, body };
      } finally {
        clearTimeout(timer);
      }
    }

    let checking;
    function sessionStatus() {
      // Focus and several simultaneous API 401s can all check the same cookie.
      checking ??= sessionRequest("session").then(({ ok, body }) => {
        if (!ok || typeof body?.privileged !== "boolean") throw new Error("Session status unavailable");
        return body;
      }).finally(() => { checking = null; });
      return checking;
    }

    async function bootstrapSession() {
      const params = new URLSearchParams(location.hash.replace(/^#/, ""));
      const nativeCode = params.get("orqella_native") || "";
      const token = params.get("orqella_bootstrap") || "";
      // Remove credentials even when the exchange fails or the cookie is valid.
      if (nativeCode || token) {
        history.replaceState(null, "", location.pathname + location.search);
      }
      sessionKind = nativeCode || nativeShell() ? "native" : "local";
      try {
        const status = await sessionStatus();
        // The daemon knows the Serve host even behind a loopback/WASM gateway.
        // Older daemons don't include this hint.
        const remote = status.tailnet ?? Boolean(transportParam() || location.hostname.endsWith(".ts.net") || nativeShell());
        if (!nativeCode && !token && remote) sessionKind = "tailnet";
        if (status.privileged === true) return true;
        if (!nativeCode && !token && !remote) return false;
        const endpoint = nativeCode ? "native-session" : token ? "bootstrap" : "tailnet-session";
        const response = await sessionRequest(endpoint, {
          method: "POST",
          headers: token && !nativeCode
            ? { "X-Orqella-Bootstrap": token }
            : { "Content-Type": "application/json", "X-Orqella": "1" },
          body: nativeCode ? JSON.stringify({ code: nativeCode }) : undefined,
        });
        if (!response.ok) {
          window.__orqellaSessionError = response.body;
          return false;
        }
        // A gateway or a browser blocking cookies may discard Set-Cookie.
        if ((await sessionStatus()).privileged !== true) {
          window.__orqellaSessionError = { code: "cookie" };
          return false;
        }
        const theme = new URL($("themeStylesheet").href);
        theme.searchParams.set("session", "1");
        $("themeStylesheet").href = theme.href;
        return true;
      } catch (_) {
        window.__orqellaSessionError = { code: "network" };
        return false;
      }
    }

    function showLockedShell() {
      window.__orqellaSessionReady = false;
      $("app").hidden = true;
      $("sessionBanner").hidden = false;
      const code = window.__orqellaSessionError?.code;
      const local = sessionKind === "local" && code !== "network";
      const disconnect = nativeDisconnect();
      let title = "Access denied";
      let detail;
      if (code === "network") {
        title = "Can’t check access";
        detail = "Check that the hub is running and reachable, then try again.";
      } else if (code === "cookie") {
        detail = "The session could not be saved. Allow cookies for this hub and reopen it.";
      } else if (local) {
        title = "Unlock Orqella";
        detail = "Run this command in a terminal on this machine to open an authorized browser tab. You can also use the desktop app.";
      } else if (sessionKind === "native") {
        detail = "The activation code is missing or expired. Reconnect to this hub from the app.";
      } else if (code === "identity_not_allowed") {
        detail = "This Tailscale login isn’t allowed. Ask the hub owner to check the browser_users list.";
      } else if (code === "browser_control_disabled" || code === "tailnet_disabled") {
        detail = "Browser access over Tailscale is disabled on this hub. Contact the hub owner.";
      } else {
        detail = "The hub couldn’t verify this Tailscale device. Check your login and reconnect through the hub’s Serve URL.";
      }
      $("sessionTitle").textContent = title;
      $("sessionBannerText").textContent = detail;
      $("sessionActions").hidden = false;
      $("unlockCommand").hidden = $("copyUnlock").hidden = !local;
      $("copyUnlock").onclick = async () => {
        try {
          await navigator.clipboard.writeText($("unlockCommand").textContent);
          $("copyUnlock").textContent = "Copied";
        } catch (_) {
          $("copyUnlock").textContent = "Select and copy the command";
        }
      };
      $("retryUnlock").onclick = () => location.reload();
      $("disconnectLocked").hidden = !disconnect;
      $("disconnectLocked").onclick = disconnect;
    }

    // Drop the previous hub's DOM and timers on expiry. A reloaded Serve tab
    // can verify itself again; a local tab must present a new proof.
    async function checkSessionExpiry() {
      if (!window.__orqellaSessionReady) return;
      // A peer or an upstream may send its own 401. Only reload for our own
      // expired session, to avoid a reload loop while that service is down.
      const status = await sessionStatus();
      if (status.privileged === true || !window.__orqellaSessionReady) return;
      showLockedShell();
      location.reload();
    }

    return { bootstrapSession, showLockedShell, checkSessionExpiry };
  };
})(window);
