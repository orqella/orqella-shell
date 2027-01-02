import assert from "node:assert/strict";
import { after, test } from "node:test";
import { loadActivity } from "./activity.mjs";

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright").catch(() => null);
const skip = playwright ? false : "playwright is not installed";
const root = new URL("..", import.meta.url).pathname;
let browser;
after(async () => browser?.close());

async function setup(t) {
  if (!browser) {
    if (process.env.ORQELLA_TEST_BROWSER !== "firefox") {
      browser = await playwright.chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
      }).catch(() => null);
    }
    browser ||= await playwright.firefox.launch();
  }
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(3500);
  await page.route("https://shell.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (!["/api.js", "/admin.js", "/kit.js"].includes(path)) return route.abort();
    return route.fulfill({ path: `${root}/js${path}`, contentType: "text/javascript" });
  });
  await page.goto("https://shell.test/");
  await page.setContent(`<!doctype html><div class="app">
    <aside class="rail"><nav class="nav utility" id="utilityNav"></nav></aside>
    <main class="main"><div id="coreView" class="core"><div id="corePage"></div><div id="settingsView" hidden></div></div></main>
  </div>`);
  for (const file of ["styles.css", "theme.css"]) await page.addStyleTag({ path: `${root}/${file}` });
  await loadActivity(page);
  await page.addScriptTag({ url: "/api.js" });
  for (const file of ["dialogs", "settings", "build", "search"]) {
    await page.addScriptTag({ path: `${root}/js/${file}.js` });
  }
  await page.evaluate(() => {
    const app = { id: "notes", name: "Notes", enabled: true, has_page: true };
    const state = {
      node: "local", view: "home",
      nodes: [
        { id: "local", name: "Desk", online: true },
        { id: "lab", name: "Lab", online: true },
        { id: "bed", name: "Laptop", online: false },
      ],
      modules: [app, { ...app, id: "off", enabled: false }, { ...app, id: "card", has_page: false }],
      dashboards: [{ id: "energy", name: "Power <usage>" }],
      jobs: [],
    };
    const jobs = Array.from({ length: 15 }, (_, index) => ({
      id: `${String(index).padStart(8, "0")}000040008000000000000000`,
      kind: "edit", status: index === 14 ? "interrupted" : "succeeded", module_id: `module-${index}`,
      prompt: "private prompt", workspace: "/private/path", open: { url: "http://private.test/" },
    }));
    const pins = new Set();
    window.OrqellaEcosystem = {
      inventory: () => [{ id: "bed", online: false, modules: [app] }],
      isPinned: (node, id) => pins.has(`${node}:${id}`),
      togglePin: (node, module) => pins.add(`${node.id}:${module.id}`),
    };
    window.actions = [];
    window.requests = [];
    window.recent = [
      { kind: "dashboard", id: "energy", node: "local", at: Date.now() - 7200000 },
      { kind: "module", id: "notes", node: "bed", at: Date.now() - 60000 },
      { kind: "module", id: "music", node: "bed", at: Date.now() - 600000 },
    ];
    const api = async (path, { method = "GET", body } = {}) => {
      const payload = body && JSON.parse(body);
      requests.push({ path, method, payload });
      if (path === "/api/v1/recents") {
        if (window.failHistory) throw new Error("unavailable");
        if (method === "DELETE") window.recent = [];
        if (method === "POST") recent.push({ ...payload, at: Date.now() });
        return { recent };
      }
      if (path === "/api/v1/nodes/lab/modules") return [app];
      if (path === "/api/v1/nodes/local/build") return [];
      if (path === "/api/v1/nodes/lab/build") {
        if (window.failLab) throw new Error("unavailable");
        return state.view === "build" && window.deleted ? [] : jobs;
      }
      throw new Error(`Unexpected path: ${path}`);
    };
    window.OrqellaApi.bind({
      target: id => ({ modules: signal => api(`/api/v1/nodes/${id}/modules`, { signal }) }),
      request: (path, options) => api(path, { ...options, body: JSON.stringify(options.body) }),
    });
    const toast = (...args) => actions.push(["toast", ...args]);
    OrqellaBuild.install({
      state, api, read: api, toast, $: (id) => document.getElementById(id), esc: String,
      moduleIconUrl: () => null,
      currentNode: () => state.nodes.find((node) => node.id === state.node),
    });
    OrqellaSearch.init({
      state, api, toast,
      async openModule(params) {
        actions.push(["open", params]);
        if (window.cancel) throw new Error("Wake cancelled");
        OrqellaSearch.record("module", params.module, params.node);
      },
      async selectNode(node) {
        actions.push(["node", node]);
        if (window.cancel) return false;
        state.node = node;
        return true;
      },
      selectView(view) {
        actions.push(["view", view]);
        state.view = view;
        if (view === "build") OrqellaBuild.renderBuild();
      },
    });
  });
  return page;
}

test("search opens a native dialog and wakes the exact recent app once", { skip }, async (t) => {
  const page = await setup(t);
  const search = page.getByRole("button", { name: "Search", exact: true });
  await search.click();
  const dialog = page.getByRole("dialog", { name: "Open on a machine" });
  await dialog.getByText(/Recent first/).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.type), "search");
  assert.match(await dialog.locator(".pick-dir-row").first().innerText(), /Notes.*Laptop.*Offline.*Last used 1m ago/s);
  assert.equal(await dialog.getByRole("button", { name: /^Notes/ }).count(), 4);
  assert.equal(await dialog.getByRole("button", { name: /Notes.*Disabled.*Open settings/ }).count(), 1);
  await dialog.getByRole("button", { name: "Pin Notes on Laptop" }).click();
  assert.equal(await dialog.getByRole("button", { name: "Pin Notes on Laptop", pressed: true }).count(), 1);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement.id), "searchButton");
  await page.keyboard.press("Control+k");
  await page.getByRole("searchbox").fill("laptop Notes");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => requests.some((r) => r.method === "POST"));
  assert.deepEqual(await page.evaluate(() => actions), [["open", { module: "notes", node: "bed", wake: true, path: "/" }]]);
  assert.deepEqual(await page.evaluate(() => requests.filter((r) => r.method === "POST")), [
    { path: "/api/v1/recents", method: "POST", payload: { kind: "module", id: "notes", node: "bed" } },
  ]);
  assert.equal(await page.evaluate(() => requests.some((r) => r.path.includes("/bed/"))), false);
});

test("workspace dashboard navigation is independent of unavailable peers and history", { skip }, async (t) => {
  const page = await setup(t);
  await page.evaluate(() => { window.failHistory = window.failLab = window.cancel = true; });
  await page.keyboard.press("Control+k");
  await page.getByText(/Some results unavailable/).waitFor();
  await page.getByRole("button", { name: /Power <usage>/ }).click();
  assert.deepEqual(await page.evaluate(() => actions), [["view", "dashboard:energy"]]);
  assert.deepEqual(await page.evaluate(() => requests.filter((r) => r.method === "POST").map((r) => r.payload)),
    [{ kind: "dashboard", node: "local", id: "energy" }]);
});

test("build search focuses the job by ID after grouping; only the job ID is recorded", { skip }, async (t) => {
  const page = await setup(t);
  await page.keyboard.press("Control+k");
  await page.getByRole("button", { name: /Edit module-14/ }).waitFor();
  assert.doesNotMatch(await page.getByRole("dialog").innerText(), /private/);
  await page.getByRole("searchbox").fill("lab 00000014");
  await page.keyboard.press("Enter");
  await page.locator("#jobList .job:focus").waitFor();
  assert.match(await page.locator("#jobList .job:focus").innerText(), /Edit module-14/);
  assert.equal(await page.locator("#jobList .job").first().getAttribute("aria-current"), "true");
  assert.equal(await page.locator(".job:focus").evaluate((row) => row.getBoundingClientRect().top < innerHeight), true);
  assert.deepEqual(await page.evaluate(() => actions), [["node", "lab"], ["view", "build"]]);
  assert.deepEqual(await page.evaluate(() => requests.filter((r) => r.method !== "GET")), [
    { path: "/api/v1/recents", method: "POST", payload: { kind: "build", id: "00000014000040008000000000000000", node: "lab" } },
  ]);
});

test("deleted sessions produce feedback and never become recents", { skip }, async (t) => {
  const page = await setup(t);
  await page.evaluate(() => { window.deleted = true; });
  await page.keyboard.press("Control+k");
  await page.getByRole("button", { name: /Edit module-14/ }).click();
  await page.waitForFunction(() => actions.some(([action]) => action === "toast"));
  assert.equal(await page.evaluate(() => requests.some((r) => r.method === "POST")), false);
});

test("recents reject paths and URLs and clear across clients without removing inventory", { skip }, async (t) => {
  const page = await setup(t);
  await page.evaluate(async () => {
    await OrqellaSearch.record("module", "notes/path", "lab");
    await OrqellaSearch.record("build", "some prompt", "lab");
    await OrqellaSearch.record("dashboard", "energy", "https://example.org");
    await OrqellaSearch.record("url", "notes", "lab");
  });
  await page.keyboard.press("Control+k");
  const music = page.getByRole("button", { name: /^music.*Laptop/ });
  await music.waitFor();
  page.once("dialog", dialog => dialog.dismiss());
  await page.getByRole("button", { name: "Clear recents for everyone" }).click();
  assert.equal(await page.evaluate(() => requests.some(r => r.method === "DELETE")), false);
  assert.ok(await music.isVisible());
  let message;
  page.once("dialog", dialog => { message = dialog.message(); return dialog.accept(); });
  await page.getByRole("button", { name: "Clear recents" }).click();
  assert.match(message, /everyone on .*Pins, build sessions and change history will stay/);
  await music.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: /^Notes/ }).count(), 4);
  assert.doesNotMatch(await page.getByRole("dialog").innerText(), /Last used/);
  assert.deepEqual(await page.evaluate(() => requests.filter((r) => r.method !== "GET").map((r) => [r.path, r.method])),
    [["/api/v1/recents", "DELETE"]]);
  assert.deepEqual(await page.evaluate(() => recent), []);
});
