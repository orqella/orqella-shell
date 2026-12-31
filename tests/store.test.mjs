import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createPreferences } from "../js/kit.js";

const source = readFileSync(new URL("../js/store.js", import.meta.url), "utf8");

function load() {
  const values = new Map();
  let failWrites = false;
  const localStorage = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => {
      if (failWrites) throw new Error("storage unavailable");
      values.set(key, String(value));
    },
    removeItem: (key) => values.delete(key),
  };
  const window = { localStorage };
  vm.runInNewContext(source, { window, console });
  window.OrqellaStore.useHub(createPreferences, "fixture");
  return { Store: window.OrqellaStore, values, setFailWrites: value => { failWrites = value; } };
}

const entries = (Store) => JSON.parse(JSON.stringify(Store.pendingLayoutEntries()));

test("switching hubs on a reused origin never replays another hub's edits", () => {
  const { Store, values } = load();
  values.set("orqella.layout.pending.v1", JSON.stringify({ "legacy\0mobile": { revision: 0 } }));
  values.set("orqella.storage.owner.v1", "first");
  Store.useHub(createPreferences, "first");
  Store.markPendingLayout("studio", "desktop", 13);
  Store.useHub(createPreferences, "second");
  assert.deepEqual(entries(Store), []);
  Store.markPendingLayout("studio", "desktop", 2);
  Store.useHub(createPreferences, "first");
  assert.deepEqual(entries(Store), [
    { id: "legacy", profile: "mobile" }, { id: "studio", profile: "desktop", revision: 13 },
  ]);
});

test("a pending layout is durable until it is acknowledged", () => {
  const { Store, values } = load();
  Store.markPendingLayout("overview", "desktop");
  Store.markPendingLayout("overview", "mobile");
  Store.markPendingLayout("studio", "desktop");
  assert.deepEqual(entries(Store).sort((a, b) =>
    `${a.id}:${a.profile}`.localeCompare(`${b.id}:${b.profile}`)), [
    { id: "overview", profile: "desktop" },
    { id: "overview", profile: "mobile" },
    { id: "studio", profile: "desktop" },
  ]);

  Store.clearPendingLayout("overview", "desktop");
  assert.deepEqual(entries(Store), [
    { id: "overview", profile: "mobile" },
    { id: "studio", profile: "desktop" },
  ]);
  Store.clearPendingLayout("overview", "mobile");
  Store.clearPendingLayout("studio", "desktop");
  assert.deepEqual(entries(Store), []);
  assert.equal(Store.storage().getItem("orqella.layout.pending.v1"), "{}");
});

test("invalid pending entries are ignored", () => {
  const { Store, values } = load();
  Store.storage().setItem("orqella.layout.pending.v1", JSON.stringify({
    "broken": 1,
    "overview\u0000bogus": 2,
    "overview\u0000desktop": 3,
  }));
  assert.deepEqual(entries(Store), [
    { id: "overview", profile: "desktop" },
  ]);
  Store.storage().setItem("orqella.layout.pending.v1", "not json");
  assert.deepEqual(entries(Store), []);
});

test("marking the same layout twice keeps one current entry", () => {
  const { Store } = load();
  Store.markPendingLayout("overview", "desktop");
  Store.markPendingLayout("overview", "desktop");
  assert.equal(entries(Store).length, 1);
});

test("home is the ecosystem, not a dashboard view", () => {
  const { Store } = load();
  assert.equal(Store.dashboardIdFromView("home"), null);
  assert.equal(Store.dashboardView("studio"), "dashboard:studio");
  assert.equal(Store.dashboardIdFromView("dashboard:studio"), "studio");
});

test("the seeded default dashboard auto-shows overview cards", () => {
  const { Store, values } = load();
  Store.storage().setItem("orqella.dashboards.v1", JSON.stringify({
    version: 1,
    dashboards: [
      { id: "dashboard-default", name: "Dashboard", visible: {} },
      { id: "dashboard-ops", name: "Ops", visible: {} },
    ],
  }));
  const dashboards = JSON.parse(JSON.stringify(Store.loadDashboards()));
  assert.equal(dashboards[0].defaultVisible, true);
  assert.equal(dashboards[1].defaultVisible, false);

  const merged = JSON.parse(JSON.stringify(Store.mergeSharedDashboards([], [
    { id: "dashboard-default", name: "Dashboard", visible: {} },
    { id: "dashboard-ops", name: "Ops", visible: {} },
  ])));
  assert.equal(merged[0].defaultVisible, true);
  assert.equal(merged[1].defaultVisible, false);
});

test("startup mode defaults to resume and saves home per hub and installation", () => {
  const { Store } = load();
  assert.equal(Store.loadStartupMode(), "resume");
  assert.equal(Store.saveStartupMode("home"), true);
  assert.equal(Store.loadStartupMode(), "home");
  Store.useHub(createPreferences, "other-hub", "official");
  assert.equal(Store.loadStartupMode(), "resume");
  Store.useHub(createPreferences, "fixture", "other-installation");
  assert.equal(Store.loadStartupMode(), "resume");
  Store.useHub(createPreferences, "fixture", "official");
  assert.equal(Store.loadStartupMode(), "home");
  assert.equal(Store.saveStartupMode("resume"), true);
  assert.equal(Store.loadStartupMode(), "resume");
});

test("invalid or failed startup writes return false and do not change the saved mode", () => {
  const { Store, setFailWrites } = load();
  assert.equal(Store.saveStartupMode("home"), true);
  assert.equal(Store.saveStartupMode("later"), false);
  assert.equal(Store.saveStartupMode(""), false);
  assert.equal(Store.loadStartupMode(), "home");
  setFailWrites(true);
  assert.equal(Store.saveStartupMode("resume"), false);
  assert.equal(Store.loadStartupMode(), "home");
  setFailWrites(false);
  assert.equal(Store.loadStartupMode(), "home");
  assert.equal(Store.saveStartupMode("resume"), true);
  assert.equal(Store.loadStartupMode(), "resume");
});

test("changing startup mode keeps the saved view and pending dashboard draft", () => {
  const { Store } = load();
  Store.saveViewState({
    view: "settings", node: "local", settingsTab: "modules", settingsModule: "demo-page",
    info: { config: { machine_id: "fixture" } }, nodes: [],
  });
  const expectedSettings = {
    page: "modules", hub: "fixture", node: "local", machine: "fixture", app: "demo-page",
  };
  assert.deepEqual(JSON.parse(JSON.stringify(Store.loadViewState().settingsResume)), expectedSettings);
  const draft = {
    base: [], dashboards: [{ id: "board-ops", name: "Ops", visible: {} }],
    dirty: [], layouts: {},
  };
  assert.equal(Store.persist(draft), true);
  assert.equal(Store.saveStartupMode("home"), true);
  assert.equal(Store.loadStartupMode(), "home");
  assert.deepEqual(JSON.parse(JSON.stringify(Store.loadViewState().settingsResume)), expectedSettings);
  assert.equal(JSON.parse(JSON.stringify(Store.pending())).dashboards[0].id, "board-ops");
  Store.saveViewState({ view: "dashboard:board-ops", node: "local", info: { config: { machine_id: "fixture" } }, nodes: [] });
  assert.equal(Store.loadStartupMode(), "home");
  assert.equal(Store.loadViewState().view, "dashboard:board-ops");
  assert.equal(Store.saveStartupMode("resume"), true);
  assert.equal(Store.loadViewState().view, "dashboard:board-ops");
  assert.equal(JSON.parse(JSON.stringify(Store.pending())).dashboards[0].id, "board-ops");
});

test("loadViewState keeps private module paths as a return screen", () => {
  const { Store } = load();
  Store.storage().setItem("orqella.view.v1", JSON.stringify({
    view: "module:demo-page", modulePath: "/private?handoff=secret", node: "local",
  }));
  const saved = JSON.parse(JSON.stringify(Store.loadViewState()));
  assert.equal(saved.view, "module-return");
  assert.deepEqual(saved.returnLauncher, { node: "local", id: "demo-page" });
  assert.doesNotMatch(JSON.stringify(JSON.parse(Store.storage().getItem("orqella.view.v1"))), /private|handoff|secret/);
});

test("catalog view state persists checked target identity and migrates legacy settings/catalog state", () => {
  const { Store } = load();
  Store.saveViewState({
    view: "catalog", node: "local",
    info: { config: { machine_id: "fixture" } }, nodes: [],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(Store.loadViewState().catalogResume)), {
    app: "apps", hub: "fixture", node: "local", machine: "fixture",
  });
  const stored = JSON.parse(Store.storage().getItem("orqella.view.v1"));
  assert.equal(stored.view, "catalog");
  assert.deepEqual(stored.catalog, { app: "apps", hub: "fixture", node: "local", machine: "fixture" });
  Store.saveViewState({
    view: "catalog", node: "peer",
    info: { config: { machine_id: "fixture" } },
    nodes: [{ id: "peer", machine_id: "peer-a" }],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(Store.loadViewState().catalogResume)), {
    app: "apps", hub: "fixture", node: "peer", machine: "peer-a",
  });
  Store.saveViewState({
    view: "catalog", node: "peer-machine",
    info: { config: { machine_id: "fixture" } },
    nodes: [{ id: "peer-machine" }],
  });
  assert.equal(Store.loadViewState().catalogResume.machine, "peer-machine");
  Store.storage().setItem("orqella.view.v1", JSON.stringify({
    view: "settings",
    settings: { page: "catalog", hub: "fixture", node: "local", machine: "fixture" },
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(Store.loadViewState().catalogResume)), {
    app: "apps", hub: "fixture", node: "local", machine: "fixture",
  });
  Store.storage().setItem("orqella.view.v1", JSON.stringify({
    view: "catalog",
    catalog: { app: "apps", hub: "local", node: "local", machine: "local" },
  }));
  assert.equal(Store.loadViewState().catalogResume, undefined);
  assert.equal(Store.loadViewState().view, "home");
});
