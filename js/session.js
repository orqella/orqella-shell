(function (global) {
  "use strict";

  global.OrqellaSession = function ({ $, nativeDisconnect }) {
    window.__orqellaSessionReady = false;
    let sessionKind = "local";
    let session;
    let watchShell;

    async function bootstrapSession() {
      try {
        const path = "/__orqella/recovery" + location.search;
        $("sessionRecovery").href = global.OrqellaClient?.documentUrl?.(path) ?? path;
        const kit = await import("./kit.js");
        watchShell = kit.watchShell;
        let exchanged = false;
        session = kit.createSession({ onState: ({ phase }) => { if (phase === "exchanging") exchanged = true; } });
        const { phase, kind, code } = await session.connect();
        sessionKind = kind;
        if (phase !== "authorized") {
          if (code === "reconnect_required") location.reload();
          window.__orqellaSessionError = { code: phase === "reconnecting" ? "network" : code };
          return false;
        }
        global.OrqellaApi.bind(session);
        let reconnecting = false;
        session.subscribe(({ phase, code }) => {
          if (phase === "authorized" && reconnecting) global.OrqellaEcosystem?.resumePins();
          reconnecting = phase === "reconnecting";
          if (["locked", "closed", "incompatible"].includes(phase)) {
            global.OrqellaEcosystem?.unmount();
            global.OrqellaBuild?.endSession?.();
            global.OrqellaSettings?.endSession?.();
            global.OrqellaFrames?.retireSession();
            global.OrqellaStore?.close();
          }
          if (phase === "locked" && window.__orqellaSessionReady) {
            window.__orqellaSessionError = { code };
            showLockedShell();
            if (!["session_changed", "continuity_unknown", "dashboard_disabled"].includes(code)) location.reload();
          }
        });
        window.addEventListener("pagehide", () => session.close(), { once: true });
        window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
        if (!exchanged) return true;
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
      const local = sessionKind === "local" && !["network", "dashboard_disabled"].includes(code);
      const disconnect = nativeDisconnect();
      let title = "Access denied";
      let detail;
      if (code === "dashboard_disabled") {
        title = "Dashboard disabled";
        detail = "This machine is running in node-only mode. Open a dashboard on another hub to manage it.";
      } else if (code === "session_changed" || code === "continuity_unknown") {
        title = "Session changed";
        detail = "The previous connection could not be verified. Retry to open the dashboard in a fresh session.";
      } else if (code === "network") {
        title = "Can’t check access";
        detail = "Check that the hub is running and reachable, then try again.";
      } else if (code === "cookie") {
        detail = "The session could not be saved. Allow cookies for this hub and reopen it.";
      } else if (local) {
        title = "Unlock Orqella";
        detail = "Run this command on this computer. When the dashboard opens in this browser profile, return here and try again to open your bookmark. You can also use Desktop → Use Local Service.";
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
      $("openLocal").hidden = true;
      $("retryUnlock").hidden = false;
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
      window.dispatchEvent(new Event("orqella:shell-ready"));
    }

    // Drop the previous hub's DOM and timers on expiry. A reloaded Serve tab
    // can verify itself again; a local tab must present a new proof.
    async function checkSessionExpiry() {
      if (!window.__orqellaSessionReady) return;
      // A peer or an upstream may send its own 401. Only reload for our own
      // expired session, to avoid a reload loop while that service is down.
      await session.check();
    }

    function watchDashboard(info, pending) {
      const panel = $("shellChange");
      const line = panel.querySelector("span");
      const reload = $("reloadChange");
      const later = $("deferChange");
      let active;
      watchShell(session, info, notice => {
        active = notice;
        panel.hidden = !notice;
        line.textContent = notice ? `Next dashboard: ${notice.label}` : "";
        reload.disabled = false;
        later.onclick = notice?.later ?? null;
        reload.onclick = !notice ? null : async () => {
          if (global.OrqellaBuild?.hasDrafts()) {
            line.textContent = "Copy or clear your unsent Build drafts before reloading. You can choose Later.";
            return;
          }
          const warning = pending() ? "Dashboard changes are still waiting to be saved. " : "";
          if (!confirm(`Reload to open ${notice.label}?\n${warning}Unsaved work in this tab may be lost.`)) return;
          reload.disabled = true;
          if (!await notice.reload() && active === notice) {
            reload.disabled = false;
            line.textContent = `Could not verify ${notice.label}. Check the hub connection and try again.`;
          }
        };
      });
    }

    return { bootstrapSession, showLockedShell, checkSessionExpiry, watchDashboard };
  };
})(window);
