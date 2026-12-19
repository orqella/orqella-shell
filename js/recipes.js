(function (global) {
  "use strict";

  const FORMAT = "orqella.dashboard-recipe";
  const MAX_FILE_BYTES = 512 * 1024;
  const MAX_CARDS = 512;
  const MODULE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

  // Manifest versions can be free text. Don't share arbitrary strings or
  // machine-specific build metadata as part of a recipe.
  function releaseVersion(value) {
    if (typeof value !== "string") return null;
    const [release] = value.split("+", 1);
    return release.length <= 64
      && /^v?\d+(?:\.\d+){0,2}(?:-(?:alpha|beta|rc|dev|preview)[.-]?\d*)?$/i.test(release)
      ? release : null;
  }

  // Recipe slots contain only bare IDs. Never serialize the hub's node keys.
  function cleanLayout(layout, ids) {
    const Store = global.OrqellaStore;
    const { desktop, mobile } = Store.normalizeDashboardLayout(layout).profiles;
    const clean = Store.defaultDashboardLayout();
    const grid = clean.profiles.desktop;
    grid.columns = desktop.columns;
    const selected = (order) => [...new Set(order.filter((id) => ids.has(id)))];
    grid.fullWidth = selected(desktop.fullWidth);
    for (const [source, target] of [[desktop, grid], [mobile, clean.profiles.mobile]]) {
      target.order = selected(source.order);
      for (const id of ids) {
        const size = source.sizes[id];
        const dimensions = {};
        if (Number.isInteger(size?.height)) {
          dimensions.height = Store.clampInt(size.height, 1, Store.OVERVIEW_MAX_ROWS, 3);
        }
        if (target === grid && (Number.isInteger(size?.width) || size?.width === "full")) {
          dimensions.width = size.width === "full" ? 0 : Store.clampInt(size.width, 0, grid.columns, 1);
        }
        if (Object.keys(dimensions).length) target.sizes[id] = dimensions;
      }
    }
    for (const id of ids) {
      const pos = desktop.positions[id];
      if (Number.isInteger(pos?.x) && pos.x >= 0 && pos.x < grid.columns
        && Number.isInteger(pos.y) && pos.y >= 0 && pos.y < 200) {
        grid.positions[id] = { x: pos.x, y: pos.y };
      }
    }
    for (const profile of Object.values(clean.profiles)) {
      if (JSON.stringify(profile).length > 128 * 1024) throw new Error("Layout is too large.");
    }
    return clean;
  }

  // Project both directions through the same allowlist. Array positions are
  // anonymous machine slots; no dashboard or machine labels cross the boundary.
  function sanitizeRecipe(value) {
    const profiles = value?.layout?.profiles;
    const isObject = (profile) => profile && typeof profile === "object" && !Array.isArray(profile);
    if (value?.format !== FORMAT || value.version !== 1 || !Array.isArray(value.machines)
      || !value.machines.length || !isObject(profiles?.desktop) || !isObject(profiles.mobile)) {
      throw new Error("Expected an Orqella dashboard recipe (version 1).");
    }
    const ids = new Set();
    let count = 0;
    const machines = value.machines.map((machine) => {
      if (!Array.isArray(machine?.modules) || !machine.modules.length) {
        throw new Error("A recipe machine has no cards.");
      }
      const seen = new Set();
      const modules = machine.modules.map((module) => {
        const id = module?.id;
        if (typeof id !== "string" || !MODULE_ID.test(id) || seen.has(id)) {
          throw new Error("Invalid or duplicate module ID.");
        }
        if (++count > MAX_CARDS) throw new Error("Too many recipe cards.");
        seen.add(id);
        ids.add(id);
        return { id, version: releaseVersion(module.version) };
      });
      if (!Object.hasOwn(machine, "layout")) return { modules };
      if (!isObject(machine.layout?.profiles?.desktop) || !isObject(machine.layout?.profiles?.mobile)) {
        throw new Error("Invalid machine layout.");
      }
      return { modules, layout: cleanLayout(machine.layout, seen) };
    });
    const recipe = { format: FORMAT, version: 1, machines, layout: cleanLayout(value.layout, ids) };
    // Numeric indices into the flattened anonymous module list preserve
    // interleaving without serializing a machine ID or display name.
    if (value.order !== undefined) {
      recipe.order = {};
      for (const profile of ["desktop", "mobile"]) {
        const order = value.order?.[profile];
        if (!Array.isArray(order) || order.length > count || new Set(order).size !== order.length ||
            order.some(i => !Number.isInteger(i) || i < 0 || i >= count)) throw new Error("Invalid recipe card order.");
        recipe.order[profile] = order.slice();
      }
    }
    return recipe;
  }

  function cardKey(node, id) {
    return node === "local" ? id : `${node}:${id}`;
  }

  // Select and rename only known card keys; cleanLayout strips nested extras.
  function mapLayout(layout, keys, result = global.OrqellaStore.defaultDashboardLayout()) {
    const { profiles } = global.OrqellaStore.normalizeDashboardLayout(layout);
    for (const profile of ["desktop", "mobile"]) {
      const from = profiles[profile], to = result.profiles[profile];
      if (profile === "desktop") to.columns = from.columns;
      for (const id of from.order) if (keys.has(id)) to.order.push(keys.get(id));
      for (const [source, target] of keys) {
        for (const field of profile === "desktop" ? ["sizes", "positions"] : ["sizes"]) {
          if (Object.hasOwn(from[field], source)) to[field][target] = from[field][source];
        }
      }
    }
    return result;
  }

  function exportRecipe(dashboard, inventories) {
    const machines = [];
    const fallback = new Map(), selected = new Set(), indices = new Map();
    for (const [node, inventory] of inventories) {
      const modules = inventory.filter((module) => {
        if (!module.has_overview || !module.enabled) return false;
        const visible = dashboard.visible[cardKey(node, module.id)];
        return typeof visible === "boolean" ? visible
          : node === "local" && dashboard.defaultVisible === true && module.overview_default !== false;
      });
      if (!modules.length) continue;
      const keys = new Map();
      for (const { id } of modules) {
        const key = cardKey(node, id);
        indices.set(key, indices.size);
        keys.set(key, id);
        if (!selected.has(id)) fallback.set(key, id);
        selected.add(id);
      }
      machines.push({ modules, layout: mapLayout(dashboard.layout, keys) });
    }
    if (!machines.length) throw new Error("This dashboard has no available cards to export.");
    if (machines.length === 1) delete machines[0].layout;
    const result = { format: FORMAT, version: 1, machines, layout: mapLayout(dashboard.layout, fallback) };
    if (machines.length > 1) {
      const { profiles } = mapLayout(dashboard.layout, indices);
      result.order = { desktop: profiles.desktop.order, mobile: profiles.mobile.order };
    }
    return sanitizeRecipe(result);
  }

  function nodesFor(state) {
    const nodes = state.nodes || [];
    return [nodes.find((node) => node.id === "local") || { id: "local", name: "This hub" },
      ...nodes.filter((node) => node.id !== "local")];
  }

  async function inventoryFor(node, { state, target }) {
    if (node.id === "local") return state.localModules;
    if (node.online === false) return null;
    if (node.id === state.node && !state.modulesError) return state.modules;
    try {
      return await target(node.id).modules();
    } catch {
      return null;
    }
  }

  async function download(dashboard, context) {
    const { state } = context;
    const picks = Object.keys(dashboard.visible).filter((key) => dashboard.visible[key] === true);
    const nodes = nodesFor(state).filter((node) => node.id === "local"
      || picks.some((key) => key.startsWith(`${node.id}:`)));
    if (picks.some(key => key.includes(":") && !nodes.some(node => key.startsWith(`${node.id}:`)))) {
      throw new Error("Reconnect missing dashboard machines before exporting.");
    }
    const entries = await Promise.all(nodes.map(async (node) => {
      const modules = await inventoryFor(node, context);
      if (!modules) throw new Error("A dashboard machine is unavailable. Reconnect it and try again.");
      return [node.id, modules];
    }));
    const recipe = exportRecipe(dashboard, entries);
    const blob = new Blob([JSON.stringify(recipe)], { type: "application/json" });
    if (blob.size > MAX_FILE_BYTES) throw new Error("Recipe is too large.");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "orqella-dashboard.recipe.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function availability(card, inventory) {
    if (!inventory) return "Inventory unavailable";
    const installed = inventory.find((module) => module.id === card.id);
    if (!installed) return "Missing";
    if (!installed.enabled) return "Disabled";
    if (!installed.has_overview) return "No overview card";
    const version = releaseVersion(installed.version);
    if (card.version && version !== card.version) return `Different version: ${version || "unknown"}`;
    return "Installed";
  }

  function previewRecipe(panel, recipe, context) {
    const { state, toast, saveSharedDashboards, render } = context;
    const Store = global.OrqellaStore;
    panel.innerHTML = `
      <div class="separator"></div>
      <h3>Import preview</h3>
      <div class="small theme-path" data-summary></div>
      <label class="stack-sm small">New dashboard name
        <input class="field" maxlength="60" autocomplete="off">
      </label>
      <p class="small">Map each group to a machine. Groups can share a machine if their cards differ. Missing cards keep their place until you install the modules yourself.</p>
      <div class="stack-sm" data-machines></div>
      <div class="row wrap">
        <button type="button" class="button" disabled>Import dashboard</button>
        <button type="button" class="button ghost">Cancel</button>
      </div>`;
    const name = panel.querySelector("input");
    const [confirm, cancel] = panel.querySelectorAll("button");
    const nameTaken = (text) => state.dashboards.some((entry) => entry.name.toLowerCase() === text.toLowerCase());
    name.value = "Imported dashboard";
    for (let n = 2; nameTaken(name.value); n++) name.value = `Imported dashboard ${n}`;
    const { desktop, mobile } = recipe.layout.profiles;
    panel.querySelector("[data-summary]").textContent =
      `Desktop: ${desktop.columns} columns · Mobile order: ${mobile.order.join(", ") || "default"}`;

    const nodes = nodesFor(state);
    const pending = new Map();
    const mappings = recipe.machines.map(({ modules }, index) => {
      const group = document.createElement("div");
      group.className = "stack-sm";
      group.innerHTML = `
        <label class="small stack-sm">Machine ${index + 1}<select class="field"></select></label>
        <div class="stack-sm small" role="status"></div>`;
      panel.querySelector("[data-machines]").append(group);
      const select = group.querySelector("select");
      const status = group.querySelector("[role=status]");
      for (const node of nodes) {
        select.add(new Option(`${node.name || node.id}${node.online === false ? " (offline)" : ""}`, node.id));
      }
      select.onchange = async () => {
        const node = nodes[select.selectedIndex];
        const request = inventoryFor(node, context);
        pending.set(select, request);
        confirm.disabled = true;
        status.textContent = "Checking modules…";
        const inventory = await request;
        if (pending.get(select) !== request) return;
        status.replaceChildren();
        for (const card of modules) {
          const row = document.createElement("div");
          row.className = "row wrap";
          const label = document.createElement("span");
          label.className = "mono theme-path";
          label.textContent = `${card.id}${card.version ? ` ${card.version}` : ""}`;
          const badge = document.createElement("span");
          badge.textContent = availability(card, inventory);
          badge.className = badge.textContent === "Installed" ? "chip ok" : "chip warn";
          row.append(label, badge);
          status.append(row);
        }
        pending.delete(select);
        confirm.disabled = pending.size > 0;
      };
      void select.onchange();
      return select;
    });

    cancel.onclick = () => panel.replaceChildren();
    confirm.onclick = () => {
      const title = name.value.trim();
      if (!title || nameTaken(title)) {
        toast("Choose a name", "Give this dashboard a unique name.", "bad");
        name.focus();
        return;
      }
      if (state.dashboards.length >= 50) {
        toast("Dashboard limit reached", "This hub supports up to 50 dashboards.", "bad");
        return;
      }
      const visible = {};
      const mapped = [];
      const layout = Store.defaultDashboardLayout();
      for (const [index, machine] of recipe.machines.entries()) {
        const node = mappings[index].value;
        const keys = new Map();
        if (!nodesFor(state).some((entry) => entry.id === node)) {
          toast("Machine no longer available", "Choose another machine.", "bad");
          return;
        }
        for (const { id } of machine.modules) {
          const key = cardKey(node, id);
          if (Object.hasOwn(visible, key)) {
            toast("Duplicate card", `${id} is already mapped to ${node}. Choose another machine for group ${index + 1}.`, "bad");
            mappings[index].focus();
            return;
          }
          if (key.length > 200) {
            toast("Cannot map card", "The machine and module IDs are too long together.", "bad");
            return;
          }
          visible[key] = true;
          mapped.push(key);
          keys.set(id, key);
        }
        mapLayout(machine.layout || recipe.layout, keys, layout);
      }
      layout.profiles.desktop.columns = desktop.columns;
      if (recipe.order) for (const profile of ["desktop", "mobile"]) {
        layout.profiles[profile].order = recipe.order[profile].map(index => mapped[index]);
      }
      if (Object.values(layout.profiles).some(profile => new Blob([JSON.stringify(profile)]).size > 128 * 1024)) {
        toast("Layout is too large", "Try a smaller recipe.", "bad");
        return;
      }
      confirm.disabled = true;
      const id = Store.newDashboardId();
      state.dashboards.push({ id, name: title, defaultVisible: false, visible, layout });
      if (Array.isArray(state.pageOrder)) {
        state.pageOrder.push(Store.dashboardPageKey(id));
        Store.savePageOrder(state);
      }
      saveSharedDashboards("Recipe imported", id);
      render();
    };
  }

  function mount(context) {
    const { container, state, toast } = context;
    container.innerHTML = `<article class="card stack-sm">
      <h2>Dashboard recipes</h2>
      <p class="small">Share desktop and mobile layouts with visible module IDs and versions. JSON files omit dashboard names, machine identities, settings and permissions.</p>
      <div class="install-bar">
        <select class="field" aria-label="Dashboard to export"></select>
        <button type="button" class="button ghost">Export recipe</button>
        <button type="button" class="button ghost">Import recipe</button>
        <input type="file" accept=".json,application/json" hidden>
      </div>
      <div class="stack-sm" data-preview></div>
    </article>`;
    const select = container.querySelector("select");
    const [save, load] = container.querySelectorAll("button");
    const input = container.querySelector("input");
    const panel = container.querySelector("[data-preview]");
    for (const dashboard of state.dashboards) select.add(new Option(dashboard.name, dashboard.id));
    save.disabled = select.disabled = !state.dashboards.length;
    save.onclick = async () => {
      save.disabled = true;
      try {
        await download(state.dashboards.find((entry) => entry.id === select.value), context);
      } catch (error) {
        toast("Could not export recipe", error.message, "bad");
      } finally {
        save.disabled = false;
      }
    };
    load.onclick = () => input.click();
    input.onchange = async () => {
      const [file] = input.files;
      if (!file) return;
      input.value = "";
      panel.replaceChildren();
      load.disabled = true;
      try {
        if (file.size > MAX_FILE_BYTES) throw new Error("Recipes must be 512 KB or smaller.");
        const recipe = sanitizeRecipe(JSON.parse(await file.text()));
        previewRecipe(panel, recipe, context);
      } catch (error) {
        toast("Could not import recipe", error instanceof SyntaxError ? "Invalid JSON file." : error.message, "bad");
      } finally {
        load.disabled = false;
      }
    };
  }

  global.OrqellaRecipes = { mount, exportRecipe, sanitizeRecipe };
})(typeof window !== "undefined" ? window : globalThis);
