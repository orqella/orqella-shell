import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import "../js/store.js";
import "../js/recipes.js";

const { exportRecipe, sanitizeRecipe } = globalThis.OrqellaRecipes;
const card = (id, version = "1.2.3") => ({
  id, version, enabled: true, has_overview: true, name: "Private module name",
  config: { token: "private" }, granted_permissions: ["backend"], data: { recent: ["private"] },
});

function fixture() {
  const dashboard = {
    id: "dashboard-private", name: "Private workstation", defaultVisible: true,
    visible: { hidden: false, "private-peer:cpu": true, "private-peer:disk": true },
    layout: {
      profiles: {
        desktop: {
          columns: 6, order: ["private-peer:disk", "cpu", "hidden", "private-peer:cpu", "disk"],
          fullWidth: ["private", "cpu"],
          sizes: { cpu: { width: 0, height: 3, token: "private" }, private: { width: 1 } },
          positions: { "private-peer:disk": { x: 1, y: 3, path: "/private" }, "private-peer:cpu": { x: 2, y: 1 } },
        },
        mobile: {
          order: ["cpu", "private-peer:disk", "private"],
          sizes: { "private-peer:disk": { width: 42, height: 5, config: { key: "private" } } },
        },
      },
    },
  };
  const local = [
    card("cpu"), card("hidden"), { ...card("off"), overview_default: false },
    { ...card("disabled"), enabled: false }, { ...card("page"), has_overview: false },
  ];
  const peer = [card("cpu", "2.0.0-rc.1"), card("disk", "1.0.0+private-peer")];
  return { dashboard, local, peer };
}

function example() {
  const { dashboard, local, peer } = fixture();
  return exportRecipe(dashboard, [["local", local], ["private-peer", peer]]);
}

test("recipe export names no machines and projects only visible module releases and geometry", () => {
  const recipe = example();
  const { machines, ...rest } = recipe;
  assert.deepEqual({ ...rest, machines: machines.map(({ modules }) => ({ modules })) }, {
    format: "orqella.dashboard-recipe", version: 1,
    order: { desktop: [2, 0, 1], mobile: [0, 2] },
    machines: [
      { modules: [{ id: "cpu", version: "1.2.3" }] },
      { modules: [{ id: "cpu", version: "2.0.0-rc.1" }, { id: "disk", version: "1.0.0" }] },
    ],
    layout: { profiles: {
      desktop: {
        columns: 6, order: ["disk", "cpu"], fullWidth: [],
        sizes: { cpu: { width: 0, height: 3 } }, positions: { disk: { x: 1, y: 3 } },
      },
      mobile: { order: ["cpu", "disk"], sizes: { disk: { height: 5 } } },
    } },
  });
  assert.deepEqual(machines[1].layout.profiles.desktop.positions.cpu, { x: 2, y: 1 });
  assert.deepEqual(machines[0].layout.profiles.desktop.positions, {});
  assert.doesNotMatch(JSON.stringify(recipe), /private/);
  assert.deepEqual(sanitizeRecipe(JSON.parse(JSON.stringify(recipe))), recipe);
});

test("custom dashboards export only selected cards on each machine, even with shared IDs", () => {
  const { dashboard, local, peer } = fixture();
  dashboard.defaultVisible = false;
  dashboard.visible = { off: true, "private-peer:cpu": true, "unknown:disk": true };
  const recipe = exportRecipe(dashboard, [["local", local], ["private-peer", peer]]);
  assert.deepEqual(recipe.machines.map(({ modules }) => ({ modules })), [
    { modules: [{ id: "off", version: "1.2.3" }] },
    { modules: [{ id: "cpu", version: "2.0.0-rc.1" }] },
  ]);
  assert.deepEqual(recipe.layout.profiles.desktop.order, ["cpu"]);
  assert.deepEqual(recipe.layout.profiles.mobile.sizes, {});
});

test("untrusted recipe fields cannot supply machine keys, grants, config or unbounded geometry", () => {
  const recipe = example();
  recipe.name = "private";
  recipe.visible = { "private:injected": true };
  recipe.machines[0].id = "private";
  recipe.machines[0].modules[0] = card("cpu", "https://private");
  const { desktop, mobile } = recipe.layout.profiles;
  desktop.columns = 1000;
  desktop.sizes = { cpu: { width: 99, height: 1000, token: "private" }, "private:cpu": { width: 2 } };
  desktop.positions = { cpu: { x: 0, y: 1000000 }, disk: { x: -1, y: 2 } };
  mobile.order.push("private", "cpu", "__proto__");
  mobile.sizes = { disk: { height: { token: "private" } } };
  const safe = sanitizeRecipe(recipe);
  assert.doesNotMatch(JSON.stringify(safe), /private|granted_permissions|config|injected|__proto__/);
  assert.deepEqual(safe.layout.profiles.desktop.sizes, { cpu: { width: 12, height: 24 } });
  assert.deepEqual(safe.layout.profiles.desktop.positions, {});
  assert.deepEqual(safe.layout.profiles.mobile, { order: ["cpu", "disk"], sizes: {} });
});

test("rejects unrelated JSON, malformed profiles, duplicate, qualified and oversized card selections", () => {
  const recipe = example();
  for (const invalid of [null, {}, { ...recipe, version: 2 }, { ...recipe, machines: [] },
    { ...recipe, layout: { profiles: { desktop: [], mobile: {} } } }]) {
    assert.throws(() => sanitizeRecipe(invalid));
  }
  for (const ids of [["node:cpu"], ["../cpu"], ["__proto__"], ["cpu", "cpu"],
    ["x".repeat(97)], Array.from({ length: 513 }, (_, index) => `cpu${index}`)]) {
    assert.throws(() => sanitizeRecipe({ ...recipe, machines: [{ modules: ids.map((id) => ({ id })) }] }));
  }
});

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright").catch(() => null);
test("JSON download, preview, machine mapping and ordered hub-only saves", {
  skip: playwright ? false : "playwright is not installed",
}, async (t) => {
  const executablePath = process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  const browser = process.env.ORQELLA_TEST_BROWSER === "firefox"
    ? await playwright.firefox.launch()
    : await playwright.chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setContent("<div></div>");
  for (const file of ["store", "recipes"]) {
    await page.addScriptTag({ path: new URL(`../js/${file}.js`, import.meta.url).pathname });
  }
  await page.evaluate(({ dashboard, local, peer }) => {
    window.calls = [];
    window.state = {
      node: "private-peer", nodes: [{ id: "local" }, { id: "private-peer" }, { id: "target" }],
      modules: peer, localModules: local, dashboards: [dashboard], pageOrder: [],
    };
    window.OrqellaRecipes.mount({
      container: document.querySelector("div"), state,
      target: id => ({ modules: async () => {
        calls.push(["inventory", id]);
        return state.localModules;
      } }),
      toast: (title) => calls.push(title),
      saveSharedDashboards: (message, initialId) => {
        calls.push([message, state.dashboards.length, initialId]);
        return new Promise(() => {});
      },
      saveDashboardLayout: (id, profile) => calls.push([id, profile]),
      render: () => calls.push("render"),
    });
  }, fixture());
  const [download] = await Promise.all([
    page.waitForEvent("download"), page.getByText("Export recipe").click(),
  ]);
  assert.doesNotMatch(download.suggestedFilename(), /private/i);
  const file = await readFile(await download.path());
  assert.deepEqual(JSON.parse(file), example());
  const upload = (buffer) => page.locator("input[type=file]").setInputFiles({
    name: "dashboard.json", mimeType: "application/json", buffer,
  });
  await upload(file);
  await page.getByText("Missing", { exact: true }).waitFor();
  await page.getByText("Cancel").click();
  assert.equal(await page.getByText("Import dashboard").count(), 0);
  assert.deepEqual(await page.evaluate(() => calls), []);
  await upload(file);
  await page.getByText("Import dashboard").click();
  assert.deepEqual(await page.evaluate(() => calls.splice(0)), ["Duplicate card"]);
  assert.equal(await page.getByLabel("Machine 2").evaluate(el => el === document.activeElement), true);
  await page.getByLabel("Machine 2").selectOption("target");
  await page.getByText("Different version: 1.2.3").waitFor();
  assert.equal(await page.evaluate(() => state.dashboards.length), 1);
  await page.getByLabel("New dashboard name").fill("My imported grid");
  await page.getByText("Import dashboard").click();
  const { state, calls } = await page.evaluate(() => ({ state, calls }));
  assert.equal(state.dashboards.length, 2);
  assert.deepEqual(state.dashboards[0], fixture().dashboard);
  const { id } = state.dashboards[1];
  assert.notEqual(id, state.dashboards[0].id);
  assert.deepEqual(state.dashboards[1], {
    id, name: "My imported grid", defaultVisible: false,
    layout: { profiles: {
      desktop: {
        columns: 6, order: ["target:disk", "cpu", "target:cpu"], fullWidth: [],
        sizes: { cpu: { width: 0, height: 3 } },
        positions: { "target:disk": { x: 1, y: 3 }, "target:cpu": { x: 2, y: 1 } },
      },
      mobile: { order: ["cpu", "target:disk"], sizes: { "target:disk": { height: 5 } } },
    } },
    visible: { cpu: true, "target:cpu": true, "target:disk": true },
  });
  assert.deepEqual(calls, [
    ["inventory", "target"], ["Recipe imported", 2, id], "render",
  ]);
});
