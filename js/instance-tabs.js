// Optional page chrome. Each installation owns its own tab IDs, document,
// RPCs and sockets. Only this dashboard sees the combined tab strip.
export function createInstanceTabs(global = window) {
  let attached;
  let activeNode;
  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }
  function button(label, text, action) {
    const el = element("button", "icon-button", text);
    el.type = "button";
    el.title = label;
    el.setAttribute("aria-label", label);
    el.onclick = event => { if (event.isTrusted) action(); };
    return el;
  }

  // The chooser, including the current machine, belongs to the trusted host.
  // No inventory grant or peer address is needed inside the module.
  function machineLabel(row, rows) {
    return rows.some(other => other !== row && other.name === row.name)
      ? `${row.name} · ${row.node}` : row.name;
  }
  function choose(rows, owner, anchor, signal) {
    const source = rows.find(row => row.node === owner);
    if (rows.length === 1) return source;
    const menu = element("dialog", "instance-menu");
    menu.setAttribute("aria-label", "New tab on machine");
    menu.append(element("strong", "small muted", "New tab on"));
    return new Promise(resolve => {
      function finish(value) {
        signal.removeEventListener("abort", cancel);
        menu.close();
        menu.remove();
        resolve(value);
      }
      const cancel = () => finish(null);
      for (const row of rows) {
        const name = machineLabel(row, rows);
        const action = button(name, name, () => finish(row));
        action.className = "button ghost";
        action.disabled = row.state !== "online";
        if (row !== source && (!/^ml-dsa-65:[a-f0-9]{64}$/.test(source.signer) || row.signer !== source.signer)) {
          action.append(element("small", "muted", row.signer ? `Different publisher · ${row.signer}` : "Private installation"));
        }
        menu.append(action);
      }
      menu.oncancel = event => { event.preventDefault(); cancel(); };
      menu.onclick = event => {
        const box = menu.getBoundingClientRect();
        if (event.target === menu && (event.clientX < box.left || event.clientX > box.right ||
            event.clientY < box.top || event.clientY > box.bottom)) cancel();
      };
      signal.addEventListener("abort", cancel, { once: true });
      document.body.append(menu);
      const rect = anchor.getBoundingClientRect();
      menu.style.top = `${rect.bottom + 4}px`;
      menu.style.right = `${Math.max(8, innerWidth - rect.right)}px`;
      menu.showModal();
    });
  }

  function attach({ frame, channel, port, host, source, node, theme, toast, current, openExternalUrl, updateTitle, machineName }) {
    if (attached || !current() || channel.signal.aborted) return port.close();
    const container = frame.parentElement;
    const owner = source().remote_node || "local";
    const main = { frame, port, name: machineName?.(owner) || node(owner)?.name || owner, tabs: [] };
    const panes = new Map([[owner, main]]);
    attached = panes;
    const bar = element("div", "instance-bar");
    const strip = element("div", "instance-strip");
    strip.setAttribute("role", "tablist");
    strip.setAttribute("aria-label", `${source().name} tabs`);
    const plus = button("New tab", "＋", newTab);
    plus.setAttribute("aria-haspopup", "dialog");
    const actions = button("Tab actions", "⋯", () => send(active, "menu"));
    bar.append(strip, plus, actions);
    let active = main;
    let pending;
    let order = [];

    function send(pane, type, id) {
      if (!pane.paused && current()) pane.port?.postMessage({ type, id });
    }
    function select(pane, id, close = false) {
      if (!current() || pane.paused || !pane.ready) return;
      pending?.abort();
      active = pane;
      for (const other of panes.values()) other.frame.hidden = other !== pane;
      pane.selected = id;
      render();
      send(pane, close ? "close" : "select", id);
    }
    function render() {
      activeNode = active.node || owner;
      if (current()) updateTitle?.(activeNode);
      actions.disabled = !!active.paused;
      strip.replaceChildren();
      for (const { pane, id } of order) {
        const tab = pane.tabs.find(t => t.id === id);
        const selected = active === pane && pane.selected === id;
        const label = `${pane.name} · ${tab.title}${pane.paused ? " · Disconnected" : ""}`;
        const item = element("div", `instance-tab${selected ? " active" : ""}`);
        const pick = button(label, "", () => select(pane, id));
        pick.className = "instance-pick";
        pick.setAttribute("role", "tab");
        pick.setAttribute("aria-selected", String(selected));
        pick.append(element("bdi", "", pane.name), element("bdi", "muted", pane.paused ? "Disconnected" : tab.title));
        const close = button(`Close ${label}`, "×", () => select(pane, id, true));
        close.className = "instance-close";
        pick.disabled = close.disabled = !!pane.paused;
        item.append(pick, close);
        strip.append(item);
      }
      strip.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    function remove(id, pane) {
      if (panes.get(id) !== pane) return;
      panes.delete(id);
      pane.port?.close();
      pane.view?.dispose();
      order = order.filter(item => item.pane !== pane);
      if (active === pane) {
        // A withdrawal is not a user selection: don't focus another machine's shell.
        active = main;
        frame.hidden = false;
      }
      render();
    }
    function listen(pane, connected) {
      pane.port.onmessage = ({ data }) => {
        if (channel.signal.aborted || !data || !pane.frame.isConnected) return;
        if (data.type === "joined" && !pane.ready) {
          pane.ready = true;
          if (pane === main) frame.before(bar);
          connected?.();
          return;
        }
        if (!pane.ready || pane.paused) return;
        if (data.type === "choose" && pane === active) return newTab(pane);
        if (data.type !== "tabs" || !Array.isArray(data.tabs) || data.tabs.length > 64) return;
        const ids = new Set();
        for (const tab of data.tabs) {
          if (!tab || typeof tab.id !== "string" || !tab.id || tab.id.length > 128 || ids.has(tab.id) ||
              typeof tab.title !== "string" || tab.title.length > 160) return;
          ids.add(tab.id);
        }
        const emptied = pane.tabs.length > 0 && !ids.size;
        pane.tabs = data.tabs;
        pane.selected = ids.has(data.selected) ? data.selected : null;
        order = order.filter(item => item.pane !== pane || ids.has(item.id));
        for (const id of ids) {
          if (!order.some(item => item.pane === pane && item.id === id)) order.push({ pane, id });
        }
        if (emptied && active === pane) {
          const last = order.findLast(item => !item.pane.paused);
          if (last) select(last.pane, last.id);
          else if (pane !== main) select(main, main.selected);
        }
        if (emptied && pane !== main && active !== pane) return remove(pane.node, pane);
        render();
      };
      pane.port.postMessage({ type: "join", secondary: pane !== main });
    }

    async function mount(link, signal, label) {
      const target = node(link.node);
      if (!target) throw new Error();
      const modules = await global.OrqellaApi.target(link.node).modules(signal);
      signal.throwIfAborted();
      const module = modules.find(m => m.id === link.module && m.enabled && m.has_page);
      if (!current() || !module || !host.matchesInstance(module, link.expected)) throw new Error();
      const existing = panes.get(link.node);
      if (existing) {
        if (existing.paused || !existing.ready || existing.revision !== link.revision) throw new Error();
        return existing;
      }
      const pane = { node: link.node, name: label, tabs: [], revision: link.revision };
      const drop = () => remove(link.node, pane);
      const ready = new Promise((resolve, reject) => {
        const fail = () => {
          if (panes.get(link.node) !== pane) return;
          if (pane.ready && pane.tabs.length && !channel.signal.aborted) {
            toast(`${label} disconnected`, "Reopen the module on that machine to reconnect.", "bad");
          }
          reject(new Error());
          drop();
        };
        signal.addEventListener("abort", fail, { once: true });
        pane.view = global.OrqellaApi.mountPage(host, container, {
          // This constant only suppresses auto-start. Never encode a user
          // action, a tab ID or the source machine in the destination URL.
          node: target, module, theme: theme(), path: "/?__orqella_pane=1",
          handlers: {
            "external.open": ({ url }, caller) => {
              if (pane !== active) throw new Error();
              return openExternalUrl(url, caller.signal, pane.frame);
            },
          },
          onEvent({ type }) {
            if (["error", "timeout", "unavailable", "closed", "replaced"].includes(type) ||
                (type === "loading" && pane.ready)) return fail();
            if (type === "paused" || type === "resumed") {
              pane.paused = type === "paused";
              if (pane.paused && !pane.ready) return fail();
              render();
            }
          },
        });
        pane.frame = pane.view.frame;
        pane.frame.hidden = true;
        panes.set(link.node, pane);
        const url = new URL(pane.frame.src);
        const nonce = new URLSearchParams(url.hash.slice(1)).get("__orqella_frame");
        const origin = pane.frame.sandbox.contains("allow-same-origin") ? url.origin : "null";
        global.addEventListener("message", event => {
          if (event.source !== pane.frame.contentWindow || event.origin !== origin || !nonce ||
              event.data?.type !== "orqella:instance-tabs" || event.data.nonce !== nonce ||
              !event.ports[0] || pane.port) return;
          pane.port = event.ports[0];
          listen(pane, () => {
            signal.removeEventListener("abort", fail);
            resolve(pane);
          });
        }, { signal });
      });
      return ready;
    }

    async function newTab(initiator = active) {
      if (pending || !current()) return;
      const control = pending = new AbortController();
      const signal = AbortSignal.any([control.signal, channel.signal, AbortSignal.timeout(45000)]);
      plus.disabled = true;
      plus.setAttribute("aria-busy", "true");
      try {
        let label, destination;
        const picker = host.createInstanceHost(global.OrqellaApi.request, async link => {
          destination = await mount(link, signal, label);
        }, { async choose(rows, id) {
          // A shortcut in a peer must never implicitly create a local tab
          // if the peer disappeared while discovery was running.
          if (initiator !== main && !rows.some(row => row.node === initiator.node)) throw new Error();
          const selected = await choose(rows, id, plus, signal);
          if (!selected) return null;
          label = machineLabel(selected, rows);
          if (selected.node !== id) return selected;
          destination = main;
          return null;
        } });
        await picker({ op: "pick", module: source(), nonce: channel.nonce, params: {} }, { signal, target: owner });
        signal.throwIfAborted();
        if (!destination || !current()) return;
        destination.name = label;
        active = destination;
        for (const pane of panes.values()) pane.frame.hidden = pane !== active;
        render();
        send(destination, "new");
      } catch {
        if (!control.signal.aborted && !channel.signal.aborted) toast("Could not open tab", "Check the machine and module permissions, then try again.", "bad");
      } finally {
        control.abort();
        pending = null;
        plus.disabled = false;
        plus.removeAttribute("aria-busy");
      }
    }
    channel.signal.addEventListener("abort", () => {
      attached = null;
      activeNode = undefined;
      bar.remove();
      frame.hidden = false;
      for (const pane of panes.values()) {
        pane.port?.close();
        pane.view?.dispose();
      }
    }, { once: true });
    listen(main);
  }
  return {
    attach,
    activeNode: () => activeNode,
    updateTheme(theme) {
      if (attached) for (const pane of attached.values()) pane.view?.update({ theme });
    },
  };
}
