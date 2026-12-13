(function (global) {
  "use strict";
  const key = "orqella.dashboards.pending.v2";
  const byId = (list) => new Map(list.map(item => [item.id, item]));
  const equal = (a, b) => a?.name === b?.name &&
    [...new Set([...Object.keys(a?.visible || {}), ...Object.keys(b?.visible || {})])]
      .every(id => a?.visible?.[id] === b?.visible?.[id]);

  function copyName(name, list) {
    const names = new Set(list.map(item => item.name.toLowerCase()));
    for (let n = 1; ; n++) {
      const candidate = `${name.slice(0, 42)} (copy ${n})`;
      if (!names.has(candidate.toLowerCase())) return candidate;
    }
  }

  // Reapply only changes since the version actually displayed. A missing
  // entry on a stale client is never an instruction to delete a new dashboard.
  function merge(base, local, remote, changedLayouts = [], pendingLayouts = []) {
    const before = byId(base), mine = byId(local), result = byId(remote);
    const conflicts = [];
    for (const [id, old] of before) {
      if (mine.has(id) || !result.has(id)) continue;
      if (equal(old, result.get(id)) && !changedLayouts.includes(id)) result.delete(id);
      else conflicts.push({ id, deleted: true, name: result.get(id).name });
    }
    for (const entry of local) {
      const { id } = entry;
      const old = before.get(id), current = result.get(id);
      const lostLayout = !current && pendingLayouts.includes(id);
      if ((!lostLayout && equal(old, entry)) || equal(current, entry)) continue;
      const rename = entry.name !== old?.name;
      const name = rename ? entry.name : current?.name;
      const duplicate = [...result.values()].some(d => d.id !== id &&
        d.name.toLowerCase() === name?.toLowerCase());
      const cards = new Set([...Object.keys(old?.visible || {}), ...Object.keys(entry.visible)]);
      const diverged = current && [...cards].some(card =>
        old?.visible?.[card] !== entry.visible[card] &&
        old?.visible?.[card] !== current.visible[card] &&
        current.visible[card] !== entry.visible[card]);
      if (diverged || duplicate || (old && !current) || (current && (!old ||
          (rename && old.name !== current.name && current.name !== name)))) {
        const copy = { ...entry, id: global.OrqellaStore.newDashboardId(),
          name: copyName(entry.name, [...result.values()]) };
        conflicts.push({ id, copy, name: current?.name });
        result.set(copy.id, copy);
        continue;
      }
      const visible = new Map(Object.entries(current?.visible || {}));
      for (const card of cards) {
        if (old?.visible?.[card] === entry.visible[card]) continue;
        if (typeof entry.visible[card] === "boolean") visible.set(card, entry.visible[card]);
        else visible.delete(card);
      }
      result.set(id, { id, name, visible: Object.fromEntries(visible) });
    }
    const surviving = list => list.map(d => d.id).filter(id => before.has(id) && mine.has(id) && result.has(id));
    const order = surviving(local);
    const reordered = order.join() !== surviving(base).join();
    const dashboards = [...result.values()].map(d =>
      reordered && before.has(d.id) && mine.has(d.id) ? result.get(order.shift()) : d);
    return { dashboards, conflicts };
  }

  function pending() {
    try {
      const value = JSON.parse(global.OrqellaStore.storage().getItem(key));
      if (Array.isArray(value?.base) && Array.isArray(value?.dashboards)) return value;
    } catch {}
    return null;
  }

  function persist(value) {
    try {
      if (value) global.OrqellaStore.storage().setItem(key, JSON.stringify(value));
      else global.OrqellaStore.storage().removeItem(key);
      return true;
    } catch { return false; }
  }
  function migrateV1(local, server) {
    const ids = new Set(server.map(d => d.id));
    const names = new Set(server.map(d => d.name.toLocaleLowerCase()));
    return local.filter(d => !ids.has(d.id) && !names.has(d.name.toLocaleLowerCase()));
  }
  global.OrqellaSync = { pending, persist, merge, copyName, migrateV1 };
})(globalThis);
