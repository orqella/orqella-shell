(function () {
  "use strict";

  // Shell dialogs in stacking order. Use each dialog's real cancel action:
  // hiding it directly would leave pending picker requests or wakes alive.
  const dialogs = [
    { id: "ecoOverlay", cancel: "ecoOverlayClose" },
    { id: "onboarding", cancel: "finishOnboarding", initial: "welcomeTitle" },
    { id: "moduleEditModal", cancel: "cancelModuleEdit", initial: "moduleEditPrompt" },
    { id: "permissionModal", cancel: "cancelPermissions" },
    { id: "wakeModal", cancel: "cancelWake" },
    { id: "pickDirModal", cancel: "pickDirCancel" },
  ];
  const openers = new Map();
  let active = null;
  let lastFocused = null;

  function tabStops(dialog) {
    return [...dialog.querySelectorAll("button, input, select, textarea, summary, a[href], [tabindex]")]
      .filter((node) => node.tabIndex >= 0 && !node.matches(":disabled")
        && node.getClientRects().length && getComputedStyle(node).visibility === "visible");
  }

  function focusInitial() {
    const initial = active.initial && document.getElementById(active.initial);
    (initial || tabStops(active.root)[0])?.focus();
  }

  function restoreFocus(opener, id) {
    // Build and Ecosystem redraw the opener on both open and close.
    if (opener && !opener.isConnected) {
      for (const attr of ["data-edit-module", "data-machine-overlay", "data-review"]) {
        if (!opener.hasAttribute(attr)) continue;
        const key = opener.getAttribute(attr);
        opener = [...document.querySelectorAll(`[${attr}]`)]
          .find((node) => node.getAttribute(attr) === key);
        break;
      }
    }
    if (!opener?.isConnected || opener.closest("[hidden]")) {
      if (id === "wakeModal") opener = document.getElementById("nodeButton");
      if (id === "onboarding") opener = document.querySelector(".brand");
    }
    if (opener && (!active || active.root.contains(opener))) opener.focus();
  }

  function syncDialogs() {
    let closed = null;
    active = null;
    for (const dialog of dialogs) {
      const root = document.getElementById(dialog.id);
      if (!root || root.closest("[hidden]")) {
        if (!closed && openers.has(dialog.id)) closed = { id: dialog.id, opener: openers.get(dialog.id) };
        openers.delete(dialog.id);
        continue;
      }
      if (!openers.has(dialog.id)) {
        const focused = document.activeElement;
        openers.set(dialog.id, focused === document.body ? lastFocused : focused);
      }
      active = { ...dialog, root };
    }
    if (closed) restoreFocus(closed.opener, closed.id);
    if (active && !active.root.contains(document.activeElement)) focusInitial();
  }

  document.addEventListener("focusin", (event) => {
    lastFocused = event.target;
    if (active && !active.root.contains(event.target)) focusInitial();
  });

  // Capture before the shell's global Escape shortcuts can close a second
  // layer (for example, dashboard editing beneath the folder picker).
  document.addEventListener("keydown", (event) => {
    if (!active || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      document.getElementById(active.cancel)?.click();
    } else if (event.key === "Tab") {
      const stops = tabStops(active.root);
      const index = stops.indexOf(document.activeElement);
      if (index < 0 || index === (event.shiftKey ? 0 : stops.length - 1)) {
        event.preventDefault();
        stops[event.shiftKey ? stops.length - 1 : 0]?.focus();
      }
    }
  }, true);

  // Static dialogs toggle hidden, while Build inserts/removes its entire
  // dialog. Also re-establish focus if a live list replaces the focused row.
  new MutationObserver(syncDialogs).observe(document.body, {
    subtree: true, childList: true, attributeFilter: ["hidden", "disabled"],
  });
  syncDialogs();
})();
