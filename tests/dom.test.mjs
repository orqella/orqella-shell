import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { readFile, mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { extname, join, normalize } from "node:path";
import test from "node:test";

// Playwright is optional for local runs. CI can install it or skip this file.
// PLAYWRIGHT_MODULE points at a specific install; ORQELLA_TEST_BROWSER=firefox
// selects Firefox when the system Chromium cannot start in this environment.
let playwright = null;
try {
  playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
} catch {
  test("dashboard DOM smoke tests", { skip: "playwright is not installed" }, () => {});
}
const chromium = playwright?.chromium;
const firefox = playwright?.firefox;
const domSkip = chromium || firefox ? false : "playwright is not installed";

async function launchBrowser() {
  if (process.env.ORQELLA_TEST_BROWSER === "firefox" && firefox) {
    return firefox.launch({ headless: true });
  }
  if (!chromium) return firefox.launch({ headless: true });
  try {
    return await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    });
  } catch (error) {
    if (!firefox) throw error;
    return firefox.launch({ headless: true });
  }
}

const ROOT = new URL("..", import.meta.url).pathname;
const SDK_CANDIDATES = [
  process.env.ORQELLA_SDK,
  join(ROOT, "sdk.js"),
  join(ROOT, "../orqella/src/assets/sdk.js"),
].filter(Boolean);
function sdkFile() {
  return SDK_CANDIDATES.find((candidate) => existsSync(candidate)) || join(ROOT, "sdk.js");
}
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function staticServer() {
  return createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/__orqella/session") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ privileged: true }));
      return;
    }
    let file;
    if (path === "/" || path === "/index.html") file = join(ROOT, "index.html");
    else if (path.startsWith("/assets/")) file = join(ROOT, path.slice("/assets/".length));
    else if (path === "/sdk/orqella.js") file = sdkFile();
    else if (path === "/m/demo-page/" || path === "/m/demo-launcher/") {
      const launcher = path === "/m/demo-launcher/";
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><script src="/sdk/orqella.js"></script></head><body><p id="status">boot</p><script>
window.orqella.ready(async () => {
  document.getElementById("status").textContent = ${launcher ? '"launching"' : '"ready"'};
  try {
    ${launcher
      ? 'await window.orqella.call("app.open", { mount: "demo" }); document.getElementById("status").textContent = "opened";'
      : 'const result = await window.orqella.call("module.info", {}); document.getElementById("status").textContent = result?.name || "ok";'}
  } catch (error) {
    document.getElementById("status").textContent = "error:" + error.message;
  }
});
</script></body></html>`);
      return;
    } else if (path === "/m/demo-links/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><script src="/sdk/orqella.js"></script></head><body><p id="status">boot</p><a id="ext" href="https://example.com/article" target="_blank" rel="noopener noreferrer">external</a><script>
window.orqella.ready(() => {
  document.getElementById("status").textContent = "ready";
});
</script></body></html>`);
      return;
    } else if (path.startsWith("/m/")) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><html><body>module</body></html>");
      return;
    } else file = join(ROOT, normalize(path).replace(/^(\.\.[/\\])+/, ""));
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
}

const info = (origin) => ({
  name: "Orqella",
  version: "0.1.0",
  commit: "test",
  api_version: "1.1",
  node: { id: "local", name: "test", dashboard: true, origin },
  capabilities: ["system", "modules"],
  onboarding: { completed: true },
  themes: [{ id: "nocturne", name: "Nocturne" }],
  theme_path: "/tmp/theme.css",
  config: {
    port: 9477,
    bind: "127.0.0.1",
    dashboard: true,
    allow_remote: false,
    canonical_host: "orqella.localhost",
    origin,
    proxy: [],
    peers: [],
    audit: { enabled: false },
    sidecar: { sandbox: true, max_memory_mb: 1024 },
    update: {},
    theme: "nocturne",
    agent: { preset: "opencode", command: "opencode", args: [], env: {}, timeout_secs: 0, viewer: {}, resolved_viewer: {} },
    agent_presets: [],
  },
});

const demoModule = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  enabled: true,
  has_page: false,
  has_overview: true,
  backend: "none",
  backend_sandbox: true,
  permissions: [],
  granted_permissions: [],
  pending_permissions: [],
  overview_default: true,
  overview_width: 2,
  overview_height: 2,
  node_scope: "node",
  remote_node: null,
  ws_token: "",
};

const demoIndex = {
  schema: 1,
  platform: "linux-x86_64",
  api_version: "1",
  index_url: "https://example.test/index.json",
  modules: [
    {
      id: "demo-index",
      name: "Demo index",
      description: "A module from the test index.",
      category: "Test",
      tags: ["test"],
      publisher: { name: "Test", url: "https://example.test" },
      official: true,
      homepage: "https://example.test/demo-index",
      license: "MIT",
      node_scope: "node",
      permissions: ["backend"],
      latest_version: "1.0.0",
      latest_released_at: "2026-11-22",
      notes_url: "",
      platforms: ["linux-x86_64"],
      compiled_backend: false,
      backend_platforms: [],
      compatible: true,
      incompatible_reason: null,
      installed: false,
      installed_version: null,
      installed_source: null,
      update_available: false,
      source_type: "git",
    },
  ],
};

const demoPage = {
  ...demoModule,
  id: "demo-page",
  name: "Demo page",
  has_page: true,
  has_overview: false,
  overview_default: false,
};

const demoLauncher = {
  ...demoModule,
  id: "demo-launcher",
  name: "Demo launcher",
  has_page: true,
  has_overview: false,
  overview_default: false,
};

const demoLinks = {
  ...demoModule,
  id: "demo-links",
  name: "Demo links",
  has_page: true,
  has_overview: false,
  overview_default: false,
};

const pageModules = Array.from({ length: 10 }, (_, index) => ({
  ...demoPage,
  id: `demo-page-${index}`,
  name: index === 0
    ? "A very long module title that definitely wraps onto two lines in a compact host column"
    : `Demo page ${index + 1}`,
  description: "A description that should no longer be displayed.",
}));

async function withPage(fn, {
  firstRun = false,
  dashboards = null,
  dashboardHome = true,
  localStorage: localStorageSeed = null,
  modules = [demoModule],
  modulesByNode = null,
  nativeBridge = false,
  nodes = null,
  visualViewport = false,
  viewport = null,
} = {}) {
  const server = staticServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();
  const context = await browser.newContext(viewport ? { viewport } : {});
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  if (nativeBridge) {
    await page.addInitScript(() => {
      window.__orqellaPullStates = [];
      window.OrqellaNative = {
        disconnect: () => {},
        setPullToRefresh: (state) => {
          window.__orqellaPullStates.push({
            refreshable: state?.refreshable === true,
            atTop: state?.atTop === true,
          });
        },
      };
    });
  }
  if (visualViewport) {
    // Stand in for WebKit, which can keep the layout viewport at the previous
    // orientation while reporting the real visible rectangle here.
    await page.addInitScript(({ width, height }) => {
      const fake = new EventTarget();
      Object.assign(fake, { width, height, offsetTop: 0, offsetLeft: 0, scale: 1 });
      window.__fakeVisualViewport = fake;
      Object.defineProperty(window, "visualViewport", { configurable: true, value: fake });
    }, { width: viewport?.width || 1280, height: viewport?.height || 720 });
  }
  const homeDashboard = { id: "dashboard-home", name: "Home", visible: { demo: true, second: true } };
  const seedDashboards = dashboards === false
    ? null
    : (Array.isArray(dashboards) ? dashboards : [homeDashboard]);
  let dashboardStore = seedDashboards
    ? {
        version: 3,
        revision: 1,
        initialized: true,
        dashboards: seedDashboards,
        layouts: {},
        layoutsInitialized: true,
      }
    : {
        version: 3,
        revision: 0,
        initialized: false,
        dashboards: [],
        layouts: {},
        layoutsInitialized: false,
      };
  if (localStorageSeed) {
    await page.addInitScript((entries) => {
      try {
        for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
      } catch {}
    }, localStorageSeed);
  }
  const initialDashboardId = dashboardHome && seedDashboards?.length
    ? seedDashboards[0].id
    : null;
  if (initialDashboardId) {
    await page.addInitScript((id) => {
      try {
        localStorage.setItem("orqella.view.v1", JSON.stringify({
          view: `dashboard:${id}`,
          modulePath: "",
        }));
      } catch {}
    }, initialDashboardId);
  }
  let linkConnected = false;
  let pinsStore = {};
  const nodeList = nodes ?? [
    { id: "local", name: "test", online: true, local: true, latency_ms: 0 },
  ];
  let themeCatalog = info(origin).themes;
  const generatedTheme = {
    id: "custom-moonlit-12345678",
    name: "Moonlit",
    description: "A moonlit theme.",
    color_scheme: "dark",
    custom: true,
  };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/info") {
      const data = info(origin);
      if (firstRun) {
        data.onboarding.completed = false;
        data.config.agent = { preset: "custom", command: "", args: [] };
        data.config.agent_presets = [
          { id: "opencode", name: "OpenCode", command: "opencode", args: ["run"], detected: false },
          { id: "codex", name: "Codex CLI", command: "/tools/codex", args: ["exec"], detected: true },
          { id: "claude", name: "Claude Code", command: "claude", args: [], detected: false },
        ];
        data.config.tailnet = { enabled: false };
      }
      return route.fulfill({ json: { ...data, themes: themeCatalog } });
    }
    if (path === "/api/v1/onboarding/complete") {
      firstRun = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/v1/ecosystem/pins") {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        for (const [key, value] of Object.entries(body.changes)) {
          if (value === null) delete pinsStore[key];
          else pinsStore[key] = value;
        }
      }
      return route.fulfill({ json: { pins: pinsStore, patch: true } });
    }
    if (path === "/api/v1/modules") return route.fulfill({ json: modules });
    if (path === "/api/v1/nodes") return route.fulfill({ json: nodeList });
    if (path.startsWith("/api/v1/nodes/") && path.endsWith("/modules")) {
      const nodeId = decodeURIComponent(path.split("/")[4] || "");
      return route.fulfill({
        json: (modulesByNode && modulesByNode[nodeId]) || modules,
      });
    }
    if (path === "/api/v1/peers") return route.fulfill({ json: [] });
    if (path === "/api/v1/module-index" || path === "/api/v1/nodes/local/module-index") {
      return route.fulfill({ json: demoIndex });
    }
    if (path === "/api/v1/modules/demo-page/rpc" || path === "/api/v1/modules/demo-launcher/rpc") {
      const body = route.request().postDataJSON();
      if (body?.method === "module.info") {
        return route.fulfill({ json: { ok: true, result: { name: "Page ready" } } });
      }
      if (body?.method === "app.open") {
        return route.fulfill({
          json: {
            ok: true,
            result: {
              mount: "demo",
              host: "demo.orqella.localhost",
              url: "http://demo.orqella.localhost/",
              path: "/",
            },
          },
        });
      }
      return route.fulfill({ json: { ok: true, result: {} } });
    }
    if (path === "/api/v1/update/check/local") {
      return route.fulfill({
        json: {
          ok: true,
          available: true,
          behind: 2,
          dirty: false,
          current_short: "aaaaaaa1",
          latest_short: "bbbbbbb2",
        },
      });
    }
    if (path === "/api/v1/shell/status") {
      return route.fulfill({
        json: {
          active: {
            version: "0.1.0",
            source: "embedded",
            api_min: "1",
            api_max: "1",
            bundled_version: "0.1.0",
            compatible: true,
          },
          update: {
            checked_at: "2026-01-01T00:00:00Z",
            latest: "0.1.0",
            update_available: false,
            error: null,
          },
          config: {
            auto_check: true,
            auto_apply: false,
            repository: "orqella/orqella-shell",
            public_key_configured: false,
          },
        },
      });
    }
    if (path === "/api/v1/shell/peer-status") return route.fulfill({ json: [] });
    if (path === "/api/v1/link") {
      return route.fulfill({
        json: {
          status: {
            enabled: linkConnected,
            device_name: linkConnected ? "test" : "",
            link_plan: "free",
          },
          config: { enabled: linkConnected },
          error: null,
        },
      });
    }
    if (path === "/api/v1/link/devices") return route.fulfill({ json: { devices: [] } });
    if (path === "/api/v1/link/device/start") {
      return route.fulfill({
        json: {
          device_code: "device-code",
          user_code: "ABCD1234",
          verification_uri: "https://example.test/login/cli",
          expires_in: 600,
          interval: 1,
        },
      });
    }
    if (path === "/api/v1/link/device/poll") {
      linkConnected = true;
      return route.fulfill({ json: { status: "approved" } });
    }
    if (path === "/api/v1/config/theme/agent" && route.request().method() === "POST") {
      return route.fulfill({
        json: {
          ok: true,
          job: {
            id: "theme-job",
            prompt: "a moonlit theme",
            status: "queued",
            error: null,
            module_id: null,
            workspace: "/tmp/theme-job",
            kind: "theme",
            started_at: "2026-11-14T20:00:00.000Z",
            finished_at: null,
            session_id: null,
          },
          theme_id: generatedTheme.id,
          theme_name: generatedTheme.name,
        },
      });
    }
    if (path === "/api/v1/config/theme/agent/theme-job") {
      if (!themeCatalog.some((theme) => theme.id === generatedTheme.id)) {
        themeCatalog = [...themeCatalog, generatedTheme];
      }
      return route.fulfill({
        json: {
          id: "theme-job",
          prompt: "a moonlit theme",
          status: "succeeded",
          error: null,
          module_id: null,
          workspace: "/tmp/theme-job",
          kind: "theme",
          started_at: "2026-11-14T20:00:00.000Z",
          finished_at: "2026-11-14T20:02:00.000Z",
          session_id: null,
        },
      });
    }
    const layoutRoute = path.match(/^\/api\/v1\/dashboards\/([^/]+)\/layout\/(desktop|mobile)$/);
    if (layoutRoute && route.request().method() === "PUT") {
      const [, id, profile] = layoutRoute;
      const body = route.request().postDataJSON();
      dashboardStore = {
        ...dashboardStore,
        version: 3,
        revision: dashboardStore.revision + 1,
        initialized: true,
        layoutsInitialized: true,
        layouts: {
          ...dashboardStore.layouts,
          [id]: { ...(dashboardStore.layouts[id] || {}), [profile]: body?.layout },
        },
      };
      return route.fulfill({ json: dashboardStore });
    }
    if (path === "/api/v1/dashboards") {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        dashboardStore = {
          ...dashboardStore,
          version: 3,
          revision: dashboardStore.revision + 1,
          initialized: true,
          dashboards: Array.isArray(body?.dashboards) ? body.dashboards : [],
        };
        return route.fulfill({ json: dashboardStore });
      }
      return route.fulfill({ json: dashboardStore });
    }
    return route.fulfill({ json: {} });
  });
  try {
    await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await fn(page, errors);
  } finally {
    await context.close();
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("two verified browsers merge stale edits against an isolated real daemon",
  { skip: domSkip || !process.env.ORQELLA_TEST_DAEMON }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), "orqella-sync-"));
    await mkdir(join(home, "config"));
    await writeFile(join(home, "config/config.toml"),
      "[tailnet]\nenabled=false\n[shell]\nauto_check=false\n[onboarding]\ncompleted=true\n");
    const socket = createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const env = { ...process.env, ORQELLA_HOME: home, ORQELLA_WEB_DIR: ROOT };
    if (process.env.ORQELLA_TEST_EMBEDDED) delete env.ORQELLA_WEB_DIR;
    const browser = await launchBrowser();
    const daemon = spawn(process.env.ORQELLA_TEST_DAEMON, ["serve", "--port", String(port)], { env });
    t.after(async () => {
      await browser.close();
      if (daemon.exitCode === null && daemon.kill()) await once(daemon, "exit");
      await rm(home, { recursive: true, force: true });
    });
    for (let i = 0; i < 100; i++) {
      if (daemon.exitCode !== null) assert.fail(`daemon exited ${daemon.exitCode}`);
      if (await fetch(`${origin}/healthz`).then(r => r.ok, () => false)) break;
      await delay(50);
    }
    const token = (await readFile(join(home, "data/bootstrap.token"), "utf8")).trim();
    const clients = [];
    for (const name of ["Studio", "Lab"]) {
      const page = await browser.newPage();
      page.setDefaultTimeout(8000);
      await page.route("**/module-index*", route => route.fulfill({ json: { modules: [] } }));
      await page.goto(origin);
      await page.waitForSelector("#unlockCommand");
      assert.equal((await page.request.get(`${origin}/api/v1/dashboards`)).status(), 401);
      await page.goto(`${origin}/?start#orqella_bootstrap=${token}`);
      await page.click("[data-view='settings']");
      await page.click("[data-settings-tab='dashboards']");
      await page.fill("#newDashboardName", name);
      clients.push(page);
    }
    const writes = [];
    for (const page of clients) {
      page.on("response", r => {
        if (r.url().endsWith("/api/v1/dashboards") && r.request().method() === "PUT") writes.push(r.status());
      });
      await page.click("#createDashboard");
      await page.locator("#toasts", { hasText: "Dashboard created" }).waitFor();
    }
    assert.ok(writes.includes(409), "the stale client must rebase");
    for (const page of clients) {
      await page.reload();
      for (const name of ["Studio", "Lab"]) {
        await page.locator("[data-dashboard]", { hasText: name }).waitFor();
      }
    }
    await clients[0].click("#searchButton");
    await clients[0].waitForSelector("#destinationSearch[open]");
    await clients[0].locator("#destinationSearch [data-destination]", { hasText: "Last used" }).first().waitFor();
    const recent = await (await clients[0].request.get(`${origin}/api/v1/recents`)).json();
    assert.equal(recent.recent.length, 2);
    assert.ok(recent.recent.every(item => item.kind === "dashboard" && item.node === "local"));
    await clients[0].keyboard.press("Escape");

    // The daemon committed the first write, but the response never reached
    // the client. Retrying must not create a second dashboard or overwrite B.
    const page = clients[0];
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    await page.fill("#newDashboardName", "Workshop");
    await page.route("**/api/v1/dashboards", async route => {
      if (route.request().method() !== "PUT") return route.continue();
      const saved = await route.fetch();
      if (!saved.ok()) return route.fulfill({ response: saved });
      await route.fulfill({ status: 503, json: { error: "Lost response" } });
    });
    await page.click("#createDashboard");
    await page.locator("#dashboardSync", { hasText: "Lost response" }).waitFor();
    assert.doesNotMatch(await page.locator("#toasts").innerText(), /Dashboard created/);
    await page.unroute("**/api/v1/dashboards");
    await page.reload();
    await page.locator("[data-dashboard]", { hasText: "Workshop" }).waitFor();
    const result = await (await page.request.get(`${origin}/api/v1/dashboards`)).json();
    assert.deepEqual(result.dashboards.map(d => d.name), ["Dashboard", "Studio", "Lab", "Workshop"]);
  });

const firstVisit = { firstRun: true, dashboardHome: false, modules: [] };

test("first run can go straight to System without opting into any integration", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#onboarding");
    const writes = [];
    page.on("request", request => {
      if (request.method() === "POST") writes.push(new URL(request.url()).pathname);
    });
    await page.click("#welcomeAgents summary");
    await page.locator("#welcomeAgent").selectOption("opencode");
    assert.equal(await page.locator("#useAgent").innerText(), "Install OpenCode");
    await page.click("#welcomeRemote summary");
    assert.match(await page.locator("#welcomeAccess").innerText(), /full access/);
    assert.equal(await page.locator(".onboarding-box:visible").evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.route("**/module-index", route => route.fulfill({ json: {
      ...demoIndex, modules: [
        { ...demoIndex.modules[0], category: "System" },
        { ...demoIndex.modules[0], name: "System", id: "system", change_action: "install" },
      ],
    } }));
    await page.click("#trySystem");
    await page.waitForSelector("[data-install-index='system']");
    assert.equal(await page.locator("[data-index-id]").first().getAttribute("data-index-id"), "system");
    assert.equal(await page.locator("#moduleIndexSettings h2:focus").count(), 1);
    assert.ok(await page.locator("[data-install-index='system']").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    }));
    assert.equal(await page.locator("#moduleSearch").inputValue(), "System");
    assert.deepEqual(writes, ["/api/v1/onboarding/complete"]);
    await page.reload();
    await page.waitForSelector("#moduleSearch");
    assert.equal(await page.locator("#onboarding").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { ...firstVisit, viewport: { width: 360, height: 640 } });
});

test("first run saves only the selected Build preset and handles incomplete Direct separately", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#onboarding");
    const choices = [];
    await page.route("**/api/v1/config/agent", route => {
      const agent = route.request().postDataJSON();
      choices.push(agent);
      return route.fulfill({ json: { ok: true, agent, agent_available: true } });
    });
    await page.route("**/api/v1/tailnet/enable", route => route.fulfill({ json: { enabled: true, installed: false } }));
    await page.click("#welcomeAgents summary");
    await page.locator("#welcomeAgent").selectOption("claude");
    assert.equal(await page.locator("#useAgent").isEnabled(), false);
    await page.locator("#welcomeAgent").selectOption("codex");
    await page.click("#useAgent");
    await page.waitForSelector("#buildApp");
    assert.deepEqual(choices, [{ preset: "codex", command: "/tools/codex", args: ["exec"] }]);
    await page.click("#welcomeRemote summary");
    await page.click("#enableDirect");
    await page.locator("#welcomeDirectStatus", { hasText: "enabled but not ready" }).waitFor();
    await page.click("#buildApp");
    await page.waitForSelector("#buildPrompt");
    assert.deepEqual(errors, []);
  }, firstVisit);
});

test("a failed first-run save leaves setup usable and Escape skips without installing", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#onboarding");
    await page.route("**/api/v1/onboarding/complete", route => route.fulfill({ json: { ok: false } }));
    await page.click("#browseApps");
    await page.waitForSelector("#welcomeError");
    assert.equal(await page.locator("#app").evaluate(el => el.inert), true);
    await page.unroute("**/api/v1/onboarding/complete");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#onboarding", { state: "hidden" });
    await page.click("[data-view='build']");
    await page.click("[data-setup-agent]");
    await page.waitForSelector("#installOpencode");
    await page.click("[data-open-install]");
    assert.equal(await page.locator("#moduleSearch").inputValue(), "Agent Harness");
    assert.deepEqual(errors, []);
  }, firstVisit);
});

test("shell boots and renders the ecosystem home", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.waitForSelector("[data-browse-apps]");
    assert.equal(await page.locator("#railNode").textContent(), "test");
    assert.equal(await page.locator("[data-dashboard]").count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, dashboards: false });
});

const launchNodes = [
  { id: "local", name: "Here", online: true, local: true },
  { id: "peer", name: "Peer", online: true },
];

test("Home starter choices open a filtered catalog or Direct settings without opting in", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const writes = [];
    page.on("request", request => {
      if (request.method() === "POST") writes.push(new URL(request.url()).pathname);
    });
    await page.click("#tryFeed");
    assert.equal(await page.inputValue("#moduleSearch"), "Feed");
    await page.click(".brand");
    await page.click('.eco-starters [data-browse-apps="Files"]');
    assert.equal(await page.inputValue("#moduleSearch"), "Files");
    await page.click(".brand");
    await page.click('.eco-choices [data-home-action="direct"]');
    await page.waitForSelector("#directSettings h2:focus");
    assert.deepEqual(writes, ["/api/v1/onboarding/complete"]);
    assert.deepEqual(errors, []);
  }, firstVisit);
});

test("Home offers a first app, permission review and a working dashboard shortcut", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-review-first]");
    await page.waitForSelector('#permissionList [data-permission="backend"]');
    assert.equal(await page.isChecked('#permissionList [data-permission="backend"]'), false);
    await page.click("#cancelPermissions");
    await page.click('[data-home-action="dashboard"]');
    await page.waitForSelector("#moduleNav [data-dashboard].active");
    await page.click("#moduleNav [data-view='home']");
    await page.click(".eco-first [data-open-module]");
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [{ ...demoPage, has_overview: true, permissions: ["backend"], pending_permissions: ["backend"] }] });
});

test("Home filters exact machine pins, keeps keyboard focus and remembers grouped layout", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click('[data-filter="node:peer"]');
    await page.waitForSelector('.eco-grid [data-node="peer"]');
    assert.equal(await page.locator(".eco-grid .app-tile").count(), 1);
    await page.locator('.eco-grid [data-pin-module]').press("Enter");
    await page.waitForSelector('.app-pin[aria-pressed="true"]:focus');
    await page.click('[data-filter="pinned"]');
    assert.equal(await page.locator(".eco-grid .app-open").getAttribute("data-node"), "peer");
    await page.click('[data-filter="all"]');
    assert.equal(await page.locator(".eco-grid .app-open").count(), 2);
    assert.equal(await page.locator(".eco-grid .app-open").first().getAttribute("data-node"), "peer");
    await page.click('[data-layout="machines"]');
    await page.reload();
    await page.waitForSelector('[data-layout="machines"][aria-pressed="true"]');
    await page.waitForSelector('.machine .is-pinned [data-node="peer"]');
    await page.click('[data-layout="apps"]');
    await page.click("#ecoSearch");
    await page.waitForSelector("#destinationSearch input:focus");
    await page.fill("#destinationSearch input", "Here Demo");
    await page.waitForSelector('[data-destination="module:local:demo-page"]');
    assert.equal(await page.locator('[data-destination="module:peer:demo-page"]').count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("Home resumes valid destinations, omits removed entries and clears history across surfaces", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const at = Date.now();
    let recent = [
      { kind: "module", id: "demo-page", node: "peer", at },
      { kind: "dashboard", id: "deleted", node: "local", at: at + 2 },
      { kind: "build", id: "build-one", node: "local", at: at - 60000 },
      { kind: "module", id: "bad/path", node: "peer", at: at + 3 },
      { kind: "dashboard", id: "dashboard-home", node: "local", at: at - 80000 },
    ];
    await page.route("**/api/v1/recents", route => {
      if (route.request().method() === "DELETE") recent = [];
      return route.fulfill({ json: { recent } });
    });
    await page.route("**/nodes/local/build", route => route.fulfill({ json: [
      { id: "build-one", module_id: "podcast-player", prompt: "Private prompt" },
    ] }));
    const unrelated = [];
    page.on("request", request => {
      if (request.url().endsWith("/nodes/peer/build")) unrelated.push(request.url());
    });
    await page.reload();
    await page.waitForSelector('#ecoCards [data-recent="2"]');
    await page.locator('#ecoCards [data-recent="1"] strong', { hasText: "Podcast player" }).waitFor();
    assert.deepEqual(await page.locator("#ecoCards strong").allTextContents(), ["Demo page", "Podcast player", "Home"]);
    assert.doesNotMatch(await page.innerText("#ecoCards"), /Private prompt|deleted|bad\/path/);
    await page.click('[data-recent="0"]');
    await page.waitForSelector('#moduleFrame[src*="/n/peer/m/demo-page/"]');
    await page.click(".brand");
    await page.click('[data-home-action="history"]');
    await page.waitForSelector('[data-destination="build:local:build-one"]');
    assert.equal(await page.locator('[data-destination="module:local:demo-page"]').count(), 0);
    await page.getByRole("button", { name: "Clear recents" }).click();
    await page.waitForSelector("#ecoRecent", { state: "hidden" });
    assert.deepEqual(recent, []);
    assert.deepEqual(unrelated, []);
    assert.equal(await page.locator(".eco-grid .app-tile").count(), 2);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes, viewport: { width: 390, height: 844 } });
});

test("Home still launches apps without history and can cancel an offline machine wake", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/recents", route => route.fulfill({ status: 404 }));
    await page.reload();
    await page.click("#ecoOfflineToggle");
    const wake = page.waitForResponse(r => r.url().endsWith("/nodes/peer/wake"));
    await page.click('[data-wake="peer"]');
    await wake;
    await page.click("#cancelWake");
    await page.click('.eco-grid [data-node="local"].app-open');
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, nodes: [launchNodes[0], { ...launchNodes[1], online: false, wake: true }], modules: [demoPage] });
});

test("a locked refresh never starts dashboard, inventory or pin reads", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector('#ecoMachines[aria-busy="false"]');
    const requests = [];
    page.on("request", request => {
      if (request.url().includes("/api/v1/")) requests.push(request.url());
    });
    await page.route("**/__orqella/session", route => route.fulfill({ json: { privileged: false, tailnet: false } }));
    await page.reload();
    await page.waitForSelector("#unlockCommand");
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false });
});

test("Home shares launch inventory and opens a peer with one fresh read", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const peer = '#ecoMachines [data-open-module="demo-page"][data-node="peer"]';
    await page.waitForSelector(peer);
    const reads = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && path.startsWith("/api/v1/")) reads.push(path.slice(8));
    });
    await page.reload();
    await page.waitForSelector(peer);
    assert.deepEqual(reads.sort(), ["dashboards", "ecosystem/pins", "info", "modules", "nodes", "nodes/peer/modules", "recents"]);
    reads.length = 0;
    await page.click(peer);
    await page.waitForSelector('#moduleFrame[src*="/n/peer/m/demo-page/"]');
    assert.deepEqual(reads, ["nodes/peer/modules"]);
    assert.equal(await page.textContent("#railNode"), "Peer");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("a newer Home choice supersedes a slow peer without changing the selected machine", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const peer = '#ecoMachines [data-open-module="demo-page"][data-node="peer"]';
    await page.waitForSelector(peer);
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route("**/api/v1/nodes/peer/modules", async route => {
      await blocked;
      await route.fallback();
    });
    const aborted = page.waitForEvent("requestfailed", {
      predicate: request => request.url().endsWith("/nodes/peer/modules"), timeout: 5000,
    });
    await page.click(peer);
    await page.waitForSelector('#nodeButton[aria-busy="true"]');
    await page.click('#ecoMachines [data-open-module="demo-page"][data-node="local"]');
    release();
    await aborted;
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.locator("#nodeButton").getAttribute("aria-busy"), null);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("an offline saved machine cannot replay a private module path on the local machine", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.locator('#moduleFrame[src*="peer-only"]').count(), 0);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false, modules: [demoPage], nodes: [launchNodes[0]],
    localStorage: {
      "orqella.node": "peer",
      "orqella.view.v1": JSON.stringify({ view: "module:demo-page", modulePath: "/peer-only" }),
    },
  });
});

test("Home shows every app and wraps long names without widening the page", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.waitForSelector(".eco-grid .app-tile");
    const state = await page.evaluate(() => {
      const eco = document.querySelector("#ecosystem");
      const tiles = [...document.querySelectorAll(".eco-grid .app-tile")];
      const name = tiles[0]?.querySelector(".app-name");
      const style = name ? getComputedStyle(name) : null;
      return {
        overflow: eco.scrollWidth - eco.clientWidth,
        tiles: tiles.length,
        more: document.querySelectorAll(".app-more").length,
        descriptions: document.querySelectorAll(".app-desc").length,
        clamp: style?.getPropertyValue("-webkit-line-clamp") || "",
        whiteSpace: style?.whiteSpace || "",
        nameHeight: name?.getBoundingClientRect().height || 0,
        lineHeight: style ? Number.parseFloat(style.lineHeight) : 0,
        heights: tiles.map((tile) => Math.round(tile.getBoundingClientRect().height)),
      };
    });
    assert.equal(state.overflow, 0);
    assert.equal(state.tiles, pageModules.length);
    assert.equal(state.more, 0);
    assert.equal(state.descriptions, 0);
    assert.equal(state.clamp, "2");
    assert.notEqual(state.whiteSpace, "nowrap");
    assert.ok(
      state.nameHeight > state.lineHeight * 1.5,
      "the long title should occupy two lines",
    );
    assert.equal(new Set(state.heights).size, 1);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    modules: pageModules,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 700, height: 440 },
  });
});

test("ecosystem host columns share a width from the longest module name", { skip: domSkip }, async () => {
  const longName = "A much longer module name that sets the shared host column width";
  const nodes = [
    { id: "host-a", name: "Host A", online: true, local: true, latency_ms: 0 },
    { id: "host-b", name: "Host B", online: true, latency_ms: 0 },
  ];
  const modulesByNode = {
    "host-a": [{ ...demoPage, id: "alpha", name: "Alpha" }],
    "host-b": [{ ...demoPage, id: "beta", name: longName }],
  };
  await withPage(async (page, errors) => {
    await page.click('[data-layout="machines"]');
    await page.waitForSelector('#ecoMachines[aria-busy="false"] .host-row .machine');
    const state = await page.evaluate(() => {
      const hosts = [...document.querySelectorAll(".host-row .machine")];
      return {
        board: document.querySelector("#ecoMachines")?.classList.contains("host-board"),
        widths: hosts.map((host) => Math.round(host.getBoundingClientRect().width)),
        modules: hosts.map((host) => host.querySelectorAll(".app-tile").length),
      };
    });
    assert.equal(state.board, true);
    assert.equal(state.widths.length, 2);
    assert.equal(new Set(state.widths).size, 1);
    assert.ok(state.widths[0] > 200, "the shared width should grow for the long name");
    assert.deepEqual(state.modules, [1, 1]);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    nodes,
    modulesByNode,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 1200, height: 800 },
  });
});

test("ecosystem balances host columns across rows", { skip: domSkip }, async () => {
  const nodes = Array.from({ length: 10 }, (_, index) => ({
    id: `host-${index}`,
    name: `Host ${index + 1}`,
    online: true,
    local: index === 0,
    latency_ms: 0,
  }));
  const modulesByNode = Object.fromEntries(nodes.map((node, index) => [
    node.id,
    [{ ...demoPage, id: `${node.id}-module`, name: `Module ${index + 1}` }],
  ]));
  await withPage(async (page, errors) => {
    await page.click('[data-layout="machines"]');
    await page.waitForSelector('#ecoMachines[aria-busy="false"] .host-row .machine');
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll(".host-row")]
        .map((row) => row.querySelectorAll(".machine").length)
    );
    assert.deepEqual(rows, [5, 5]);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    nodes,
    modulesByNode,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 1400, height: 800 },
  });
});

test("ecosystem adds host rows below the fold instead of shrinking past three modules", { skip: domSkip }, async () => {
  const nodes = Array.from({ length: 10 }, (_, index) => ({
    id: `host-${index}`,
    name: `Host ${index + 1}`,
    online: true,
    local: index === 0,
    latency_ms: 0,
  }));
  const modulesByNode = Object.fromEntries(nodes.map((node, nodeIndex) => [
    node.id,
    Array.from({ length: 12 }, (_, moduleIndex) => ({
      ...demoPage,
      id: `${node.id}-module-${moduleIndex}`,
      name: `Module ${nodeIndex + 1}.${moduleIndex + 1}`,
    })),
  ]));
  await withPage(async (page, errors) => {
    await page.click('[data-layout="machines"]');
    await page.waitForSelector('#ecoMachines[aria-busy="false"] .host-row .machine');
    const state = await page.evaluate(() => {
      const machines = document.querySelector("#coreView");
      const rows = [...document.querySelectorAll(".host-row")];
      const apps = document.querySelector(".host-row .machine .apps");
      const appsRect = apps.getBoundingClientRect();
      const fullyVisible = [...apps.querySelectorAll(".app-tile")].filter((tile) => {
        const rect = tile.getBoundingClientRect();
        return rect.top >= appsRect.top - 0.5 && rect.bottom <= appsRect.bottom + 0.5;
      }).length;
      return {
        rowCount: rows.length,
        heights: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
        scrolls: machines.scrollHeight > machines.clientHeight + 1,
        innerScrolls: apps.scrollHeight > apps.clientHeight + 1,
        overflow: getComputedStyle(apps).overflowY,
        fullyVisible,
      };
    });
    assert.ok(state.rowCount >= 2);
    assert.ok(state.heights[0] >= 240, `row height ${state.heights[0]}`);
    assert.ok(state.fullyVisible >= 3, `only ${state.fullyVisible} module rows fit`);
    assert.ok(state.scrolls, "the host area should scroll for extra rows");
    assert.equal(state.innerScrolls, true);
    assert.match(state.overflow, /auto|scroll/);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    nodes,
    modulesByNode,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 1200, height: 300 },
  });
});

test("ecosystem keeps the mobile host layout", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click('[data-layout="machines"]');
    await page.waitForSelector(".machine");
    const state = await page.evaluate(() => ({
      overflow: document.querySelector("#coreView").scrollWidth - document.querySelector("#coreView").clientWidth,
      hostBoard: document.querySelector("#ecoMachines")?.classList.contains("host-board"),
      hostRows: document.querySelectorAll(".host-row").length,
    }));
    assert.equal(state.overflow, 0);
    assert.equal(state.hostBoard, false);
    assert.equal(state.hostRows, 0);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    modules: [demoModule, demoPage, demoLauncher],
    nodes: launchNodes,
    viewport: { width: 390, height: 844 },
  });
});

test("search pins a machine-specific app before Home is visited", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("#searchButton");
    const pin = page.locator('[data-destination="module:local:demo-page"] [aria-pressed]');
    const saved = page.waitForResponse(r => r.url().endsWith("/ecosystem/pins") && r.request().method() === "PUT");
    await pin.click();
    const result = await (await saved).json();
    assert.ok(result.pins["local\u0000demo-page"]);
    await page.keyboard.press("Escape");
    await page.click("[data-view='home']");
    await page.locator(".eco-grid .is-pinned .app-name", { hasText: "Demo page" }).waitFor();
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage] });
});

test("ecosystem pins survive a new origin through the daemon", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.waitForSelector(".eco-grid .app-tile");
    const saved = page.waitForResponse((response) =>
      response.url().endsWith("/api/v1/ecosystem/pins")
      && response.request().method() === "PUT"
    );
    await page.locator(".eco-grid .app-pin").first().click();
    await saved;
    await page.waitForSelector(".eco-grid .is-pinned");
    const pinned = await page.locator(".eco-grid .is-pinned .app-name").first().textContent();

    // A new origin has no local cache; the daemon list must restore the pin.
    await page.evaluate(() => {
      localStorage.removeItem("orqella.ecosystem.pins.v1");
      localStorage.removeItem("orqella.ecosystem.pins.synced.v1");
    });
    await page.reload();
    await page.waitForSelector(".eco-grid .is-pinned");
    assert.equal(await page.locator(".eco-grid .is-pinned .app-name").first().textContent(), pinned);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    modules: pageModules,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 1200, height: 800 },
  });
});

test("a failed pin save is retried from the local pending state", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.waitForSelector(".eco-grid .app-tile");
    let failed = false;
    await page.route("**/api/v1/ecosystem/pins", async (route) => {
      if (!failed && route.request().method() === "PUT") {
        failed = true;
        return route.fulfill({
          status: 500,
          json: { error: "temporary failure" },
        });
      }
      return route.fallback();
    });
    const attempted = page.waitForResponse((response) =>
      response.url().endsWith("/api/v1/ecosystem/pins")
      && response.request().method() === "PUT"
    );
    await page.locator(".eco-grid .app-pin").first().click();
    await attempted;
    await page.waitForSelector(".eco-grid .is-pinned");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("orqella.ecosystem.pins.pending.v1")),
      "1",
    );

    await page.reload();
    await page.waitForSelector(".eco-grid .is-pinned");
    await page.waitForFunction(() =>
      localStorage.getItem("orqella.ecosystem.pins.pending.v1") === null
    );
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    modules: pageModules,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 1200, height: 800 },
  });
});

test("settings shortcuts reuse General drafts and checks, loading change history only on request", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const calls = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (/\/(module-index|history|tailnet|shell\/(?:peer-)?status)$/.test(path)) calls.push(path);
    });
    await page.route("**/api/v1/history", route => route.fulfill({ json: { events: [], audit_enabled: true } }));
    await page.click("[data-view='settings']");
    await page.waitForSelector(".module-index-item");
    await page.fill("#themePrompt", "draft theme");
    await page.click("[data-settings-tab='general']");
    await page.locator(".settings-jumps").getByRole("button", { name: "Install module" }).click();
    assert.equal(await page.locator("#moduleSearch:focus").count(), 1);
    await page.fill("#moduleSearch", "demo");
    await page.click("[data-settings-tab='agents']");
    await page.fill("#agentCommand", "unsaved command");
    await page.click("[data-settings-tab='agents']");
    assert.equal(await page.locator("#agentCommand").inputValue(), "unsaved command");
    await page.click("[data-settings-tab='general']");
    assert.equal(await page.locator("#themePrompt").inputValue(), "draft theme");
    assert.equal(await page.locator("#moduleSearch").inputValue(), "demo");
    assert.deepEqual(calls.slice().sort(), [
      "/api/v1/nodes/local/module-index", "/api/v1/shell/peer-status", "/api/v1/shell/status", "/api/v1/tailnet",
    ]);
    await page.locator("#changeHistory").getByRole("button", { name: "Show changes" }).click();
    await page.locator("#changeHistory", { hasText: "No recent changes" }).waitFor();
    assert.equal(calls.at(-1), "/api/v1/history");
    assert.equal(await page.evaluate(() => {
      const view = document.getElementById("coreView");
      return view.scrollWidth <= view.clientWidth;
    }), true);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 390, height: 844 } });
});

test("settings page visibility is machine-specific and leaves module edits and frames intact", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/nodes/peer/module-index", route => route.fulfill({ json: demoIndex }));
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    assert.equal(await page.locator("#settingsModuleSelect").inputValue(), "demo-index");
    await page.fill("[data-config-field='title']", "draft");
    await page.evaluate(() => { window.originalFrame = document.querySelector("[data-settings-frame]"); });
    assert.equal(await page.evaluate(() => new URL(window.originalFrame.src).pathname), "/n/peer/m/demo-index/settings");
    await page.click("[data-page-toggle='demo-index']");
    assert.equal(await page.locator("[data-open='demo-index']").isVisible(), false);
    assert.equal(await page.locator("[data-config-field='title']").inputValue(), "draft");
    assert.equal(await page.evaluate(() => window.originalFrame?.isConnected), true);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.page.visible"))), { "peer:demo-index": false });
    await page.click("[data-open-index]");
    await page.waitForSelector(".module-index-item");
    assert.equal(await page.locator("#moduleSearch").inputValue(), "demo-index");
    assert.equal(await page.evaluate(() => window.originalFrame.isConnected), false);
    await page.click("[data-settings-tab='modules']");
    assert.equal(await page.locator("[data-page-toggle='demo-index']").isChecked(), false);
    await page.click("#browseModuleIndex");
    assert.equal(await page.locator("#moduleSearch").inputValue(), "");
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    localStorage: { "orqella.node": "peer" },
    nodes: [{ id: "local", name: "test", local: true, online: true }, { id: "peer", name: "Peer", online: true }],
    modulesByNode: { peer: [
      { ...demoModule, name: "Alpha" },
      { ...demoPage, id: "demo-index", source: "index:demo-index", has_settings: true,
        pending_permissions: ["storage"], permissions: ["storage"],
        config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } },
    ] },
  });
});

test("shared dashboard changes keep in-progress names and focus attached to their rows", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    await page.fill("#newDashboardName", "Draft");
    const name = "[data-dashboard-name='dashboard-home']";
    await page.fill(name, "Local edit");
    await page.route("**/api/v1/dashboards", route => route.fulfill({ json: {
      initialized: true, version: 3, revision: 2, layouts: {}, layoutsInitialized: true,
      dashboards: [{ id: "dashboard-other", name: "Other", visible: {} }, { id: "dashboard-home", name: "Home", visible: {} }],
    } }));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForSelector("[data-dashboard-name='dashboard-other']");
    assert.equal(await page.locator("#newDashboardName").inputValue(), "Draft");
    assert.equal(await page.locator(`${name}:focus`).inputValue(), "Local edit");
    assert.deepEqual(errors, []);
  });
});

test("settings tabs render and switch", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.waitForSelector("[data-settings-tab='general']");
    assert.equal(await page.locator("[data-settings-tab]").count(), 5);
    assert.equal(await page.locator("#generalSettings").count(), 1);
    assert.equal(await page.locator("#daemonSettings, #updateSettings, #linkSettings, #peerSettings").count(), 0);
    await page.waitForSelector(".module-index-item");
    assert.match(await page.locator(".module-index-item").first().textContent(), /Demo index/);
    assert.equal(await page.locator("#auditToggle").count(), 1);
    await page.waitForFunction(() =>
      document.querySelector("#shellStatusLine")?.textContent?.includes("v0.1.0")
    );
    assert.equal(await page.locator("#shellUpdate").isVisible(), true);
    await page.click("[data-settings-tab='dashboards']");
    await page.waitForSelector("[data-settings-tab='dashboards'].active");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("[data-settings-tab='modules'].active");
    assert.deepEqual(errors, []);
  });
});

test("permission dialog wraps Tab and returns focus on Escape or Cancel", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const review = page.locator("[data-review='demo']");
    await review.press("Enter");
    await page.waitForSelector("#closePermissions:focus");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator("#grantPermissions:focus").count(), 1);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#closePermissions:focus").count(), 1);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("[data-permission='storage']:focus").count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-review='demo']:focus");
    assert.equal(await page.locator("#permissionModal").isVisible(), false);
    await page.keyboard.press("Enter");
    await page.click("#cancelPermissions");
    await page.waitForSelector("[data-review='demo']:focus");
    assert.deepEqual(errors, []);
  }, { modules: [{ ...demoModule, permissions: ["storage"], pending_permissions: ["storage"] }] });
});

test("permissions remain reviewable after all requested access was granted", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.click("[data-review='demo']");
    const access = page.locator("[data-permission='agent']");
    assert.ok(await access.isChecked());
    await access.uncheck();
    const request = page.waitForRequest(req => req.url().endsWith("/modules/demo/permissions") && req.method() === "POST");
    await page.click("#grantPermissions");
    assert.deepEqual((await request).postDataJSON().permissions, ["node.metrics"]);
    assert.deepEqual(errors, []);
  }, { modules: [{ ...demoModule, permissions: ["node.metrics", "agent"], granted_permissions: ["node.metrics", "agent"], pending_permissions: [] }] });
});

test("ecosystem dialog returns focus to the redrawn machine row", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click('[data-layout="machines"]');
    await page.locator("[data-machine-overlay='local']").press("Enter");
    await page.waitForSelector("#ecoOverlayClose:focus");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-machine-overlay='local']:focus");
    assert.equal(await page.locator("#ecoOverlay").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { modules: [demoPage], nodes: launchNodes, dashboardHome: false, viewport: { width: 280, height: 600 } });
});

test("Build keeps drafts separate through target changes, refresh and Edit with AI", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='build']");
    await page.fill("#buildPrompt","New app");
    await page.click("#buildEdit");
    await page.fill("#buildFind","demo-page");
    await page.locator("[data-edit-module='demo-page']").press("Enter");
    await page.waitForSelector("#buildPrompt:focus");
    await page.fill("#buildPrompt","Edit draft");
    await page.click("#refreshJobs");
    await page.waitForSelector("#refreshJobs:enabled");
    assert.equal(await page.inputValue("#buildPrompt"),"Edit draft");
    await page.click("#buildNew");
    assert.equal(await page.inputValue("#buildPrompt"),"New app");
    await page.click("[data-module='demo-page']");
    await page.click("#editCurrentModule");
    assert.equal(await page.inputValue("#buildPrompt"),"Edit draft");
    assert.match(await page.innerText("#buildTarget"), /Demo page/);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage] });
});

test("Build keeps review explicit, renders untrusted source as text and refreshes the installed result", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const writes = [];
    let job;
    await page.route("**/nodes/local/build/workshop", route => {
      if (route.request().method() === "GET") return route.fulfill({json:{protocol:1, available:true, configured:true, agent:"codex", viewer:false}});
      const body = route.request().postDataJSON();
      writes.push(body);
      job = { id:"sample", kind:"module", prompt:"Focus", module_id:"timer", progress:{review:true},
        ...(body.action === "apply" ? {status:"succeeded",installed:true} : {status:"review"}) };
      return route.fulfill({json:{job}});
    });
    await page.route("**/nodes/local/build", route => route.fulfill({json:job ? [job] : []}));
    await page.route("**/nodes/local/build/sample/changes", route => route.fulfill({json:{
      manifest:{id:"timer",name:"Timer",version:"1",permissions:["backend"]}, digest:"abc",
      comparison:{added:1,modified:0,deleted:0,files:[{path:"index.html",kind:"added",after:"<img src=x onerror=alert(1)>"}]},
    }}));
    await page.route("**/api/v1/modules", route => route.fulfill({json:job?.installed ?
      [{...demoModule,id:"timer",name:"Focus timer",permissions:["backend"],pending_permissions:["backend"]}] : []}));
    await page.click("[data-view='build']");
    await page.click("[data-example='0']");
    await page.check("#buildReview");
    await page.click("#startBuild");
    await page.getByRole("button",{name:"Review changes"}).click();
    assert.equal(writes[0].review,true);
    assert.equal(await page.isChecked("#buildReview"),false);
    assert.match(writes[0].prompt,/Requested layout: Dashboard card/);
    assert.equal(await page.locator("#buildExtra img").count(),0);
    await page.locator("#buildExtra summary").click();
    assert.match(await page.innerText("#buildExtra pre"), /<img src=x/);
    await page.fill("#buildPrompt", "Next idea");
    await page.click("#refreshJobs");
    await page.waitForSelector("#refreshJobs:enabled");
    assert.equal(await page.locator("#buildExtra details[open]").count(),1);
    assert.equal(await page.inputValue("#buildPrompt"),"Next idea");
    assert.equal(writes.length,1);
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button",{name:"Install module",exact:true}).click();
    await page.getByRole("button",{name:"Review permissions",exact:true}).click();
    await page.waitForSelector("#permissionModal");
    assert.equal(await page.innerText("#permissionTitle"),"Focus timer");
    assert.deepEqual(writes[1],{action:"apply",id:"sample",digest:"abc"});
    assert.deepEqual(errors, []);
  }, { viewport: {width:390,height:844} });
});

test("A failed review job can be fixed or revalidated but never falls back to the old install route", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const job = { id: "bad", status: "failed", prompt: "Make a clock", kind: "module",
      can_recover: true, error: "Missing UI", progress: { review: true, issue: "validate" } };
    let available = true;
    const posts = [];
    await page.route("**/nodes/local/build**", route => {
      if (route.request().method() === "POST") {
        posts.push([new URL(route.request().url()).pathname, route.request().postDataJSON()]);
        job.status = "review";
        return route.fulfill({ json: { job } });
      }
      if (!route.request().url().endsWith("/workshop")) return route.fulfill({ json: [job] });
      return available ? route.fulfill({ json: { protocol: 1, available: true, configured: true } })
        : route.fulfill({ status: 405, body: "" });
    });
    await page.click("[data-view='build']");
    await page.getByRole("button", { name: "Fix with agent" }).click();
    assert.equal(await page.isChecked("#buildReview"), true);
    assert.match(await page.inputValue("#buildPrompt"), /Missing UI/);
    available = false;
    await page.click("#refreshJobs");
    await page.waitForSelector("#startBuild:disabled");
    assert.equal(await page.getByRole("button", { name: "Validate for review" }).count(), 0);
    available = true;
    await page.click("#refreshJobs");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Validate for review" }).click();
    await page.getByRole("button", { name: "Review changes" }).waitFor();
    assert.deepEqual(posts, [["/api/v1/nodes/local/build/workshop", { action: "validate", id: "bad" }]]);
    assert.deepEqual(errors, []);
  });
});

test("Build places a card in the chosen shared dashboard without changing other cards", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/nodes/local/build", route => route.fulfill({ json: [
      {id:"card-job",prompt:"Dashboard timer",kind:"module",status:"succeeded",module_id:"demo",installed:true},
    ] }));
    await page.click("[data-view='build']");
    await page.selectOption(".build-destination","work");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button",{name:"Add to dashboard",exact:true}).click();
    await page.waitForSelector("[data-overview-frame='demo']");
    const dashboards = await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards);
    assert.equal(dashboards.find(d => d.id === "work").visible.demo,true);
    assert.equal(dashboards.find(d => d.id === "work").visible.other,false);
    assert.equal(dashboards.find(d => d.id === "dashboard-home").visible.demo,false);
    assert.deepEqual(errors, []);
  }, { dashboards: [
    {id:"dashboard-home",name:"Home",visible:{demo:false}},
    {id:"work",name:"Work",visible:{other:false}},
  ] });
});

test("Build follows an opted-in late conversation, never a different machine's draft", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    let job;
    await page.route("**/nodes/*/build/workshop", route => {
      if (route.request().method() === "GET") return route.fulfill({json:{protocol:1, available:true, configured:true, agent:"codex", viewer:true}});
      job = {id:"running",kind:"module",status:"running",prompt:route.request().postDataJSON().prompt};
      return route.fulfill({json:{job}});
    });
    await page.route("**/nodes/*/build", route => route.fulfill({json:job ? [job] : []}));
    await page.route("**/nodes/peer/build/running/open", route => route.fulfill({json:{open:{node:"peer",module:"demo-page",path:"/?session=late"}}}));
    await page.click("[data-view='build']");
    await page.fill("#buildPrompt","Local only");
    await page.click("#nodeButton");
    await page.click("[data-node-id=peer]");
    await page.waitForSelector("#railNode:text('Lab')");
    assert.equal(await page.inputValue("#buildPrompt"),"");
    await page.fill("#buildPrompt","Remote only");
    await page.check("#buildFollow");
    await page.click("#startBuild");
    await page.waitForSelector("[data-job=running]");
    assert.equal(job.prompt,"Remote only");
    job.session_id = "late";
    await page.click("#refreshJobs");
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.getByRole("button",{name:"Back to build"}).click();
    await page.click("#nodeButton");
    await page.click("[data-node-id=local]");
    await page.waitForSelector("#railNode:text('test')");
    assert.equal(await page.inputValue("#buildPrompt"),"Local only");
    assert.deepEqual(errors, []);
  }, { modules:[demoPage], dashboardHome:false, nodes:[
    {id:"local",name:"test",online:true,local:true}, {id:"peer",name:"Lab",online:true},
  ] });
});

test("Build on older hubs stays put, opens the correct conversation on demand and restores its job", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const job = {id:"one",kind:"module",prompt:"Only this session",status:"interrupted",session_id:"conversation",can_recover:true};
    let submitted = false;
    await page.route("**/nodes/local/build/workshop", route => route.fulfill({status:404,body:""}));
    await page.route("**/nodes/local/build", route => {
      if (route.request().method() === "POST") {
        submitted = true;
        return route.fulfill({json:{job,open:{module:"demo-page"}}});
      }
      return route.fulfill({json:submitted ? [job] : []});
    });
    await page.route("**/nodes/local/build/one/open", route => route.fulfill({json:{open:{module:"demo-page",path:"/?session=conversation"}}}));
    await page.click("[data-view='build']");
    await page.fill("#buildPrompt",job.prompt);
    await page.click("#startBuild");
    await page.waitForSelector("[data-job=one]");
    assert.equal(await page.locator("#buildReview").isDisabled(),true);
    await page.getByRole("button",{name:"Open conversation"}).click();
    await page.getByRole("button",{name:"Back to build"}).click();
    await page.waitForSelector("[data-job=one][aria-current=true]");
    assert.deepEqual(errors, []);
  }, { modules:[demoModule,demoPage] });
});

test("wake dialog traps focus on Cancel and Escape cancels the wake", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#overviewEditToggle");
    await page.locator("#nodeButton").press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.waitForSelector("[data-node-id='asleep']:focus");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#cancelWake:focus");
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#cancelWake:focus").count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#nodeButton:focus");
    assert.equal(await page.locator("#wakeModal").isVisible(), false);
    assert.equal(await page.locator("#nodeButton").isEnabled(), true);
    assert.deepEqual(errors, []);
  }, { nodes: [
    { id: "local", name: "test", online: true, local: true },
    { id: "asleep", name: "Asleep", online: false, wake: true },
  ] });
});

test("Escape in the folder picker preserves the dashboard editor underneath", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("#overviewEditToggle").press("Enter");
    await page.waitForSelector(".overview-drag-handle:focus");
    await page.evaluate(() => { document.getElementById("pickDirModal").hidden = false; });
    await page.waitForSelector("#closePickDir:focus");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator("#pickDirChoose:focus").count(), 1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".overview-drag-handle:focus");
    assert.equal(await page.locator("#pickDirModal").isVisible(), false);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#overviewEditToggle:focus");
    assert.deepEqual(errors, []);
  });
});

// Exercise settings after session verification, including on a manual reload.
async function withSettingsPage(fn, options = {}) {
  await withPage(async (page, errors) => {
    await page.route("**/__orqella/session", (route) => route.fulfill({ json: { privileged: true } }));
    await page.reload();
    await fn(page, errors);
  }, options);
}

test("Direct requires a confirmed Serve entry and stays retryable after setup errors", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    let status = { enabled: false };
    let attempts = 0;
    await page.route("**/api/v1/tailnet", (route) => route.fulfill({ json: status }));
    await page.route("**/api/v1/tailnet/enable", (route) => {
      attempts++;
      status = {
        enabled: true, running: true, serve_configured: attempts >= 3,
        error: attempts === 1 ? "Port in use" : null,
      };
      return route.fulfill({ json: status });
    });
    await page.click("[data-view='settings']");
    await page.click("#tailnetToggle");
    await page.waitForSelector("#tailnetRepair");
    assert.match(await page.locator("#tailnetError").textContent(), /Port in use/);
    await page.click("[data-settings-tab='agents']");
    await page.click("[data-settings-tab='general']");
    await page.click("#tailnetRepair");
    await page.waitForFunction(() => document.querySelector("#tailnetError")?.textContent.includes("not ready"));
    assert.equal(await page.locator("#toasts .toast.ok").count(), 0);
    assert.doesNotMatch(await page.locator("#tailnetStatusLine").textContent(), /Serving/);
    await page.click("#tailnetRepair");
    await page.waitForFunction(() => document.querySelector("#tailnetStatusLine")?.textContent.includes("Serving"));
    assert.equal(await page.locator("#tailnetRepair").isVisible(), false);
    assert.equal(await page.locator("#tailnetError").isVisible(), false);
    assert.equal(attempts, 3);
    assert.deepEqual(errors, []);
  });
});

test("fleet shell results survive navigation and reload; retries target only unconfirmed machines", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    const calls = [];
    page.on("dialog", (dialog) => dialog.accept());
    await page.route(/\/api\/v1\/shell\/apply(?:\/[^/]+)?$/, (route) => {
      const path = new URL(route.request().url()).pathname;
      calls.push(path);
      if (path.endsWith("/apply")) return route.fulfill({ json: {
        local: { ok: true, node: "local", shell: { version: "0.2.0" } },
        peers: [
          { id: "a", name: "Alpha", ok: true, result: { ok: true, shell: { version: "0.2.1" } } },
          { id: "b", name: "Beta", ok: false, result: { ok: false, error: "Disk full" } },
        ],
      } });
      if (path.endsWith("/b") && calls.length === 2) return route.fulfill({ status: 503, json: { error: "Offline" } });
      return route.fulfill({ json: { ok: true, shell: { version: "0.2.2" } } });
    });
    await page.click("[data-view='settings']");
    await page.click("#shellUpdateFleet");
    await page.waitForSelector("#shellRetry");
    assert.match(await page.locator("[data-shell-result='local']").textContent(), /0\.2\.0/);
    assert.match(await page.locator("[data-shell-result='a']").textContent(), /0\.2\.1/);
    assert.match(await page.locator("[data-shell-result='b']").textContent(), /Disk full/);
    assert.match(await page.locator("[data-shell-result='c']").textContent(), /missing/);
    await page.click("[data-settings-tab='agents']");
    await page.click("[data-settings-tab='general']");
    await page.click("#shellRetry");
    await page.waitForFunction(() => document.querySelector("[data-shell-result='c']")?.textContent.includes("0.2.2"));
    assert.match(await page.locator("[data-shell-result='b']").textContent(), /Offline/);
    await page.click("#shellReload");
    await page.waitForSelector("[data-view='settings']");
    await page.click("[data-view='settings']");
    await page.click("#shellRetry");
    await page.waitForFunction(() => document.querySelector("[data-shell-result='b']")?.textContent.includes("0.2.2"));
    assert.equal(await page.locator("#shellRetry").isVisible(), false);
    assert.equal(await page.locator("#shellResults .chip.ok").count(), 4);
    assert.deepEqual(calls, ["", "/b", "/c", "/b"].map((suffix) => `/api/v1/shell/apply${suffix}`));
    assert.deepEqual(errors, []);
  }, { nodes: [
    { id: "local", name: "test", local: true, online: true },
    { id: "a", name: "Alpha", online: true },
    { id: "b", name: "Beta", online: true },
    { id: "c", name: "Gamma", online: false },
  ] });
});

test("Fleet adapts to a mobile card layout without overflowing the viewport", { skip: domSkip }, async () => {
  const fleetModules = [
    { ...demoModule, id: "alpha", name: "Alpha tool", version: "0.2.0", source: "index:alpha" },
    { ...demoModule, id: "demo", name: "Demo", version: "1.0.0", source: "index:demo" },
  ];
  const fleetIndex = {
    ...demoIndex,
    modules: [
      { ...demoIndex.modules[0], id: "alpha", name: "Alpha tool", latest_version: "0.2.0", change_action: "installed", customized: false },
      { ...demoIndex.modules[0], id: "demo", name: "Demo", latest_version: "1.1.0", change_action: "update", customized: false },
    ],
  };
  await withSettingsPage(async (page, errors) => {
    await page.route("**/api/v1/nodes/*/module-index", (route) => route.fulfill({ json: fleetIndex }));
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='fleet']");
    await page.waitForSelector(".fleet-mobile-card");
    const layout = await page.evaluate(() => {
      const core = document.querySelector("#coreView");
      const input = document.querySelector("#fleetSearch").getBoundingClientRect();
      const cards = [...document.querySelectorAll(".fleet-mobile-card")].map((card) => card.getBoundingClientRect());
      const mobile = document.querySelector(".fleet-mobile");
      return {
        inputHeight: input.height,
        tableDisplay: getComputedStyle(document.querySelector(".fleet-table-wrap")).display,
        mobileDisplay: getComputedStyle(mobile).display,
        coreOverflow: core.scrollWidth - core.clientWidth,
        cards: cards.length,
        cardsInViewport: cards.every((box) => box.left >= 0 && box.right <= window.innerWidth),
        text: mobile.innerText,
      };
    });
    assert.equal(layout.tableDisplay, "none");
    assert.notEqual(layout.mobileDisplay, "none");
    assert.ok(layout.inputHeight >= 30 && layout.inputHeight <= 48, `filter input height was ${layout.inputHeight}px`);
    assert.equal(layout.coreOverflow, 0);
    assert.equal(layout.cards, 2);
    assert.equal(layout.cardsInViewport, true);
    assert.match(layout.text, /Alpha tool/);
    assert.match(layout.text, /Demo/);
    assert.match(layout.text, /Not installed/);
    assert.match(layout.text, /Offline/);
    assert.equal(await page.locator(".fleet-mobile [data-fleet-cell-update]").count(), 2);
    assert.equal(await page.locator(".fleet-mobile [data-fleet-machine-update]").count(), 2);
    await page.fill("#fleetSearch", "alpha");
    assert.equal(await page.locator(".fleet-mobile-card").count(), 1);
    assert.match(await page.locator(".fleet-mobile-card").textContent(), /Alpha tool/);
    assert.deepEqual(errors, []);
  }, {
    modulesByNode: { local: fleetModules, "peer-a": [fleetModules[1]], "peer-b": [] },
    nodes: [
      { id: "local", name: "test", local: true, online: true },
      { id: "peer-a", name: "Alpha", online: true },
      { id: "peer-b", name: "Beta", online: false },
    ],
    viewport: { width: 390, height: 844 },
  });
});

test("General distinguishes device, serving hub and selected machine; hub errors allow retry", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    let saves = 0;
    await page.route("**/api/v1/config/agent", (route) => route.fulfill({ json: ++saves === 1
      ? { ok: false, error: "Cannot save configuration" }
      : { ok: true, agent: { ...route.request().postDataJSON(), preset: "custom" } },
    }));
    await page.evaluate(() => {
      window.OrqellaNative.backgroundKeepAlive = false;
      window.OrqellaNative.setBackgroundKeepAlive = () => {};
      window.OrqellaNative.disconnect = () => { window.disconnected = true; };
    });
    await page.route("**/api/v1/shell/check", (route) => route.fulfill({ json: { ok: false, error: "Signature unavailable" } }));
    await page.click("[data-view='settings']");
    assert.match(await page.locator("#themeSettings").textContent(), /Serving hub: test/);
    assert.match(await page.locator("#moduleIndexSettings").textContent(), /Selected machine: Peer/);
    const mobile = await page.locator("#mobileSettings").textContent();
    assert.match(mobile, /This device/);
    assert.match(mobile, /iOS uses background location/);
    assert.doesNotMatch(mobile, /SSH|tunnel|journal/i);
    await page.click("#disconnectTunnel");
    assert.equal(await page.evaluate(() => window.disconnected), true);
    await page.click("#shellCheck");
    await page.waitForSelector("#shellError");
    assert.match(await page.locator("#shellError").textContent(), /Signature unavailable/);
    assert.equal(await page.locator("#shellCheck").isEnabled(), true);
    await page.click("[data-settings-tab='agents']");
    assert.match(await page.locator("#settingsPanel").textContent(), /Serving hub: test/);
    await page.fill("#agentCommand", "my-custom-command");
    await page.click("#saveAgent");
    await page.waitForFunction(() => document.querySelector("#agentSaveStatus")?.textContent.includes("Cannot save"));
    assert.equal(await page.locator("#agentCommand").inputValue(), "my-custom-command");
    await page.click("#saveAgent");
    await page.waitForFunction(() => document.querySelector("#agentSaveStatus")?.textContent === "Saved");
    assert.equal(saves, 2);
    await page.click("[data-open-install]");
    await page.waitForSelector("#nodeMenu:not([hidden])");
    assert.deepEqual(errors, []);
  }, {
    nativeBridge: true,
    localStorage: { "orqella.node": "peer" },
    nodes: [{ id: "local", name: "test", local: true, online: true }, { id: "peer", name: "Peer", online: true }],
  });
});

test("unsandboxed backend warns inside its permission row and grants with one check", { skip: domSkip }, async () => {
  const unsandboxed = {
    ...demoModule,
    id: "unsandboxed",
    name: "Unsandboxed demo",
    has_overview: false,
    backend: "sidecar",
    backend_sandbox: false,
    backend_sandbox_effective: false,
    permissions: ["backend"],
    granted_permissions: [],
    pending_permissions: ["backend"],
  };
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("[data-review='unsandboxed']");
    await page.click("[data-review='unsandboxed']");
    await page.waitForSelector("#permissionModal:not([hidden])");
    assert.equal(await page.locator("#permissionSandboxAck").count(), 0);
    const row = page.locator("#permissionList .permission-row", {
      has: page.locator("[data-permission='backend']"),
    });
    assert.match(await row.textContent(), /This sidecar runs unsandboxed/);
    assert.equal(await row.locator("input[type='checkbox']").count(), 1);
    await page.check("#permissionList [data-permission='backend']");
    const request = page.waitForRequest((req) =>
      req.url().includes("/modules/unsandboxed/permissions") && req.method() === "POST"
    );
    await page.click("#grantPermissions");
    const body = (await request).postDataJSON();
    assert.deepEqual(body.permissions, ["backend"]);
    assert.equal(body.sandbox_acknowledged, true);
    assert.deepEqual(errors, []);
  }, { modules: [unsandboxed] });
});

test("btop keeps the install module header clear of the index body", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.addStyleTag({ path: new URL("../themes/btop.css", import.meta.url).pathname });
    await page.click("[data-view='settings']");
    await page.waitForSelector(".module-index-item");
    const gap = await page.evaluate(() => {
      const head = document.querySelector("#moduleIndexSettings .settings-section-head");
      const body = document.querySelector("#moduleIndexSettings .settings-section-body");
      const contentTop = body.getBoundingClientRect().top + parseFloat(getComputedStyle(body).paddingTop);
      return Math.round(contentTop - head.getBoundingClientRect().bottom);
    });
    assert.ok(gap >= 0, `the inlaid header overlaps the module index by ${-gap}px`);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 390, height: 844 } });
});

test("a collapsed desktop rail does not collapse the mobile top bar", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    assert.equal(await page.locator("#railNode").textContent(), "test");
    assert.equal(await page.locator("#railNode").isVisible(), true);
    const rightEdge = await page.evaluate(() => ({
      menu: Math.round(document.getElementById("mobileMenuButton").getBoundingClientRect().right),
      expected: window.innerWidth - 10,
    }));
    assert.ok(
      Math.abs(rightEdge.menu - rightEdge.expected) <= 1,
      `menu button ends at ${rightEdge.menu}, expected ${rightEdge.expected}`
    );
    assert.deepEqual(errors, []);
  }, { viewport: { width: 390, height: 844 }, localStorage: { "orqella.rail.collapsed": "1" } });
});

test("a collapsed rail still collapses the desktop sidebar", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    const state = await page.evaluate(() => ({
      collapsed: document.getElementById("app").classList.contains("rail-collapsed"),
      railWidth: Math.round(document.querySelector(".rail").getBoundingClientRect().width),
      labelWidth: Math.round(document.getElementById("railNode").getBoundingClientRect().width),
    }));
    assert.equal(state.collapsed, true);
    assert.equal(state.railWidth, 64);
    assert.equal(state.labelWidth, 0);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 1280, height: 800 }, localStorage: { "orqella.rail.collapsed": "1" } });
});

test("header chrome follows the visual viewport after rotation", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    await page.evaluate(() => {
      const fake = window.__fakeVisualViewport;
      fake.width = 296;
      fake.height = 760;
      fake.offsetLeft = 47;
      fake.offsetTop = 0;
      fake.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--app-width").trim() === "296px"
    );
    const geometry = await page.evaluate(() => {
      const app = document.getElementById("app").getBoundingClientRect();
      const menu = document.getElementById("mobileMenuButton").getBoundingClientRect();
      return { appLeft: app.left, appWidth: app.width, menuRight: menu.right, menuWidth: menu.width };
    });
    assert.ok(Math.abs(geometry.appLeft - 47) <= 1, `app left is ${geometry.appLeft}`);
    assert.ok(Math.abs(geometry.appWidth - 296) <= 1, `app width is ${geometry.appWidth}`);
    assert.ok(Math.abs(geometry.menuRight - 333) <= 1, `menu right is ${geometry.menuRight}`);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 390, height: 844 }, visualViewport: true });
});

test("machine check turns into an update action", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    const action = page.locator("[data-machine-action='local']");
    assert.equal(await action.textContent(), "Check for updates");
    await action.click();
    await page.waitForFunction(() =>
      document.querySelector("[data-machine-action='local']")?.textContent === "Update"
    );
    assert.deepEqual(errors, []);
  });
});

test("theme prompt starts the default agent and applies the result", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.fill("#themePrompt", "a moonlit theme");
    await page.click("#generateTheme");
    await page.waitForFunction(() =>
      document.querySelector("#themeAgentStatus")?.textContent === "Theme created."
    );
    await page.waitForFunction(() =>
      document.querySelector("#themeSelect")?.value === "custom-moonlit-12345678"
    );
    assert.equal(await page.locator("#themeSelect").inputValue(), "custom-moonlit-12345678");
    assert.equal(await page.locator("#themeSelect option:checked").textContent(), "Moonlit");
    assert.equal(await page.locator("#themePrompt").inputValue(), "");
    assert.deepEqual(errors, []);
  });
});

test("creating a dashboard from settings persists it locally and in the daemon", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    await page.fill("#newDashboardName", "Lab");
    await page.click("#createDashboard");
    await page.locator("[data-dashboard]", { hasText: "Lab" }).waitFor();
    await page.waitForFunction(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" } });
      const data = await response.json();
      return data.initialized && data.dashboards?.some((dashboard) => dashboard.name === "Lab");
    });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.dashboards.v1")));
    assert.ok(stored.dashboards.some((dashboard) => dashboard.name === "Lab"));
    const remote = await page.evaluate(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" } });
      return response.json();
    });
    assert.ok(remote.dashboards.some((dashboard) => dashboard.name === "Lab"));
    assert.ok(remote.dashboards.every((dashboard) => !("layout" in dashboard)));
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, dashboards: false });
});

test("Dashboards settings syncs a dashboard to every machine and reports omitted modules", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    let request = null;
    await page.route("**/api/v1/dashboards/dashboard-home/sync", async (route) => {
      request = {
        method: route.request().method(),
        body: route.request().postDataJSON(),
        headers: route.request().headers(),
      };
      return route.fulfill({
        json: {
          local: { id: "local", name: "test", ok: true, omitted: [] },
          peers: [
            { id: "peer-1", name: "Laptop", ok: true, omitted: ["second"] },
            { id: "peer-2", name: "Studio", ok: false, error: "Machine is offline" },
          ],
        },
      });
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    const button = page.locator("[data-dashboard-sync='dashboard-home']");
    assert.equal(await button.textContent(), "Sync");
    await button.click();
    await page.locator("#toasts", { hasText: "Synced to 1 of 2 machines" }).waitFor();
    assert.equal(request.method, "POST");
    assert.equal(request.headers["x-orqella"], "1");
    assert.deepEqual(request.body, {});
    const toasts = await page.locator("#toasts").innerText();
    assert.match(toasts, /Studio: Machine is offline/);
    assert.match(toasts, /omitted missing modules: second/);
    assert.equal(await button.isEnabled(), true);
    assert.equal(await button.textContent(), "Sync");
    assert.deepEqual(errors, []);
  });
});

test("a failed dashboard create is retained and retried on reload", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    let failed = false;
    await page.route("**/api/v1/dashboards", route => {
      if (failed || route.request().method() !== "PUT") return route.fallback();
      failed = true;
      return route.fulfill({ status: 503, json: { error: "Temporary failure" } });
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    await page.fill("#newDashboardName", "Studio");
    await page.click("#createDashboard");
    await page.locator("#dashboardSync", { hasText: "Temporary failure" }).waitFor();
    assert.doesNotMatch(await page.locator("#toasts").innerText(), /Dashboard created/);
    await page.reload();
    await page.locator("[data-dashboard]", { hasText: "Studio" }).waitFor();
    const saved = await page.evaluate(async () => (await fetch("/api/v1/dashboards")).json());
    assert.equal(saved.dashboards.filter(d => d.name === "Studio").length, 1);
    assert.deepEqual(errors, []);
  });
});

test("pre-sync local dashboards merge into the daemon once", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("[data-dashboard]", { hasText: "Legacy" }).waitFor();
    const remote = await page.evaluate(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" }, cache: "no-store" });
      return response.json();
    });
    assert.ok(remote.dashboards.some((dashboard) => dashboard.name === "Legacy"));
    assert.equal(await page.evaluate(() => localStorage.getItem("orqella.dashboards.shared.v1")), "1");
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    localStorage: {
      "orqella.dashboards.v1": JSON.stringify({
        version: 1,
        dashboards: [
          { id: "dashboard-legacy", name: "Legacy", protected: false, defaultVisible: false, layout: {}, visible: { demo: true } },
        ],
      }),
    },
  });
});

test("dashboards stored by the daemon appear for a new client", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("[data-dashboard]", { hasText: "Team" }).waitFor();
    await page.locator("[data-dashboard]", { hasText: "Team" }).click();
    await page.waitForSelector("[data-overview-card='demo']");
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.dashboards.v1")));
    const team = stored.dashboards.find((dashboard) => dashboard.name === "Team");
    assert.ok(team);
    assert.ok(team.layout, "the new client should create a local default layout");
    assert.deepEqual(errors, []);
  }, {
    dashboards: [{ id: "dashboard-team", name: "Team", visible: { demo: true } }],
  });
});

test("settings build button opens the build view", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("#moduleIndexSettings summary");
    await page.click("#newModule");
    await page.waitForSelector("#buildPrompt");
    assert.deepEqual(errors, []);
  });
});

test("build view renders the prompt form", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt");
    await page.waitForSelector("#startBuild");
    assert.deepEqual(errors, []);
  });
});

test("dashboard edits preserve live card documents across reordering, folding and picker changes", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const body = page.frameLocator("[data-overview-frame='demo']").locator("body");
    await body.evaluate((node) => { node.dataset.unsaved = "draft"; });
    await page.locator("#overviewEditToggle").press("Enter");
    await page.keyboard.press("ArrowRight");
    await page.locator("[data-overview-resize='demo']").press("ArrowDown");
    await page.fill("#overviewEditColumns", "12");
    await page.keyboard.press("Enter");
    await page.click("#overviewEditReset");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector(".overview-grid[data-overview-columns='1']");
    await page.locator("[data-overview-card='demo'] .overview-drag-handle").press("ArrowDown");
    await page.uncheck("[data-overview-toggle='second']");
    assert.equal(await page.locator("[data-overview-frame='second']").count(), 0);
    await page.check("[data-overview-toggle='second']");
    await page.click("#overviewEditDone");
    assert.equal(await body.getAttribute("data-unsaved"), "draft");
    assert.equal(await page.locator("[data-overview-frame='demo']").getAttribute("tabindex"), null);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, { ...demoModule, id: "second", name: "Second" }] });
});

test("dashboard pointer resize preserves folded width, ignores taps and rolls back on Escape", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("#overviewEditToggle");
    await page.fill("#overviewEditColumns", "12");
    await page.keyboard.press("Enter");
    const handle = page.locator("[data-overview-resize='demo']");
    const size = () => page.evaluate(() =>
      JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards[0].layout.profiles.desktop.sizes);
    await handle.click();
    assert.deepEqual(await size(), {});
    const box = await handle.boundingBox();
    const drag = async () => {
      await page.mouse.move(box.x + 10, box.y + 10);
      await page.mouse.down();
      await page.mouse.move(box.x + 10, box.y + 115);
      await page.waitForSelector(".overview-resizing");
    };
    await drag();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await page.locator(".overview-resizing").count(), 0);
    assert.deepEqual(await handle.boundingBox(), box);
    assert.deepEqual(await size(), {});
    await drag();
    await page.mouse.up();
    assert.deepEqual(await size(), { demo: { width: demoModule.overview_width, height: demoModule.overview_height + 1 } });
    assert.deepEqual(errors, []);
  }, { viewport: { width: 720, height: 900 } });
});

test("dashboard touch gestures cancel cleanly, resize and reorder past the viewport edge", { skip: domSkip }, async (t) => {
  const modules = [demoModule, ...["second", "third", "fourth"].map((id) => ({ ...demoModule, id, name: id }))];
  await withPage(async (page, errors) => {
    if (page.context().browser().browserType().name() !== "chromium") return t.skip("requires Chromium touch input");
    const session = await page.context().newCDPSession(page);
    const touch = (type, x, y) => session.send("Input.dispatchTouchEvent", {
      type, touchPoints: x === undefined ? [] : [{ x, y }],
    });
    const mobile = () => page.evaluate(() =>
      JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards[0].layout.profiles.mobile);
    await page.locator("#overviewEditToggle").press("Enter");
    await page.evaluate(() => { document.getElementById("coreView").scrollTop = 0; });
    const resize = await page.locator("[data-overview-resize='demo']").boundingBox();
    for (const end of ["touchCancel", "touchEnd"]) {
      await touch("touchStart", resize.x + 15, resize.y + 15);
      await touch("touchMove", resize.x + 15, resize.y + 115);
      await page.waitForSelector(".overview-resizing");
      await touch(end);
      const height = end === "touchCancel" ? 2 : 3;
      assert.equal(await page.locator("[data-overview-card='demo'] [data-overview-size]").textContent(), `${height} rows`);
      assert.deepEqual((await mobile()).sizes, end === "touchCancel" ? {} : { demo: { height } });
    }
    const grip = await page.locator("[data-overview-card='demo'] .overview-drag-handle").boundingBox();
    await touch("touchStart", grip.x + 10, grip.y + 10);
    await touch("touchMove", grip.x + 10, 500);
    await page.waitForSelector(".overview-drop-line");
    await touch("touchCancel");
    assert.equal(await page.locator(".overview-drop-line, .overview-drag-clone").count(), 0);
    assert.deepEqual((await mobile()).order, []);
    await touch("touchStart", grip.x + 10, grip.y + 10);
    await touch("touchMove", grip.x + 10, 610);
    await page.waitForFunction(() => document.querySelector("[data-overview-card='fourth']").getBoundingClientRect().bottom < 610);
    await touch("touchEnd");
    assert.deepEqual((await mobile()).order, ["second", "third", "fourth", "demo"]);
    assert.deepEqual(errors, []);
  }, {
    modules, viewport: { width: 390, height: 620 },
    dashboards: [{ id: "dashboard-home", name: "Home", visible: Object.fromEntries(modules.map(({ id }) => [id, true])) }],
  });
});

test("dashboard drag coalesces pointer bursts and ignores another pointer's release", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("#overviewEditToggle");
    const result = await page.evaluate(async () => {
      const grip = document.querySelector(".overview-drag-handle");
      const { x, y } = grip.getBoundingClientRect();
      const targetX = document.querySelector("[data-overview-card='second']").getBoundingClientRect().left + 20;
      const send = (type, clientX, pointerId = 42) => grip.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId, isPrimary: pointerId === 42, clientX, clientY: y + 10,
      }));
      send("pointerdown", x + 10);
      let reads = 0;
      const rect = Element.prototype.getBoundingClientRect;
      try {
        Element.prototype.getBoundingClientRect = function () { reads++; return rect.call(this); };
        for (let i = 0; i < 60; i++) send("pointermove", targetX - 59 + i);
        send("pointerup", x, 43);
        await new Promise(requestAnimationFrame);
      } finally {
        Element.prototype.getBoundingClientRect = rect;
      }
      const swapping = document.querySelector(".overview-swap-target")?.dataset.overviewCard;
      send("pointercancel", targetX);
      // Release before the next paint: commit the final position, not the stale preview.
      send("pointerdown", x + 10);
      send("pointermove", x + 15);
      send("pointerup", targetX);
      return { reads, swapping };
    });
    assert.equal(result.swapping, "second");
    assert.ok(result.reads < 5, `unexpected repeated geometry reads: ${result.reads}`);
    assert.equal(await page.locator(".overview-drag-clone, .overview-drop-preview, .overview-swap-target").count(), 0);
    assert.deepEqual(await page.evaluate(() =>
      JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards[0].layout.profiles.desktop.order),
    ["second", "demo"]);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, { ...demoModule, id: "second", name: "Second" }] });
});

test("keyboard moves and resizes a desktop card without losing the focused grip", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("#overviewEditToggle").press("Enter");
    const move = "[data-overview-card='demo'] .overview-drag-handle";
    await page.waitForSelector(`${move}:focus`);
    assert.match(await page.locator("#overviewEditHint").textContent(), /arrow keys/i);
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator(`${move}:focus`).count(), 1);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("[data-overview-resize='demo']:focus").count(), 1);
    await page.keyboard.press("ArrowRight"); // Already against the right edge.
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.locator("[data-overview-resize='demo']:focus").count(), 1);
    const desktop = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards[0].layout.profiles.desktop);
    assert.deepEqual(desktop.positions.demo, { x: 2, y: 0 });
    assert.deepEqual(desktop.positions.second, { x: 0, y: 0 });
    assert.deepEqual(desktop.order, ["second", "demo"]);
    assert.deepEqual(desktop.sizes.demo, { width: 1, height: 3 });
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, { ...demoModule, id: "second", name: "Second" }] });
});

test("keyboard height changes preserve authored width on a folded grid", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("#overviewEditToggle").press("Enter");
    await page.fill("#overviewEditColumns", "12");
    await page.keyboard.press("Enter");
    const columns = Number(await page.locator(".overview-grid").getAttribute("data-overview-columns"));
    assert.ok(columns > 0 && columns < 12);
    await page.locator("[data-overview-resize='demo']").press("ArrowDown");
    const size = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards[0].layout.profiles.desktop.sizes.demo);
    assert.deepEqual(size, { width: demoModule.overview_width, height: demoModule.overview_height + 1 });
    assert.deepEqual(errors, []);
  }, { viewport: { width: 720, height: 900 } });
});

test("keyboard edits the mobile order and height independently of desktop", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("#overviewEditToggle").press("Enter");
    await page.waitForSelector("[data-overview-card='demo'] .overview-drag-handle:focus");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowUp");
    assert.equal(await page.locator("[data-overview-resize='demo']:focus").count(), 1);
    const profiles = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("orqella.dashboards.v1")).dashboards[0].layout.profiles);
    assert.deepEqual(profiles.mobile.order, ["second", "demo"]);
    assert.deepEqual(profiles.mobile.sizes.demo, { height: 1 });
    assert.deepEqual(profiles.desktop.order, []);
    assert.deepEqual(profiles.desktop.sizes, {});
    assert.deepEqual(errors, []);
  }, {
    modules: [demoModule, { ...demoModule, id: "second", name: "Second" }],
    viewport: { width: 600, height: 900 },
  });
});

test("keyboard reorders focused page buttons in the rail and mobile menu only while editing", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#overviewEditToggle");
    const rail = "#moduleNav [data-page-key='demo-page']";
    await page.locator(rail).press("Shift+ArrowUp");
    assert.equal(await page.locator("#moduleNav [data-page-key]").first().getAttribute("data-page-key"), "dashboard:dashboard-home");
    await page.locator("#overviewEditToggle").press("Enter");
    assert.match(await page.locator("#overviewEditHint").textContent(), /Shift\+Up\/Down/);
    await page.locator(rail).press("Shift+ArrowUp");
    assert.equal(await page.locator(`${rail}:focus`).count(), 1);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.page.order"))),
      ["demo-page", "dashboard:dashboard-home"]);
    await page.setViewportSize({ width: 600, height: 900 });
    await page.locator("#mobileMenuButton").press("Enter");
    const mobile = "#mobileMenu [data-page-key='demo-page']";
    await page.locator(mobile).press("Shift+ArrowDown");
    assert.equal(await page.locator(`${mobile}:focus`).count(), 1);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.page.order"))),
      ["dashboard:dashboard-home", "demo-page"]);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage] });
});

test("overview edit mode toggles with a rendered card", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    await page.click("#overviewEditToggle");
    await page.waitForSelector(".overview-editbar");
    await page.click("#overviewEditDone");
    await page.waitForSelector("#overviewEditToggle");
    assert.deepEqual(errors, []);
  });
});

test("overview edit toggle sits below the cards at the left", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    const placement = await page.evaluate(() => {
      const stack = document.querySelector(".overview-stack");
      const grid = document.querySelector(".overview-grid");
      const toolbar = document.querySelector(".overview-toolbar");
      const button = document.querySelector("#overviewEditToggle");
      return {
        afterGrid: Boolean(grid.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING),
        belowGrid: button.getBoundingClientRect().top >= grid.getBoundingClientRect().bottom,
        alignedLeft: Math.abs(button.getBoundingClientRect().left - stack.getBoundingClientRect().left) < 1,
      };
    });
    assert.ok(placement.afterGrid, "Edit control should follow the overview grid");
    assert.ok(placement.belowGrid, "Edit button should sit below the cards");
    assert.ok(placement.alignedLeft, "Edit button should align to the left edge");
    assert.deepEqual(errors, []);
  });
});

test("overview grid uses the full content width on wide screens", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    const metrics = await page.evaluate(() => {
      const stack = document.querySelector(".overview-stack");
      const grid = document.querySelector(".overview-grid");
      return {
        stack: stack.getBoundingClientRect().width,
        grid: grid.getBoundingClientRect().width,
        columns: Number(grid.dataset.overviewColumns),
      };
    });
    assert.ok(metrics.stack > 1100, `dashboard should not be capped at 1100px, got ${metrics.stack}`);
    assert.ok(Math.abs(metrics.grid - metrics.stack) < 1, `grid ${metrics.grid} should fill stack ${metrics.stack}`);
    assert.equal(metrics.columns, 4);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 1920, height: 1080 } });
});

test("desktop and mobile card orders render independently", { skip: domSkip }, async () => {
  const second = { ...demoModule, id: "second", name: "Second" };
  const layout = {
    profiles: {
      desktop: {
        columns: 4,
        order: ["demo", "second"],
        sizes: {},
        positions: {},
        fullWidth: [],
      },
      mobile: { order: ["second", "demo"], sizes: {} },
    },
  };
  await withPage(async (page, errors) => {
    const order = () => page.evaluate(() =>
      [...document.querySelectorAll("[data-overview-card]")].map((card) => card.dataset.overviewCard));
    await page.waitForSelector("[data-overview-card='demo']");
    await page.waitForSelector("[data-overview-card='second']");
    assert.deepEqual(await order(), ["demo", "second"]);
    await page.setViewportSize({ width: 600, height: 900 });
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-overview-card]")].map((card) => card.dataset.overviewCard);
      return cards.join(",") === "second,demo";
    });
    assert.deepEqual(await order(), ["second", "demo"]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll("[data-overview-card]")].map((card) => card.dataset.overviewCard);
      return cards.join(",") === "demo,second";
    });
    assert.deepEqual(await order(), ["demo", "second"]);
    assert.deepEqual(errors, []);
  }, {
    modules: [demoModule, second],
    localStorage: {
      "orqella.dashboards.v1": JSON.stringify({
        version: 1,
        dashboards: [{
          id: "dashboard-home",
          name: "Home",
          protected: false,
          defaultVisible: false,
          layout,
          visible: { demo: true, second: true },
        }],
      }),
    },
  });
});

test("the seeded default dashboard auto-shows overview cards", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-dashboard='dashboard-default']");
    await page.waitForSelector("[data-overview-card='demo']");
    await page.click("#overviewEditToggle");
    await page.waitForSelector("[data-overview-toggle='demo']");
    await page.uncheck("[data-overview-toggle='demo']");
    await page.waitForFunction(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" }, cache: "no-store" });
      const data = await response.json();
      return data.dashboards?.some((dashboard) =>
        dashboard.id === "dashboard-default" && dashboard.visible?.demo === false
      );
    });
    assert.equal(await page.locator("[data-overview-card='demo']").count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboards: [{ id: "dashboard-default", name: "Dashboard", visible: {} }] });
});

test("overview visibility is saved to the daemon", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    await page.click("#overviewEditToggle");
    await page.waitForSelector("[data-overview-toggle='demo']");
    await page.uncheck("[data-overview-toggle='demo']");
    await page.waitForFunction(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" }, cache: "no-store" });
      const data = await response.json();
      return data.dashboards?.some((dashboard) =>
        dashboard.id === "dashboard-home" && dashboard.visible?.demo === false
      );
    });
    assert.equal(await page.locator("[data-overview-card='demo']").count(), 0);
    assert.deepEqual(errors, []);
  });
});

test("narrow windows fold grid columns without horizontal overflow", { skip: domSkip }, async () => {
  const second = { ...demoModule, id: "second", name: "Second" };
  const layout = {
    profiles: {
      desktop: {
        columns: 12,
        order: ["demo", "second"],
        sizes: {},
        positions: { demo: { x: 0, y: 0 }, second: { x: 10, y: 0 } },
        fullWidth: [],
      },
      mobile: { order: ["demo", "second"], sizes: {} },
    },
  };
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='second']");
    const gridMetrics = () => page.evaluate(() => {
      const grid = document.querySelector(".overview-grid");
      return {
        columns: Number(grid.dataset.overviewColumns),
        client: grid.clientWidth,
        scroll: grid.scrollWidth,
      };
    });
    assert.equal((await gridMetrics()).columns, 12);
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.waitForFunction(() => Number(document.querySelector(".overview-grid")?.dataset.overviewColumns) === 6);
    const narrow = await gridMetrics();
    assert.ok(narrow.scroll <= narrow.client + 1, `grid overflowed: ${narrow.scroll} > ${narrow.client}`);
    await page.setViewportSize({ width: 600, height: 900 });
    await page.waitForFunction(() => Number(document.querySelector(".overview-grid")?.dataset.overviewColumns) === 1);
    const phone = await gridMetrics();
    assert.ok(phone.scroll <= phone.client + 1, `phone grid overflowed: ${phone.scroll} > ${phone.client}`);
    assert.deepEqual(errors, []);
  }, {
    modules: [demoModule, second],
    localStorage: {
      "orqella.dashboards.v1": JSON.stringify({
        version: 1,
        dashboards: [{
          id: "dashboard-home",
          name: "Home",
          protected: false,
          defaultVisible: false,
          layout,
          visible: { demo: true, second: true },
        }],
      }),
    },
    viewport: { width: 1920, height: 1080 },
  });
});

test("native pull-to-refresh reports the shell scroll and blocks overlays", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='demo']");
    await page.waitForFunction(() =>
      window.__orqellaPullStates?.some((state) => state.refreshable && state.atTop)
    );
    await page.evaluate(() => {
      const core = document.getElementById("coreView");
      const spacer = document.createElement("div");
      spacer.style.height = "1600px";
      core.append(spacer);
      core.scrollTop = 400;
    });
    await page.waitForFunction(() =>
      window.__orqellaPullStates?.some((state) => state.refreshable && !state.atTop)
    );
    await page.evaluate(() => { document.getElementById("coreView").scrollTop = 0; });
    await page.waitForFunction(() => {
      const state = window.__orqellaPullStates?.at(-1);
      return state?.refreshable === true && state.atTop === true;
    });
    await page.evaluate(() => { document.getElementById("permissionModal").hidden = false; });
    await page.waitForFunction(() =>
      window.__orqellaPullStates?.at(-1)?.refreshable === false
    );
    await page.evaluate(() => { document.getElementById("permissionModal").hidden = true; });
    await page.waitForFunction(() => {
      const state = window.__orqellaPullStates?.at(-1);
      return state?.refreshable === true && state.atTop === true;
    });
    // A module page is refreshable too: the module host replaces the core view
    // and the frame reports its own scroll position.
    await page.evaluate(() => {
      document.getElementById("coreView").hidden = true;
      document.getElementById("moduleHost").hidden = false;
    });
    await page.waitForFunction(() => {
      const state = window.__orqellaPullStates?.at(-1);
      return state?.refreshable === true && state.atTop === true;
    });
    await page.evaluate(() => {
      document.getElementById("moduleHost").hidden = true;
      document.getElementById("coreView").hidden = false;
    });
    await page.waitForFunction(() => window.__orqellaPullStates?.at(-1)?.refreshable === true);
    assert.deepEqual(errors, []);
  }, { nativeBridge: true, viewport: { width: 390, height: 844 } });
});

test("dragging on desktop leaves the mobile order untouched", { skip: domSkip }, async () => {
  const second = { ...demoModule, id: "second", name: "Second" };
  const layout = {
    profiles: {
      desktop: {
        columns: 4,
        order: ["demo", "second"],
        sizes: {},
        positions: { demo: { x: 0, y: 0 }, second: { x: 2, y: 0 } },
        fullWidth: [],
      },
      mobile: { order: ["second", "demo"], sizes: {} },
    },
  };
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='second']");
    await page.click("#overviewEditToggle");
    await page.waitForSelector(".overview-editbar");
    const head = await page.locator("[data-overview-card='demo'] .overview-card-head").boundingBox();
    const target = await page.locator("[data-overview-card='second']").boundingBox();
    assert.ok(head && target);
    await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + head.width / 2 + 8, head.y + head.height / 2, { steps: 2 });
    await page.mouse.move(target.x + 20, target.y + 20, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.dashboards.v1")));
    const overview = stored.dashboards.find((dashboard) => dashboard.id === "dashboard-home");
    assert.deepEqual(overview.layout.profiles.mobile.order, ["second", "demo"]);
    assert.notDeepEqual(overview.layout.profiles.desktop.positions, {
      demo: { x: 0, y: 0 },
      second: { x: 2, y: 0 },
    });
    await page.setViewportSize({ width: 600, height: 900 });
    await page.waitForFunction(() =>
      [...document.querySelectorAll("[data-overview-card]")]
        .map((card) => card.dataset.overviewCard)
        .join(",") === "second,demo",
    );
    assert.deepEqual(errors, []);
  }, {
    modules: [demoModule, second],
    localStorage: {
      "orqella.dashboards.v1": JSON.stringify({
        version: 1,
        dashboards: [{
          id: "dashboard-home",
          name: "Home",
          protected: false,
          defaultVisible: false,
          layout,
          visible: { demo: true, second: true },
        }],
      }),
    },
    viewport: { width: 1600, height: 1000 },
  });
});

test("swap preview stays stable while the pointer remains over the same card", { skip: domSkip }, async () => {
  const second = { ...demoModule, id: "second", name: "Second" };
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='second']");
    await page.click("#overviewEditToggle");
    await page.waitForSelector(".overview-editbar");
    const head = await page.locator("[data-overview-card='demo'] .overview-card-head").boundingBox();
    const target = await page.locator("[data-overview-card='second']").boundingBox();
    assert.ok(head && target);
    await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await page.waitForFunction(() =>
      document.querySelector("[data-overview-card='second']")?.classList.contains("overview-swap-target"),
    );
    await page.evaluate(() => {
      window.__swapMutations = 0;
      const card = document.querySelector("[data-overview-card='second']");
      window.__swapObserver = new MutationObserver((records) => {
        window.__swapMutations += records.length;
      });
      window.__swapObserver.observe(card, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    });
    const centerX = target.x + target.width / 2;
    const centerY = target.y + target.height / 2;
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, -1]]) {
      await page.mouse.move(centerX + dx, centerY + dy);
    }
    await page.waitForTimeout(120);
    const mutations = await page.evaluate(() => {
      window.__swapObserver?.disconnect();
      return window.__swapMutations;
    });
    await page.mouse.up();
    assert.equal(mutations, 0, "the swap preview should not reset on every pointermove");
    assert.deepEqual(errors, []);
  }, {
    modules: [demoModule, second],
    viewport: { width: 1600, height: 1000 },
  });
});

test("dragging a folded grid writes back into the authored columns", { skip: domSkip }, async () => {
  const second = { ...demoModule, id: "second", name: "Second" };
  const layout = {
    profiles: {
      desktop: {
        columns: 12,
        order: ["demo", "second"],
        sizes: { demo: { width: 6, height: 3 }, second: { width: 6, height: 3 } },
        positions: { demo: { x: 0, y: 0 }, second: { x: 6, y: 0 } },
        fullWidth: [],
      },
      mobile: { order: ["demo", "second"], sizes: {} },
    },
  };
  await withPage(async (page, errors) => {
    await page.waitForSelector("[data-overview-card='second']");
    assert.equal(await page.evaluate(() => Number(document.querySelector(".overview-grid").dataset.overviewColumns)), 6);
    await page.click("#overviewEditToggle");
    await page.waitForSelector(".overview-editbar");
    const head = await page.locator("[data-overview-card='demo'] .overview-card-head").boundingBox();
    const target = await page.locator("[data-overview-card='second']").boundingBox();
    assert.ok(head && target);
    await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
    await page.mouse.down();
    await page.mouse.move(head.x + head.width / 2 + 8, head.y + head.height / 2, { steps: 2 });
    await page.mouse.move(target.x + target.width / 2, target.y + 20, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("orqella.dashboards.v1")));
    const desktop = stored.dashboards.find((dashboard) => dashboard.id === "dashboard-home").layout.profiles.desktop;
    for (const id of ["demo", "second"]) {
      const placement = desktop.positions[id];
      const width = desktop.sizes[id]?.width || 12;
      assert.ok(placement.x >= 0 && placement.x + width <= desktop.columns, `${id} overflows: ${JSON.stringify(placement)}`);
    }
    const [a, b] = [desktop.positions.demo, desktop.positions.second];
    assert.ok(a.x !== b.x || a.y !== b.y, "cards should not overlap after the folded drag");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.waitForFunction(() => Number(document.querySelector(".overview-grid")?.dataset.overviewColumns) === 12);
    assert.deepEqual(errors, []);
  }, {
    modules: [demoModule, second],
    localStorage: {
      "orqella.dashboards.v1": JSON.stringify({
        version: 1,
        dashboards: [{
          id: "dashboard-home",
          name: "Home",
          protected: false,
          defaultVisible: false,
          layout,
          visible: { demo: true, second: true },
        }],
      }),
    },
    viewport: { width: 1000, height: 900 },
  });
});

test("a new client adopts the daemon dashboard layout", { skip: domSkip }, async () => {
  const second = { ...demoModule, id: "second", name: "Second" };
  const server = staticServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();
  let store = {
    version: 3,
    revision: 1,
    initialized: true,
    dashboards: [{
      id: "dashboard-home",
      name: "Home",
      visible: { demo: true, second: true },
    }],
    layouts: {},
    layoutsInitialized: true,
  };
  const routeApi = async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/info") return route.fulfill({ json: info(origin) });
    if (path === "/api/v1/modules") return route.fulfill({ json: [demoModule, second] });
    if (path === "/api/v1/nodes") {
      return route.fulfill({ json: [{ id: "local", name: "test", online: true, local: true, latency_ms: 0 }] });
    }
    if (path === "/api/v1/nodes/local/modules") {
      return route.fulfill({ json: [demoModule, second] });
    }
    if (path === "/api/v1/peers") return route.fulfill({ json: [] });
    const layoutRoute = path.match(/^\/api\/v1\/dashboards\/([^/]+)\/layout\/(desktop|mobile)$/);
    if (layoutRoute && route.request().method() === "PUT") {
      const [, id, profile] = layoutRoute;
      const body = route.request().postDataJSON();
      store = {
        ...store,
        revision: store.revision + 1,
        initialized: true,
        layoutsInitialized: true,
        layouts: {
          ...store.layouts,
          [id]: { ...(store.layouts[id] || {}), [profile]: body?.layout },
        },
      };
      return route.fulfill({ json: store });
    }
    if (path === "/api/v1/dashboards") {
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        store = {
          ...store,
          revision: store.revision + 1,
          initialized: true,
          dashboards: Array.isArray(body?.dashboards) ? body.dashboards : [],
        };
      }
      return route.fulfill({ json: store });
    }
    return route.fulfill({ json: {} });
  };
  try {
    const contextA = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const pageA = await contextA.newPage();
    await pageA.route("**/api/v1/**", routeApi);
    await pageA.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await pageA.click("[data-dashboard='dashboard-home']");
    await pageA.waitForSelector("[data-overview-card='second']");
    await pageA.click("#overviewEditToggle");
    await pageA.waitForSelector(".overview-editbar");
    const head = await pageA.locator("[data-overview-card='demo'] .overview-card-head").boundingBox();
    const target = await pageA.locator("[data-overview-card='second']").boundingBox();
    assert.ok(head && target);
    await pageA.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
    await pageA.mouse.down();
    await pageA.mouse.move(head.x + head.width / 2 + 8, head.y + head.height / 2, { steps: 2 });
    await pageA.mouse.move(target.x + 20, target.y + 20, { steps: 12 });
    await pageA.mouse.up();
    await pageA.waitForFunction(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" }, cache: "no-store" });
      const data = await response.json();
      return Boolean(data.layouts?.["dashboard-home"]?.desktop?.positions);
    });
    const snapshot = await pageA.evaluate(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" }, cache: "no-store" });
      return response.json();
    });
    const desktop = snapshot.layouts["dashboard-home"].desktop;
    assert.equal(desktop.order.length, 2);
    await contextA.close();

    const contextB = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const pageB = await contextB.newPage();
    await pageB.route("**/api/v1/**", routeApi);
    await pageB.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await pageB.click("[data-dashboard='dashboard-home']");
    await pageB.waitForSelector("[data-overview-card='second']");
    const order = await pageB.evaluate(() =>
      [...document.querySelectorAll("[data-overview-card]")].map((card) => card.dataset.overviewCard));
    const local = await pageB.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem("orqella.dashboards.v1"));
      return stored.dashboards.find((dashboard) => dashboard.id === "dashboard-home").layout.profiles.desktop;
    });
    assert.deepEqual(order, desktop.order);
    assert.deepEqual(local.positions, desktop.positions);
    await contextB.close();
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("inline module assets overlap, share pending reads and retain script order", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    const result = await page.evaluate(async () => {
      const id = "demo-page";
      window.__ORQELLA_MODULE_ORIGINS = { [id]: "https://demo.example.test" };
      const requested = [];
      const original = window.fetch;
      let finishFirst;
      const first = new Promise(resolve => { finishFirst = resolve; });
      const html = '<script src="a.js"></script><script src="b.js"></script><script src="a.js"></script>';
      window.fetch = async (url, options) => {
        if (!String(url).startsWith("/m/demo-page/")) return original(url, options);
        if (url.endsWith("/")) return new Response(html, { headers: { "Content-Type": "text/html" } });
        requested.push(url);
        if (url.endsWith("a.js")) await first;
        else finishFirst();
        return new Response(url.endsWith("a.js") ? "first()" : "second()");
      };
      const channel = new MessageChannel();
      const response = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("asset requests did not overlap")), 3000);
        channel.port1.onmessage = event => {
          clearTimeout(timer);
          resolve(event.data);
        };
      });
      const target = { id, surface: "page", nonce: "test" };
      try {
        OrqellaFrames.handleModuleBootstrap(target, { ...target, module: id, inline: true }, channel.port2);
        const bundle = await response;
        const scripts = new DOMParser().parseFromString(bundle.html, "text/html").scripts;
        return { requested, scripts: Array.from(scripts, element => element.textContent) };
      } finally {
        window.fetch = original;
        channel.port1.close();
      }
    });
    assert.deepEqual(result.requested, ["/m/demo-page/a.js", "/m/demo-page/b.js"]);
    assert.deepEqual(result.scripts, ["first()", "second()", "first()"]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("module page requests survive a late iframe load event", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("iframe[data-overview-frame]");
    // Some WebViews fire the iframe load event after the page has announced
    // frame-ready. Reproduce that ordering and make sure the page's first
    // request is still accepted instead of leaving it on its boot screen.
    await page.evaluate(() => {
      window.addEventListener("message", (event) => {
        if (event.data?.type !== "orqella:frame-ready") return;
        const frame = document.getElementById("moduleFrame");
        if (event.source === frame.contentWindow) frame.dispatchEvent(new Event("load"));
      });
    });
    const frameReady = page.waitForEvent("framenavigated", {
      predicate: (candidate) => {
        try {
          return new URL(candidate.url()).pathname === "/m/demo-page/";
        } catch {
          return false;
        }
      },
      timeout: 5000,
    });
    await page.click("[data-module='demo-page']");
    const frame = await frameReady;
    assert.ok(frame, "module page frame should exist");
    await frame.waitForFunction(() => document.getElementById("status")?.textContent === "Page ready", null, { timeout: 5000 });
    assert.equal(await page.locator("#coreView iframe").count(), 0, "leaving a dashboard must retire hidden cards");
    const src = await page.getAttribute("#moduleFrame", "src");
    await page.click("[data-module='demo-page']");
    assert.equal(await page.getAttribute("#moduleFrame", "src"), src);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage] });
});

test("module external links open through the shell", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      window.__externalOpens = [];
      window.open = (url, target, features) => {
        window.__externalOpens.push({ url, target, features });
        return null;
      };
    });
    await page.click("[data-module='demo-links']");
    const frame = page.frameLocator("#moduleFrame");
    await frame.locator("#status", { hasText: "ready" }).waitFor({ timeout: 5000 });
    await frame.locator("#ext").click();
    await page.waitForFunction(() => window.__externalOpens?.length > 0, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__externalOpens[0]), {
      url: "https://example.com/article",
      target: "_blank",
      features: "noopener",
    });
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoLinks] });
});

test("desktop module links reach the navigation policy even with popups blocked", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      document.documentElement.dataset.orqellaShell = "desktop";
      window.open = () => { throw new Error("unexpected desktop popup"); };
    });
    await page.click("[data-module='demo-links']");
    const frame = page.frameLocator("#moduleFrame");
    await frame.locator("#status", { hasText: "ready" }).waitFor({ timeout: 5000 });
    const shellUrl = page.url();
    const url = "https://news.ycombinator.com/item?id=123&source=feed";
    // Stand in for Tauri intercepting the navigation before it commits.
    await page.route("https://news.ycombinator.com/**", route => route.fulfill({ status: 204 }));
    const link = frame.locator("#ext");
    await link.evaluate((anchor, href) => { anchor.href = href; }, url);
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url() === url, { timeout: 5000 }),
      link.click({ noWaitAfter: true }),
    ]);
    const request = response.request();
    assert.ok(request.isNavigationRequest());
    assert.equal(request.frame(), page.mainFrame());
    assert.equal(page.url(), shellUrl);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoLinks] });
});

test("a late native app resolution cannot replace the newly selected module", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      window.__ORQELLA_APP_ORIGIN_RESOLVER = () => new Promise(resolve => { window.finishOrigin = resolve; });
    });
    await page.click("[data-module='demo-launcher']");
    await page.waitForFunction(() => Boolean(window.finishOrigin));
    await page.click("[data-module='demo-page']");
    await page.evaluate(() => window.finishOrigin("http://demo.orqella.localhost/"));
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.equal(await page.isVisible("#appSurface"), false);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher, demoPage] });
});

test("returning to a launcher module reloads its page", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const loads = [];
    page.on("request", (request) => {
      if (request.resourceType() === "document" && new URL(request.url()).pathname === "/m/demo-launcher/") {
        loads.push(request.url());
      }
    });
    await page.click("[data-module='demo-launcher']");
    await page.waitForFunction(() => document.getElementById("appSurface").hidden === false, null, { timeout: 5000 });
    await page.click("[data-view='home']");
    await page.waitForTimeout(200);
    await page.click("[data-module='demo-launcher']");
    await page.waitForFunction(() => document.getElementById("appSurface").hidden === false, null, { timeout: 5000 });
    assert.ok(loads.length >= 2, `launcher page should reload, saw ${loads.length} load(s)`);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher] });
});

test("leaving an app unloads its hidden frame", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-module='demo-launcher']");
    await page.waitForFunction(() => {
      const frame = document.getElementById("appFrame");
      return document.getElementById("appSurface").hidden === false && frame?.src && !frame.src.endsWith("about:blank");
    }, null, { timeout: 5000 });
    const loadedSrc = await page.evaluate(() => document.getElementById("appFrame").src);
    const openState = await page.evaluate(() => ({
      moduleSrc: document.getElementById("moduleFrame").src,
      appSrc: document.getElementById("appFrame").src,
    }));
    assert.match(openState.moduleSrc, /about:blank$/, `module page should be unloaded behind the app, still at ${openState.moduleSrc}`);
    await page.click("[data-view='home']");
    await page.waitForTimeout(250);
    const state = await page.evaluate(() => ({
      hidden: document.getElementById("appSurface").hidden,
      src: document.getElementById("appFrame").src,
      moduleSrc: document.getElementById("moduleFrame").src,
    }));
    assert.equal(state.hidden, true, "app surface should be hidden");
    assert.match(state.src, /about:blank$/, `hidden app frame should be unloaded, still at ${state.src} (was ${loadedSrc})`);
    assert.match(state.moduleSrc, /about:blank$/, `hidden module frame should be unloaded, still at ${state.moduleSrc}`);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher] });
});
