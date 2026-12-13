import assert from "node:assert/strict";
import { test } from "node:test";
import "../js/store.js";
import "../js/sync.js";

const { merge } = globalThis.OrqellaSync;
const home = { id: "home", name: "Home", visible: {} };
const studio = { id: "studio", name: "Studio", visible: { cpu: true } };
const lab = { id: "lab", name: "Lab", visible: { disk: true } };

test("independent additions survive either save order and lost acknowledgments", () => {
  for (const [a, b] of [[studio, lab], [lab, studio]]) {
    const { dashboards } = merge([home], [home, a], [home, b]);
    assert.deepEqual(dashboards, [home, b, a]);
    assert.deepEqual(merge([home], [home, a], dashboards), { dashboards, conflicts: [] });
  }
});

test("concurrent renames and card toggles merge per field, preserving disagreements as copies", () => {
  const local = { ...home, name: "Work", visible: { cpu: true } };
  const peer = { ...home, visible: { "peer:cpu": false } };
  assert.deepEqual(merge([home], [local], [peer]).dashboards,
    [{ ...local, visible: { cpu: true, "peer:cpu": false } }]);
  for (const other of [{ ...home, name: "Music" }, { ...home, visible: { cpu: false } }]) {
    const { dashboards, conflicts } = merge([home], [local], [other]);
    assert.deepEqual(dashboards, [other, conflicts[0].copy]);
    assert.notEqual(dashboards[1].id, home.id);
    assert.deepEqual(dashboards[1].visible, local.visible);
  }
});

test("a stale deletion pauses for remote edits, a remote deletion preserves pending local work", () => {
  const renamed = { ...home, name: "Updated" };
  assert.deepEqual(merge([home], [], [home, lab]).dashboards, [lab]);
  assert.deepEqual(merge([home], [], [renamed]).dashboards, [renamed]);
  assert.deepEqual(merge([home], [], [home], ["home"]).dashboards, [home]);
  for (const local of [home, renamed]) {
    const { dashboards, conflicts } = merge([home], [local], [], [], ["home"]);
    assert.deepEqual(dashboards, [conflicts[0].copy]);
    assert.notEqual(dashboards[0].id, home.id);
  }
});
