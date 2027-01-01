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
    if (req.headers.host?.startsWith("demo.orqella.localhost:")) {
      if (req.url.startsWith("/?__orqella_access=")) return res.writeHead(303, { location: "/start" }).end();
      return res.writeHead(200, { "content-type": "text/html" }).end(path === "/start"
        ? '<a href="/inner">Details</a>' : "<p>Inner page</p>");
    }
    if (path === "/__orqella/session") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ privileged: true }));
      return;
    }
    if (path === "/__surface/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><title>Surface Host recovery fixture</title>");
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
    } else if (path === "/m/demo-links/" || path === "/n/peer/m/demo-links/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><script src="/sdk/orqella.js"></script></head><body><p id="status">boot</p><a id="ext" href="https://example.com/article" target="_blank" rel="noopener noreferrer">external</a><script>
window.addEventListener("message", event => {
  if (event.data?.type === "orqella:init") window.initKeys = Object.keys(event.data);
});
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
  platform: { features: ["dashboards.sync.checked", "dashboards.sync.retry", "dashboards.initial-layouts", "config.agent.checked", "config.theme.checked", "apps.access", "apps.handoff", "updates.reviewed", "targets.wake.verified", "pairing.disconnect"] },
  onboarding: { completed: true },
  themes: [{ id: "nocturne", name: "Nocturne", color_scheme: "dark", custom: false, description: "" }],
  theme_revision: "initial",
  theme_path: "/tmp/theme.css",
  config: {
    machine_id: "fixture",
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
    agent: { revision: "v1", preset: "opencode", command: "opencode", args: [], env: {}, timeout_secs: 0, viewer: {}, resolved_viewer: {} },
    agent_presets: [],
  },
});

const demoModule = {
  id: "demo",
  permission_revision: "a".repeat(64),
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
  permissions: ["app.open"],
  granted_permissions: ["app.open"],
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
  manualServe = false,
  dashboards = null,
  dashboardHome = true,
  layouts = {},
  unowned = false,
  localStorage: localStorageSeed = null,
  modules = [demoModule],
  modulesByNode = null,
  pins = {},
  nativeBridge = false,
  nodes = null,
  visualViewport = false,
  viewport = null,
  viewRecovery = false,
  infoFeatures = [],
  remembered = false,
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
      window.OrqellaClient = {
        version: 1, client: "android",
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
  if (remembered) {
    await page.addInitScript(() => {
      const calls = [];
      const signals = {};
      const mock = window.__rememberedMock = {
        calls, signals,
        availability: async () => ({ available: true, reason: "ready" }),
        list: async () => [],
        status: async action => ({ action, module: "demo-page", label: "Demo page", phase: "remembered",
          localPurgeComplete: false, hubRevokeComplete: false }),
        review: async input => ({ action: "11111111-1111-4111-8111-111111111111", module: input.module,
          resourceName: "Demo page resource", permissions: ["storage"], expiresInSecs: 120 }),
        confirm: async action => ({ action, phase: "remembered" }),
        reconcile: async action => ({ action, phase: "remembered" }),
        cancel: async action => ({ action, canceled: true }),
        open: async () => ({ state: "not_remembered", action: null }),
        forget: async action => ({ action, phase: "forgotten", localPurgeComplete: true, hubRevokeComplete: true }),
        retry: async action => ({ action, phase: "forgotten", localPurgeComplete: true, hubRevokeComplete: true }),
      };
      window.OrqellaClient = {
        version: 1, client: "desktop", rememberedModuleViews: true,
        rememberedModuleAvailability(signal) {
          calls.push({ method: "availability" });
          signals.availability = signal;
          return mock.availability(signal);
        },
        listRememberedModules(signal) {
          calls.push({ method: "list" });
          signals.list = signal;
          return mock.list(signal);
        },
        statusRememberedModule(action, signal) {
          calls.push({ method: "status", action });
          signals.status = signal;
          return mock.status(action, signal);
        },
        reviewRememberedModule(input, signal) {
          calls.push({ method: "review", input: { ...input } });
          signals.review = signal;
          return mock.review(input, signal);
        },
        confirmRememberedModule(action, signal) {
          calls.push({ method: "confirm", action });
          signals.confirm = signal;
          return mock.confirm(action, signal);
        },
        reconcileRememberedModule(action, signal) {
          calls.push({ method: "reconcile", action });
          signals.reconcile = signal;
          return mock.reconcile(action, signal);
        },
        cancelRememberedModule(action, signal) {
          calls.push({ method: "cancel", action });
          signals.cancel = signal;
          return mock.cancel(action, signal);
        },
        openRememberedModule(input, signal) {
          calls.push({ method: "open", input: { ...input } });
          signals.open = signal;
          return mock.open(input, signal);
        },
        forgetRememberedModule(action, signal) {
          calls.push({ method: "forget", action });
          signals.forget = signal;
          return mock.forget(action, signal);
        },
        retryRememberedModuleForget(action, signal) {
          calls.push({ method: "retry", action });
          signals.retry = signal;
          return mock.retry(action, signal);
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
        layouts,
        layoutRevisions: {},
        layoutsInitialized: Object.keys(layouts).length > 0,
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
    }, unowned ? localStorageSeed : { "orqella.storage.owner.v1": "fixture", ...localStorageSeed });
  }
  const initialDashboardId = dashboardHome && seedDashboards?.length
    ? seedDashboards[0].id
    : null;
  if (initialDashboardId) {
    await page.addInitScript((id) => {
      try {
        localStorage.setItem("orqella.preferences.v1:io.orqella.shell:official:fixture::orqella.view.v1", JSON.stringify({
          view: `dashboard:${id}`,
          modulePath: "",
        }));
      } catch {}
    }, initialDashboardId);
  }
  let linkConnected = false;
  const pinsStore = { ...pins };
  let pinRevision = crypto.randomUUID();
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
      for (const feature of infoFeatures) data.platform.features.push(feature);
      if (viewRecovery) data.platform.features.push("modules.recovery.v1");
      if (manualServe) data.config.tailnet = { enabled: true, auto_serve: false };
      if (themeCatalog.includes(generatedTheme)) {
        data.config.theme = generatedTheme.id;
        data.theme_revision = "generated";
      }
      if (firstRun) {
        data.onboarding.completed = false;
        data.config.agent = { revision: "v1", preset: "custom", command: "", args: [] };
        data.config.agent_presets = [
          { id: "opencode", name: "OpenCode", command: "opencode", args: ["run"], detected: false },
          { id: "codex", name: "Codex CLI", command: "/tools/codex", args: ["exec"], detected: true },
          { id: "claude", name: "Claude Code", command: "claude", args: [], detected: false },
        ];
        data.config.tailnet = { enabled: false };
      }
      return route.fulfill({ json: { ...data, themes: themeCatalog } });
    }
    if (path === "/api/v1/apps/access") {
      const { host, handoff } = route.request().postDataJSON();
      return route.fulfill({ json: { code: "a".repeat(32), origin: `http://${host}`, handoff_id: handoff ? "b".repeat(32) : null } });
    }
    if (path === "/api/v1/apps/handoff") {
      return route.fulfill({ json: { delivered: route.request().postDataJSON().handoff_id === "b".repeat(32) } });
    }
    if (path === "/api/v1/onboarding/complete") {
      firstRun = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/v1/ecosystem/pins" || path === "/api/v1/ecosystem/pins/checked") {
      const conflicts = [];
      if (route.request().method() === "PUT") {
        const body = route.request().postDataJSON();
        for (const [key, value] of Object.entries(body.changes)) {
          if (body.expected[key] !== pinRevision) {
            if ((value !== null) !== Object.hasOwn(pinsStore, key)) conflicts.push(key);
            continue;
          }
          if (value === null) delete pinsStore[key];
          else pinsStore[key] = value;
        }
        if (!conflicts.length) pinRevision = crypto.randomUUID();
      }
      return route.fulfill({ json: { pins: pinsStore, patch: true, revision: pinRevision, conflicts } });
    }
    if (path === "/api/v1/modules") return route.fulfill({ json: modules });
    if (path === "/api/v1/views/recovery") return route.fulfill({ json: { owner: "a".repeat(64) } });
    if (path === "/api/v1/nodes") return route.fulfill({ json: nodeList });
    if (path.endsWith("/probe")) return route.fulfill({ json: nodeList });
    if (path.endsWith("/wake")) return; // Stalled until the user cancels or the test supplies a receipt.
    if (path.startsWith("/api/v1/nodes/") && path.endsWith("/modules")) {
      const nodeId = decodeURIComponent(path.split("/")[4] || "");
      const inventory = modulesByNode?.[nodeId] ?? modules;
      return route.fulfill({
        json: nodeId === "local" ? inventory : inventory.map(item => ({ ...item, remote_node: nodeId })),
      });
    }
    if (path === "/api/v1/peers") return route.fulfill({ json: [] });
    if (path === "/api/v1/module-index" || path === "/api/v1/nodes/local/module-index") {
      return route.fulfill({ json: demoIndex });
    }
    if (path === "/api/v1/modules/demo-links") {
      const manifest = modules.find(module => module.id === "demo-links");
      return route.fulfill({ json: { manifest, enabled: manifest.enabled, granted_permissions: manifest.granted_permissions } });
    }
    if (path === "/api/v1/nodes/local/modules/demo-page/rpc" || path === "/api/v1/nodes/local/modules/demo-launcher/rpc") {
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
              node: "local",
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
          signed: true, repository: "example/daemon", asset: "daemon.zip", current: "1.0.0", latest: "2.0.0",
          machine_id: "test-machine", review: "a".repeat(64), sha256: "b".repeat(64),
          signer: "c".repeat(64), manifest_sha256: "d".repeat(64),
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
            theme: { id: generatedTheme.id, selection: null },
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
          theme: { id: generatedTheme.id, selection: "applied" },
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
        layoutRevisions: { ...dashboardStore.layoutRevisions, [id]: {
          ...dashboardStore.layoutRevisions?.[id], [profile]: dashboardStore.revision + 1,
        } },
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

async function openSettingsPage(page, id) {
  await page.waitForSelector("#app:visible");
  if (!(await page.locator("#settingsView").isVisible())) {
    await page.click("[data-view='settings']");
    await page.waitForSelector(".settings-layout:visible");
  }
  while (await page.locator("#settingsBack").isVisible() &&
      await page.locator(".settings-layout[data-settings-index='true']").count() === 0) {
    await page.click("#settingsBack");
  }
  if (id === "interfaces" || id === "fleet") {
    await page.click("[data-settings-tab='updates']");
    await page.click(`[data-updates-open='${id}']`);
  } else {
    await page.click(`[data-settings-tab='${id}']`);
  }
}

async function openCatalog(page) {
  await page.waitForSelector("#app:visible");
  if (await page.locator("#catalogView").isVisible() && await page.locator("#catalogPanel:visible").count()) return;
  if (!(await page.locator("#ecosystem").isVisible().catch(() => false))) {
    await page.click(".brand");
    await page.waitForSelector("#ecosystem");
  }
  await page.click("#ecoAdd");
  await page.waitForSelector("#catalogPanel:visible");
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

for (const empty of [false, true]) {
  test(`System starter: review on the selected computer and ${empty ? "ask for placement" : "open the card"}`, { skip: domSkip }, async () => {
    const modules = [];
    await withPage(async (page, errors) => {
      page.setDefaultTimeout(5000);
      const module = { ...demoModule, name: "System", id: "system", source: "index:system",
        has_page: true, backend: "sidecar", backend_sandbox_effective: false,
        permissions: ["node.metrics", "backend", "instances.read", "instances.query", "instances.export:disk.summary.v1", "agent"],
        granted_permissions: ["node.metrics"], permission_changes: { added: ["node.metrics"] } };
      module.pending_permissions = module.permissions.slice(1);
      const support = { api: "1.1", sdk: 1, broker: 1, features: ["modules.lifecycle.release-review"] };
      await page.route("**/nodes/local/capabilities", route => route.fulfill({ json: { node: "local", state: "known", support } }));
      let offline = true;
      await page.route("**/module-index", route => offline ? route.fulfill({ status: 503, body: "Offline" })
        : route.fulfill({ json: { ...demoIndex, modules: [{ ...demoIndex.modules[0], id: "system", name: "System", change_action: "install" }] } }));
      const writes = [];
      await page.route("**/nodes/local/modules/lifecycle", route => {
        const body = route.request().postDataJSON();
        writes.push(body);
        if (body.preview) return route.fulfill({ json: { plan: {
          id: "system", source: module.source, version: module.version, confirmation: "c".repeat(64), digest: "d".repeat(64),
          action: "install", customized: false, source_changed: false, signer_changed: false, changed_files: [],
          added_permissions: module.permissions, pending_permissions: module.pending_permissions, removed_permissions: [],
        } } });
        modules.push(module);
        return route.fulfill({ json: { ok: true, module } });
      });
      await page.click("#trySystem");
      await page.getByText(/Check the connection on test/).waitFor();
      offline = false;
      await page.click("#moduleIndexRefresh");
      await page.click("[data-install-index=system]");
      const dialog = page.locator("dialog.change-review");
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /CPU and memory.*processes/);
      assert.match(await dialog.innerText(), /New access on install: node.metrics/);
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
      await page.keyboard.press("Escape");
      await page.waitForSelector("[data-install-index=system]:focus:enabled");
      assert.equal(writes.length, 1);
      await page.keyboard.press("Enter");
      await dialog.locator("[value=cancel]:focus").waitFor();
      await page.keyboard.press("Tab");
      assert.equal(await dialog.locator(":focus").innerText(), "Install System");
      await page.keyboard.press("Enter");
      await page.waitForSelector(empty ? "#newDashboardName" : "[data-overview-frame=system]");
      assert.equal(writes.length, 3);
      assert.equal(writes[2].confirmation, "c".repeat(64));
      if (empty) assert.equal(await page.locator("[data-dashboard-row]").count(), 0);
      await page.click("[data-view=settings]");
      await page.click("[data-settings-tab=modules]");
      assert.match(await page.locator("[data-access-summary]").innerText(), /CPU and memory are enabled.*access off/);
      await page.click("[data-review=system]");
      const list = page.locator("#permissionList");
      assert.match(await list.innerText(), /Currently on · CPU and memory/);
      assert.match(await list.innerText(), /Share total and free disk space/);
      assert.equal(await list.locator("input:checked").count(), 1);
      assert.deepEqual(errors, []);
    }, { ...firstVisit, modules, dashboards: empty ? [] : [{id:"dashboard-default",name:"Dashboard",visible:{}}], viewport: { width: 360, height: 740 } });
  });
}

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
    assert.equal(await page.locator("[data-index-id]").count(), 1);
    assert.equal(await page.locator("#themeSettings").isVisible(), false);
    assert.equal(await page.locator("#moduleIndexSettings h2:focus").count(), 1);
    assert.ok(await page.locator("[data-install-index='system']").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    }));
    assert.equal(await page.locator("#moduleSearch").inputValue(), "System");
    await page.click("#allResults");
    assert.equal(await page.locator("[data-index-id]").count(), 2);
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
    await page.route("**/api/v1/config/agent/checked", route => {
      const edit = route.request().postDataJSON();
      choices.push(edit);
      return route.fulfill({ json: { ok: true, agent: { ...edit.changes, revision: "v2" }, agent_available: true } });
    });
    await page.route("**/api/v1/tailnet/enable", route => route.fulfill({ json: { enabled: true, installed: false } }));
    await page.click("#welcomeAgents summary");
    await page.locator("#welcomeAgent").selectOption("claude");
    assert.equal(await page.locator("#useAgent").isEnabled(), false);
    await page.locator("#welcomeAgent").selectOption("codex");
    await page.click("#useAgent");
    await page.waitForSelector("#buildApp");
    assert.deepEqual(choices, [{ revision: "v1", changes: { preset: "codex", command: "/tools/codex", args: ["exec"] } }]);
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

test("card-only apps open from Home, CLI and search without changing board choices", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(4000);
    await page.click('.eco-first [data-open-module="demo"]');
    await page.waitForSelector('[data-overview-card="demo"]');
    await page.goto(new URL("/?card=demo", page.url()).href);
    await page.waitForSelector('[data-overview-card="demo"]');
    assert.equal(new URL(page.url()).searchParams.has("card"), false);
    await page.click(".brand");
    await page.keyboard.press("Control+k");
    await page.locator("#destinationSearch input").fill("Demo card");
    await page.click('[data-destination="module:local:demo"] .pick-dir-row');
    await page.waitForSelector('[data-overview-card="demo"]');
    assert.deepEqual(errors, []);
  }, { dashboardHome: false });
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(4000);
    const writes = [];
    page.on("request", req => { if (req.method() === "PUT") writes.push(req.method()); });
    await page.goto(new URL("/?card=demo", page.url()).href);
    const toggle = page.locator('[data-overview-toggle="demo"]');
    await toggle.waitFor();
    assert.equal(await toggle.isChecked(), false);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, { dashboards: [{id:"work", name:"Work", visible:{demo:false}}] });
});

test("Home offers a first app, permission review and a working dashboard shortcut", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-review-first]");
    await page.waitForSelector('#permissionList [data-permission="backend"]');
    assert.equal(await page.isChecked('#permissionList [data-permission="backend"]'), false);
    await page.click("#cancelPermissions");
    await page.click('[data-home-action="dashboard"]');
    await page.waitForSelector("#moduleNav [data-dashboard].active");
    assert.equal(await page.locator("#moduleNav [data-view=home], [data-mobile-view=home]").count(), 0);
    await page.click(".brand");
    await page.waitForSelector(".eco-first");
    assert.equal(await page.locator(".rail .active").count(), 0);
    await page.click(".eco-first [data-open-module]");
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [{ ...demoPage, has_overview: true, permissions: ["backend"], pending_permissions: ["backend"] }] });
});

test("Home lists an app once and opens the exact pinned machine without another choice", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click('[data-choose-machine="demo-page"]');
    assert.equal(await page.locator(".eco-grid .app-tile").count(), 1);
    assert.equal(await page.locator("[data-filter], [data-layout]").count(), 0);
    assert.deepEqual(await page.locator("#ecoOverlay .app-name").allTextContents(), ["Here", "Peer"]);
    const saved = page.waitForResponse(r => r.url().endsWith("/ecosystem/pins/checked") && r.request().method() === "PUT");
    await page.locator('#ecoOverlay [data-pin-module][data-node="peer"]').press("Enter");
    await saved;
    await page.waitForSelector('#ecoOverlay [data-node="peer"][aria-pressed="true"]:focus');
    await page.keyboard.press("Escape");
    await page.reload();
    await page.click('#ecoCards [data-open-module="demo-page"][data-node="peer"]');
    await page.waitForSelector('#moduleFrame[src*="/n/peer/m/demo-page/"]');
    await page.click(".brand");
    await page.click("#ecoCards .app-pin");
    await page.waitForSelector("#ecoPinHint");
    assert.equal(await page.locator("#ecoCards .eco-feature").count(), 0);
    await page.click("#ecoSearch");
    await page.waitForSelector("#destinationSearch input:focus");
    await page.fill("#destinationSearch input", "Here Demo");
    await page.waitForSelector('[data-destination="module:local:demo-page"]');
    assert.equal(await page.locator('[data-destination="module:peer:demo-page"]').count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes, localStorage: { "orqella.home.grouped": "true" } });
});

test("Home reads recent destinations only on demand and clearing history preserves pins", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const at = Date.now();
    let recent = [
      { kind: "module", id: "demo-page", node: "peer", at },
      { kind: "dashboard", id: "deleted", node: "local", at: at + 2 },
      { kind: "build", id: "00000014000040008000000000000000", node: "local", at: at - 60000 },
      { kind: "module", id: "bad/path", node: "peer", at: at + 3 },
      { kind: "dashboard", id: "dashboard-home", node: "local", at: at - 80000 },
    ];
    let reads = 0;
    await page.route("**/api/v1/recents", route => {
      if (route.request().method() === "GET") reads++;
      if (route.request().method() === "DELETE") recent = [];
      return route.fulfill({ json: { recent } });
    });
    await page.route("**/nodes/local/build", route => route.fulfill({ json: [
      { id: "00000014000040008000000000000000", kind: "module", status: "succeeded", module_id: "podcast-player", prompt: "Private prompt" },
    ] }));
    const unrelated = [];
    page.on("request", request => {
      if (request.url().endsWith("/nodes/peer/build")) unrelated.push(request.url());
    });
    await page.reload();
    await page.waitForSelector('#ecoCards [data-node="local"]');
    assert.equal(reads, 0);
    await page.click('[data-home-action="history"]');
    await page.click('[data-destination="module:peer:demo-page"] .pick-dir-row');
    await page.waitForSelector('#moduleFrame[src*="/n/peer/m/demo-page/"]');
    await page.click(".brand");
    await page.click('[data-home-action="history"]');
    await page.waitForSelector('[data-destination="build:local:00000014000040008000000000000000"]');
    assert.doesNotMatch(await page.innerText("#destinationSearch"), /Private prompt|deleted|bad\/path/);
    assert.equal(await page.locator('[data-destination="module:local:demo-page"]').count(), 0);
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Clear recents" }).click();
    await page.waitForSelector("#destinationSearch", { state: "hidden" });
    await page.waitForSelector('#ecoCards [data-open-module][data-node="local"]');
    assert.deepEqual(recent, []);
    assert.deepEqual(unrelated, []);
    assert.equal(await page.locator(".eco-grid .app-tile").count(), 1);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes, pins: { "local\0demo-page": 1 }, viewport: { width: 390, height: 844 } });
});

test("Home still launches apps without history and can cancel an offline machine wake", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/recents", route => route.fulfill({ status: 404 }));
    await page.reload();
    await page.click("#ecoOfflineToggle");
    const wake = page.waitForRequest(r => r.url().endsWith("/nodes/peer/wake"));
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

test("Serve denial explains the hub policy and never asks a remote visitor for a local proof", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector('#ecoMachines[aria-busy="false"]');
    await page.route("**/__orqella/session", route => route.fulfill({ json: { privileged: false, tailnet: true } }));
    let denial;
    await page.route("**/__orqella/tailnet-session", route =>
      route.fulfill({ status: 403, json: { code: denial, error: "denied" } }));
    for (const [code, reason] of [["identity_not_allowed", /browser_users/], ["browser_control_disabled", /disabled/]]) {
      denial = code;
      await page.reload();
      await page.waitForSelector("#sessionBannerText");
      assert.match(await page.textContent("#sessionBannerText"), reason);
      assert.equal(await page.isVisible("#unlockCommand"), false);
      assert.equal(await page.isVisible("#app"), false);
    }
    assert.deepEqual(errors, []);
  }, { dashboardHome: false });
});

async function chooseMachine(page, node, module = "demo-page") {
  await page.click(`[data-choose-machine="${module}"]`);
  await page.click(`#ecoOverlay [data-open-module="${module}"][data-node="${node}"]`);
}

test("Home shares launch inventory and opens a peer with one fresh read", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const peer = '[data-choose-machine="demo-page"]';
    await page.waitForSelector(peer);
    const reads = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && path.startsWith("/api/v1/")) reads.push(path.slice(8));
    });
    await page.reload();
    await page.waitForSelector(peer);
    assert.deepEqual(reads.sort(), ["dashboards", "ecosystem/pins", "info", "nodes", "nodes/local/modules", "nodes/peer/modules"]);
    reads.length = 0;
    await chooseMachine(page, "peer");
    await page.waitForSelector('#moduleFrame[src*="/n/peer/m/demo-page/"]');
    assert.deepEqual(reads, ["nodes/peer/modules"]);
    assert.equal(await page.textContent("#railNode"), "Peer");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("a newer Home choice supersedes a slow peer without changing the selected machine", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector('[data-choose-machine="demo-page"]');
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route("**/api/v1/nodes/peer/modules", async route => {
      await blocked;
      await route.fallback();
    });
    const aborted = page.waitForEvent("requestfailed", {
      predicate: request => request.url().endsWith("/nodes/peer/modules"), timeout: 5000,
    });
    await chooseMachine(page, "peer");
    await page.waitForSelector('#nodeButton[aria-busy="true"]');
    await chooseMachine(page, "local");
    release();
    await aborted;
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.locator("#nodeButton").getAttribute("aria-busy"), null);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("delayed settings imports cannot displace a later navigation", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecoMachines");
    const settings = '[data-view="settings"]';
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route("**/js/fleet.js", async route => {
      await blocked;
      await route.fallback();
    });
    const loading = page.waitForRequest("**/js/fleet.js");
    await page.click(settings);
    await loading;
    await page.waitForSelector("#loadingSettings");
    await page.click('.brand[data-view="home"]');
    release();
    await page.waitForFunction(() => !!window.OrqellaFleet);
    await page.waitForSelector("#ecoMachines");
    assert.equal(await page.locator("#settingsPanel").count(), 0);
    await page.click(settings);
    await page.waitForSelector("#settingsPanel");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("restoring a sleeping peer stays passive; direct selection requires a matching wake receipt", { skip: domSkip }, async () => {
  const asleep = { ...launchNodes[1], online: false, wake: true };
  await withPage(async (page, errors) => {
    let wakes = 0;
    await page.route("**/api/v1/nodes/peer/wake", route => {
      wakes++;
      return route.fulfill({ json: { ok: true, node: wakes === 1 ? "wrong" : "peer", online: true } });
    });
    await page.route("**/api/v1/nodes/peer/probe", route =>
      route.fulfill({ json: [launchNodes[0], { ...asleep, online: wakes === 2 }] }));
    await page.evaluate(() => localStorage.setItem("orqella.preferences.v1:io.orqella.shell:official:fixture::orqella.node", "peer"));
    await page.reload();
    await page.waitForSelector("#ecosystem");
    assert.equal(wakes, 0);
    const select = async () => {
      await page.click("#nodeButton");
      await page.click('[data-node-id="peer"]');
    };
    await select();
    await page.getByText("Could not wake machine", { exact: true }).waitFor();
    assert.equal(await page.textContent("#railNode"), "Here");
    await select();
    await page.locator("#railNode", { hasText: "Peer" }).waitFor();
    assert.equal(wakes, 2);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: [launchNodes[0], asleep] });
});

test("switching refuses a peer snapshot without target identity and keeps the current document", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await chooseMachine(page, "local");
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    await page.locator("#moduleFrame").evaluate(frame => { frame.dataset.draft = "kept"; });
    await page.route("**/api/v1/nodes/peer/modules", route => route.fulfill({ json: [demoPage] }));
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.getByText("Invalid target inventory").waitFor();
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.locator("#moduleFrame").getAttribute("data-draft"), "kept");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("switching from a page uses the exact enabled ID or Home, never a namesake", { skip: domSkip }, async () => {
  const other = { ...demoPage, id: "different" };
  await withPage(async (page, errors) => {
    const select = async id => {
      await page.click("#nodeButton");
      await page.click(`[data-node-id="${id}"]`);
    };
    await chooseMachine(page, "local");
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    await select("peer");
    await page.waitForSelector('#moduleFrame[src^="/n/peer/m/demo-page/"]');
    await select("third");
    await page.waitForSelector("#ecosystem");
    assert.equal(await page.textContent("#railNode"), "Third");
    assert.equal(await page.locator('#moduleFrame[src*="/n/third/m/"]').count(), 0);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false, modules: [demoPage], nodes: [...launchNodes, { id: "third", name: "Third", online: true }],
    modulesByNode: { peer: [other, demoPage], third: [other, { ...demoPage, enabled: false }] },
  });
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

test("Pinned wraps every shortcut, including two installations of one app, on desktop and phone", { skip: domSkip }, async () => {
  const modules = pageModules.slice(0, 6);
  const pins = Object.fromEntries(modules.map(m => [`local\0${m.id}`, 1]));
  pins[`peer\0${modules[0].id}`] = 2;
  await withPage(async (page, errors) => {
    await page.waitForSelector('#ecoCards [data-open-module][data-node="peer"]');
    const cards = page.locator("#ecoCards .eco-feature");
    assert.equal(await cards.count(), 7);
    assert.equal(await page.locator(".eco-grid .app-tile").count(), 6);
    assert.equal(await page.locator("#ecoCards .eco-art > :first-child").count(), 7);
    for (const [width, expected] of [[1280, 3], [390, 7]]) {
      await page.setViewportSize({ width, height: 720 });
      await page.waitForFunction(w => document.getElementById("app").clientWidth === w, width);
      const rows = await cards.evaluateAll(items => items.map(el => el.getBoundingClientRect().top));
      assert.equal(new Set(rows).size, expected);
      assert.equal(await page.locator("#coreView").evaluate(el => el.scrollWidth - el.clientWidth), 0);
    }
    await page.click(`[data-choose-machine="${modules.at(-1).id}"]`);
    await page.waitForSelector("#ecoOverlayClose:focus");
    const sheet = await page.locator(".eco-sheet").boundingBox();
    assert.ok(sheet.y >= 0 && sheet.y + sheet.height <= 720, "picker fits after scrolling past pins");
    await page.click("#ecoOverlayClose");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules, nodes: launchNodes, pins });
});

test("All apps groups by ID, excludes disabled pages and opens a unique peer app directly", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector('.eco-grid [data-open-module="demo-page"][data-node="peer"]');
    assert.deepEqual(await page.locator(".eco-grid .app-name").allTextContents(), ["Demo page", "Demo page"]);
    await page.click('.eco-grid [data-open-module="demo-page"]');
    await page.waitForSelector('#moduleFrame[src*="/n/peer/m/demo-page/"]');
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false, nodes: launchNodes,
    modules: [{ ...demoPage, id: "different" }, { ...demoPage, enabled: false }],
    modulesByNode: { peer: [demoPage] },
  });
});

test("the shared app chooser includes cached sleeping machines and wakes only on selection", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click('[data-choose-machine="demo-page"]');
    assert.match(await page.innerText("#ecoOverlay"), /Offline · Wake to open/);
    const wake = page.waitForRequest(r => r.url().endsWith("/nodes/peer/wake"));
    await page.click('#ecoOverlay [data-open-module][data-node="peer"]');
    await wake;
    await page.click("#cancelWake");
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.isVisible("#ecoOverlay"), false);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false, modules: [demoPage], nodes: [launchNodes[0], { ...launchNodes[1], online: false, wake: true }],
    localStorage: { "orqella.ecosystem.cache.v1": JSON.stringify({ nodes: { peer: { modules: [demoPage] } } }) },
  });
});

test("search pins a machine-specific app before Home is visited", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("#searchButton");
    const pin = page.locator('[data-destination="module:local:demo-page"] [aria-pressed]');
    const saved = page.waitForResponse(r => r.url().endsWith("/ecosystem/pins/checked") && r.request().method() === "PUT");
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
      response.url().endsWith("/api/v1/ecosystem/pins/checked")
      && response.request().method() === "PUT"
    );
    await page.locator(".eco-grid .app-pin").first().click();
    await saved;
    await page.waitForSelector(".eco-grid .is-pinned");
    const pinned = await page.locator(".eco-grid .is-pinned .app-name").first().textContent();

    // A new origin has no local cache; the daemon list must restore the pin.
    await page.evaluate(() => {
      OrqellaStore.storage().removeItem("orqella.ecosystem.pins.snapshot.v1");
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
    await page.route("**/api/v1/ecosystem/pins/checked", async (route) => {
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
      response.url().endsWith("/api/v1/ecosystem/pins/checked")
      && response.request().method() === "PUT"
    );
    await page.locator(".eco-grid .app-pin").first().click();
    await attempted;
    await page.waitForSelector(".eco-grid .is-pinned");
    const retry = page.waitForResponse(r => r.url().endsWith("/ecosystem/pins/checked") && r.request().method() === "PUT");
    await page.reload();
    assert.equal(Object.keys((await (await retry).json()).pins).length, 1);
    await page.waitForSelector(".eco-grid .is-pinned");
    await page.waitForFunction(() => !Object.keys(localStorage).some(key => key.includes(":pins:")));
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    modules: pageModules,
    localStorage: { "orqella.rail.collapsed": "1" },
    viewport: { width: 1200, height: 800 },
  });
});

test("index picker manages Git sources and keeps the reviewed peer release on both requests", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const support = { api: "1.1", sdk: 1, broker: 1, features: ["modules.index.sources", "modules.lifecycle.release-review"] };
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.local = support;
      return route.fulfill({ json: data });
    });
    await page.route("**/nodes/local/capabilities", route => route.fulfill({ json: { node: "local", state: "known", support } }));
    const git = "git+https://example.test/catalog.git";
    const peer = "machine:lab";
    const signer = `ml-dsa-65:${"a".repeat(64)}`;
    const digest = "b".repeat(64);
    const release = { ...demoIndex.modules[0], official: false, change_action: "install", index_digest: digest };
    const sources = [{ source: "", name: "Official" }, { source: "local", name: "Local" }, { source: peer, name: "Lab" }];
    const writes = [];
    await page.route("**/nodes/local/modules/lifecycle", route => {
      const body = route.request().postDataJSON();
      if (body.action === "index_catalog") {
        if (body.index_source === git) return route.fulfill({ json: { index_url: git, modules: [{ ...release, name: "Git module" }] } });
        if (body.index_source === "local") return route.fulfill({ json: { modules: [{ ...release, change_action: "installed", name: "Local build" }] } });
        return route.fulfill({ json: { source: `${peer}#${signer}`, signer, trusted: true, modules: [{ ...release, name: "Shared build" }] } });
      }
      if (body.action !== "index_sources") writes.push(body);
      if (body.action === "index_add") sources.push({ name: git, source: body.index_source, removable: true });
      if (body.action === "index_remove") sources.pop();
      if (body.action !== "install") return route.fulfill({ json: { sources } });
      const plan = {
        id: release.id, source: `index:${release.id}@${peer}#${signer}`, version: release.latest_version,
        shared_files: ["module.toml", "ui/shared.html"],
        confirmation: "c".repeat(64), digest, action: "install", customized: false, source_changed: false,
        signer_changed: false, added_permissions: ["backend"], removed_permissions: [], pending_permissions: ["backend"], changed_files: [],
      };
      return route.fulfill({ json: body.preview ? { plan } : { ok: true, module: plan } });
    });
    await page.reload();
    await openCatalog(page);
    await page.selectOption("#indexPicker", "local");
    await page.getByText("Local build", { exact: true }).waitFor();
    assert.ok(await page.locator("[data-install-index]").isDisabled());
    await page.click("#indexSources summary");
    await page.selectOption("#indexKind", "git");
    await page.fill("#indexAddress", git.slice(4));
    await page.click("#indexAdd button");
    await page.getByText("Git module", { exact: true }).waitFor();
    assert.equal(await page.inputValue("#indexPicker"), git);
    page.once("dialog", dialog => dialog.accept());
    await page.click("#indexRemove");
    await page.getByText("Demo index", { exact: true }).waitFor();
    await page.selectOption("#indexPicker", peer);
    await page.getByText("Shared build", { exact: true }).waitFor();
    assert.ok(await page.locator("#moduleIndexSettings").evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.click("[data-install-index]");
    const dialog = page.locator("dialog.change-review");
    await dialog.locator("summary").click();
    assert.match(await dialog.innerText(), /From lab/);
    assert.match(await dialog.innerText(), /Install on test.*uncommitted.*Data, settings and grants.*ui\/shared.html/s);
    assert.ok((await dialog.innerText()).includes(digest));
    await dialog.getByRole("button", { name: "Install Shared build" }).click();
    await page.waitForSelector("#settingsModuleSelect");
    assert.deepEqual(writes.map(body => body.action), ["index_add", "index_remove", "install", "install"]);
    for (const body of writes.slice(2)) {
      assert.equal(body.index_source, `${peer}#${signer}`);
      assert.equal(body.index_digest, digest);
      assert.equal(body.index_version, release.latest_version);
    }
    assert.equal(writes[2].preview, true);
    assert.equal(writes[3].confirmation, "c".repeat(64));
    await page.goBack();
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(new URL(page.url()).searchParams.get("browse"), "apps");
    assert.equal(await page.inputValue("#indexPicker"), peer);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 390, height: 800 } });
});

test("a late or unavailable HTTPS index cannot replace the active catalog", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await openCatalog(page);
    await page.waitForSelector(".module-index-item");
    assert.ok(await page.locator("#indexSources").isHidden(), "legacy hubs use their default catalog");
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.local = { api: "1.1", features: ["modules.index.sources"] };
      return route.fulfill({ json: data });
    });
    const endpoint = "https://example.org/api/modules";
    let delayed;
    let failed = false;
    await page.route("**/nodes/local/modules/lifecycle", route => {
      const body = route.request().postDataJSON();
      if (body.action === "index_sources") return route.fulfill({ json: { sources: [
        { source: "", name: "Official" }, { source: endpoint, name: "Team", removable: true },
      ] } });
      if (failed) return route.fulfill({ status: 400, body: "Index offline" });
      delayed = route;
    });
    await page.reload();
    await openCatalog(page);
    await page.waitForSelector("#indexPicker");
    const pending = page.waitForRequest(req => req.url().endsWith("/modules/lifecycle") && req.postDataJSON().index_source === endpoint);
    await page.selectOption("#indexPicker", endpoint);
    await pending;
    await page.selectOption("#indexPicker", "");
    await page.waitForSelector(".module-index-item");
    await delayed.fulfill({ json: { index_url: endpoint, modules: [] } });
    failed = true;
    await page.fill("#moduleSearch", "Demo");
    assert.equal(await page.locator(".module-index-item").count(), 1);
    await page.selectOption("#indexPicker", endpoint);
    await page.getByText("Module index unavailable").waitFor();
    assert.equal(await page.locator("[data-install-index]").count(), 0);
    assert.ok(await page.locator("#indexRemove").isVisible());
    await page.selectOption("#indexPicker", "");
    await page.waitForSelector(".module-index-item");
    assert.equal(await page.inputValue("#moduleSearch"), "Demo");
    assert.deepEqual(errors, []);
  });
});

test("Browse apps is a separate retained view with canonical route, lazy reads, and local-only drafts", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const indexRequests = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname.endsWith("/module-index")) indexRequests.push(new URL(request.url()).pathname);
    });
    await page.waitForSelector("#ecosystem");
    assert.equal(indexRequests.length, 0);
    assert.equal(await page.locator("#catalogView").isVisible(), false);
    assert.equal(await page.locator("#catalogPanel").count(), 0);
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    await page.waitForSelector(".module-index-item");
    assert.equal(await page.locator("#settingsView").isVisible(), false);
    assert.equal(await page.locator("#corePage").isVisible(), false);
    assert.equal((await page.locator("#catalogPanel h2").innerText()).trim(), "Browse apps");
    let url = new URL(page.url());
    assert.equal(url.searchParams.get("browse"), "apps");
    assert.equal(url.searchParams.get("browseHub"), "fixture");
    assert.equal(url.searchParams.get("browseNode"), "local");
    assert.equal(url.searchParams.get("browseMachine"), "fixture");
    assert.equal(url.searchParams.has("settings"), false);
    assert.ok(indexRequests.length > 0);
    await page.locator("#moduleIndexSettings details.module-install-advanced > summary").first().click();
    await page.fill("#installPath", "git+https://example.test/private-source.git");
    await page.fill("#installBranch", "private-branch");
    await page.fill("#moduleSearch", "Demo");
    await page.evaluate(() => {
      window.__catalogDraft = {
        panel: document.getElementById("catalogPanel"),
        search: document.getElementById("moduleSearch"),
        path: document.getElementById("installPath"),
        branch: document.getElementById("installBranch"),
      };
    });
    const indexCount = indexRequests.length;
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), false);
    assert.equal(await page.evaluate(() => window.__catalogDraft.panel.isConnected), true);
    assert.equal(await page.evaluate(() => document.getElementById("installPath").value), "git+https://example.test/private-source.git");
    await page.goBack();
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(new URL(page.url()).searchParams.get("browse"), "apps");
    assert.equal(await page.evaluate(() => window.__catalogDraft.panel === document.getElementById("catalogPanel")), true);
    assert.equal(await page.inputValue("#installPath"), "git+https://example.test/private-source.git");
    assert.equal(await page.inputValue("#moduleSearch"), "Demo");
    await page.goForward();
    await page.waitForSelector("#ecosystem:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), false);
    assert.equal(await page.evaluate(() => document.getElementById("installPath").value), "git+https://example.test/private-source.git");
    await page.click("[data-view='settings']");
    await page.waitForSelector(".settings-layout:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), false);
    await page.click("[data-settings-tab='appearance']");
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.evaluate(() => document.getElementById("moduleSearch").value), "Demo");
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt:visible");
    assert.equal(await page.evaluate(() => window.__catalogDraft.panel.isConnected), true);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(await page.evaluate(() => window.__catalogDraft.panel === document.getElementById("catalogPanel")), true);
    assert.equal(await page.evaluate(() => window.__catalogDraft.search === document.getElementById("moduleSearch")), true);
    assert.equal(await page.inputValue("#installPath"), "git+https://example.test/private-source.git");
    assert.equal(await page.inputValue("#installBranch"), "private-branch");
    assert.equal(await page.inputValue("#moduleSearch"), "Demo");
    assert.equal(indexRequests.length, indexCount);
    const stored = await page.evaluate(() => JSON.stringify({
      local: Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)])),
      session: Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)])),
      history: history.state,
      url: location.href,
    }));
    assert.doesNotMatch(stored, /private-source|private-branch/);
    page.once("dialog", dialog => dialog.accept());
    await page.reload();
    await page.waitForSelector("#catalogPanel:visible");
    await page.waitForSelector(".module-index-item");
    url = new URL(page.url());
    assert.equal(url.searchParams.get("browse"), "apps");
    assert.equal(url.searchParams.get("browseNode"), "local");
    assert.equal(url.searchParams.get("browseMachine"), "fixture");
    assert.equal(await page.evaluate(() => document.getElementById("installPath").value), "");
    assert.equal(await page.evaluate(() => document.getElementById("installBranch").value), "");
    assert.equal(await page.evaluate(() => document.getElementById("moduleSearch").value), "");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("Browse apps deep links redirect legacy settings/catalog, validate scope, and obey explicit routes", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    const canonical = `${root}?browse=apps&browseHub=fixture&browseNode=local&browseMachine=fixture`;
    await page.goto(canonical);
    await page.waitForSelector("#catalogPanel h2:focus");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    assert.equal(await page.locator("#settingsView").isVisible(), false);
    await page.goto(`${root}?settings=catalog`);
    await page.waitForSelector("#catalogPanel h2:focus");
    let url = new URL(page.url());
    assert.equal(url.searchParams.get("browse"), "apps");
    assert.equal(url.searchParams.get("browseHub"), "fixture");
    assert.equal(url.searchParams.get("browseNode"), "local");
    assert.equal(url.searchParams.get("browseMachine"), "fixture");
    assert.equal(url.searchParams.has("settings"), false);
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    for (const query of [
      "browse=apps&browseHub=another-hub&browseNode=local&browseMachine=fixture",
      "browse=apps&browseHub=fixture&browseNode=local&browseMachine=replaced",
      "browse=wrong",
      "browse=",
    ]) {
      await page.goto(`${root}?${query}`);
      await page.getByRole("heading", { name: "Browse apps unavailable" }).waitFor();
      assert.equal(await page.locator("#moduleIndexSettings").count(), 0);
      assert.equal(await page.locator("#browseHome:focus").count(), 1);
      await page.click("#browseHome");
      await page.waitForSelector("#ecosystem");
      url = new URL(page.url());
      assert.equal(url.searchParams.has("browse"), false);
      assert.equal(url.searchParams.has("settings"), false);
    }
    assert.deepEqual(writes, []);
    await page.evaluate(() => OrqellaStore.saveStartupMode("home"));
    await page.goto(canonical);
    await page.waitForSelector("#catalogPanel h2:focus");
    assert.equal(await page.evaluate(() => OrqellaStore.loadStartupMode()), "home");
    await page.reload();
    await page.waitForSelector("#catalogPanel h2:focus");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    await page.goto(root);
    await page.waitForSelector("#ecosystem:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("Browse apps remote node identity falls back to verified node ID and rejects replacement", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    await page.waitForSelector("#ecosystem");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    let url = new URL(page.url());
    assert.equal(url.searchParams.get("browseNode"), "peer-machine");
    assert.equal(url.searchParams.get("browseMachine"), "peer-machine");
    assert.match(await page.locator("[data-catalog-scope]").innerText(), /Studio/);
    assert.equal(await page.getAttribute("#catalogPanel", "data-catalog-node"), "peer-machine");
    assert.equal(await page.getAttribute("#catalogPanel", "data-catalog-machine"), "peer-machine");
    await page.goto(root);
    await page.waitForSelector("#catalogPanel h2:focus");
    url = new URL(page.url());
    assert.equal(url.searchParams.get("browse"), "apps");
    assert.equal(url.searchParams.get("browseNode"), "peer-machine");
    assert.equal(url.searchParams.get("browseMachine"), "peer-machine");
    assert.match(await page.locator("[data-catalog-scope]").innerText(), /Studio/);
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    await page.route("**/api/v1/nodes", route => route.fulfill({ json: [
      { id: "local", name: "Here", online: true, local: true },
      { id: "peer-machine-replaced", name: "Studio", online: true },
    ] }));
    await page.goto(root);
    await page.getByRole("heading", { name: "Browse apps unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /unavailable|identity has changed/i);
    assert.equal(await page.locator("#moduleIndexSettings").count(), 0);
    assert.equal(await page.locator("#browseHome:focus").count(), 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    localStorage: { "orqella.node": "peer-machine" },
    modules: [demoPage],
    modulesByNode: { "peer-machine": [demoPage] },
    nodes: [
      { id: "local", name: "Here", online: true, local: true },
      { id: "peer-machine", name: "Studio", online: true },
    ],
  });
});

test("Browse apps drafts guard target changes and purge on target change, hub change, and session end", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/nodes/peer/module-index", route => route.fulfill({ json: demoIndex }));
    await page.waitForSelector("#ecosystem");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    await page.waitForSelector(".module-index-item");
    await page.locator("#moduleIndexSettings details.module-install-advanced > summary").first().click();
    await page.fill("#installPath", "git+https://example.test/draft.git");
    await page.fill("#moduleSearch", "Demo");
    await page.evaluate(() => { window.__catalogPanelBefore = document.getElementById("catalogPanel"); });
    page.once("dialog", dialog => dialog.dismiss());
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.locator("#toasts", { hasText: "Machine switch cancelled. Your Settings drafts are unchanged." }).waitFor();
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    assert.equal(await page.evaluate(() => window.__catalogPanelBefore === document.getElementById("catalogPanel")), true);
    assert.equal(await page.inputValue("#installPath"), "git+https://example.test/draft.git");
    const peerIndex = page.waitForRequest(request => new URL(request.url()).pathname === "/api/v1/nodes/peer/module-index");
    page.once("dialog", dialog => dialog.accept());
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.waitForFunction(() => document.querySelector("#railNode")?.textContent === "Peer");
    await peerIndex;
    await page.waitForSelector("#catalogPanel[data-catalog-node='peer']:visible");
    assert.equal(await page.getAttribute("#catalogPanel", "data-catalog-machine"), "peer");
    assert.equal(await page.evaluate(() => window.__catalogPanelBefore === document.getElementById("catalogPanel")), false);
    assert.equal(await page.inputValue("#installPath"), "");
    assert.equal(await page.inputValue("#moduleSearch"), "");
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("browseNode"), "peer");
    assert.equal(url.searchParams.get("browseMachine"), "peer");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], modulesByNode: { peer: [demoPage] }, nodes: launchNodes });

  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    await page.fill("#moduleSearch", "Hidden draft");
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='appearance']");
    await page.waitForSelector("#themeSettings h2:focus");
    page.once("dialog", dialog => {
      assert.match(dialog.message(), /Settings drafts/);
      dialog.dismiss();
    });
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.locator("#toasts", { hasText: "Machine switch cancelled. Your Settings drafts are unchanged." }).waitFor();
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.evaluate(() => document.getElementById("moduleSearch")?.value), "Hidden draft");
    page.once("dialog", dialog => dialog.accept());
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.waitForFunction(() => document.querySelector("#railNode")?.textContent === "Peer");
    await page.waitForSelector("#themeSettings:visible");
    assert.equal(await page.locator("#catalogPanel").count(), 0);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(await page.getAttribute("#catalogPanel", "data-catalog-node"), "peer");
    assert.equal(await page.inputValue("#moduleSearch"), "");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], modulesByNode: { peer: [demoPage] }, nodes: launchNodes });

  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    await page.fill("#moduleSearch", "Hidden hub draft");
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.config.machine_id = "replacement-hub";
      data.config.agent = { ...data.config.agent, command: "replacement-command" };
      return route.fulfill({ json: data });
    });
    await page.click("#reloadAgent");
    await page.waitForFunction(() => document.getElementById("agentCommand")?.value === "replacement-command");
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    assert.equal(await page.locator("#catalogPanel").count(), 0);
    assert.equal(await page.locator("#settingsView").evaluate(view => view.childElementCount), 0);
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(await page.inputValue("#moduleSearch"), "");
    assert.equal(new URL(page.url()).searchParams.get("browseHub"), "replacement-hub");
    await page.fill("#moduleSearch", "Purge on session end");
    assert.equal(await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }), true);
    await page.evaluate(() => OrqellaSettings.endSession());
    assert.equal(await page.locator("#catalogPanel").count(), 0);
    assert.equal(await page.locator("#catalogView").evaluate(view => view.childElementCount), 0);
    assert.equal(await page.locator("#settingsView").evaluate(view => view.childElementCount), 0);
    assert.equal(await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }), false);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("Browse apps retains the selected source and result across Home, Settings, and Build", { skip: domSkip }, async () => {
  const support = { api: "1.1", sdk: 1, broker: 1, features: ["modules.index.sources", "modules.lifecycle.release-review"] };
  const endpoint = "https://example.test/team-index.json";
  const calls = [];
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.local = support;
      return route.fulfill({ json: data });
    });
    await page.route("**/api/v1/nodes/local/modules/lifecycle", route => {
      const body = route.request().postDataJSON();
      if (body.action === "index_sources") return route.fulfill({ json: { sources: [
        { source: "", name: "Official" }, { source: endpoint, name: "Team" },
      ] } });
      if (body.action === "index_catalog") {
        calls.push(body.index_source);
        return route.fulfill({ json: { index_url: endpoint, modules: [
          { ...demoIndex.modules[0], name: "Team app", official: false, source_type: "git" },
        ] } });
      }
      return route.fulfill({ json: {} });
    });
    await page.reload();
    await page.waitForSelector("#ecosystem");
    await openCatalog(page);
    await page.waitForSelector("#indexPicker:visible");
    await page.selectOption("#indexPicker", endpoint);
    await page.getByText("Team app", { exact: true }).waitFor();
    const catalogCalls = calls.filter(source => source === endpoint).length;
    assert.equal(catalogCalls, 1);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    await page.click("[data-view='settings']");
    await page.waitForSelector(".settings-layout:visible");
    await page.click("[data-settings-tab='appearance']");
    await page.waitForSelector("#themeSettings h2:focus");
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt:visible");
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(await page.inputValue("#indexPicker"), endpoint);
    await page.getByText("Team app", { exact: true }).waitFor();
    assert.equal(calls.filter(source => source === endpoint).length, catalogCalls);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoModule] });
});

test("Browse apps cancels an in-flight install review when navigation leaves the view", { skip: domSkip }, async () => {
  const support = { api: "1.1", sdk: 1, broker: 1, features: ["modules.index.sources", "modules.lifecycle.release-review"] };
  await withPage(async (page, errors) => {
    let releasePreview;
    const previewPending = new Promise(resolve => { releasePreview = resolve; });
    const submissions = [];
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.local = support;
      return route.fulfill({ json: data });
    });
    await page.route("**/api/v1/nodes/local/module-index", route => route.fulfill({ json: {
      ...demoIndex, modules: [{ ...demoIndex.modules[0], change_action: "install", index_digest: "b".repeat(64) }],
    } }));
    await page.route("**/api/v1/nodes/local/modules/lifecycle", async route => {
      const body = route.request().postDataJSON();
      if (body.action === "index_sources") return route.fulfill({ json: { sources: [{ source: "", name: "Official" }] } });
      if (body.action === "index_catalog") return route.fulfill({ json: { modules: [
        { ...demoIndex.modules[0], change_action: "install", index_digest: "b".repeat(64) },
      ] } });
      submissions.push(body);
      if (body.preview) {
        await previewPending;
        return route.fulfill({ json: { plan: {
          id: "demo-index", source: "index:demo-index", version: "1.0.0", digest: "a".repeat(64),
          confirmation: "c".repeat(64), action: "install", customized: false, source_changed: false,
          signer_changed: false, changed_files: [], added_permissions: [], pending_permissions: [],
          removed_permissions: [], shared_files: [],
        } } });
      }
      return route.fulfill({ json: { ok: true, module: { ...demoPage, id: "demo-index" } } });
    });
    await page.reload();
    await page.waitForSelector("#ecosystem");
    await openCatalog(page);
    await page.waitForSelector("[data-install-index]");
    await page.click("[data-install-index]");
    await page.waitForFunction(() => document.querySelector("[data-install-index]")?.disabled === true);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    releasePreview();
    await page.waitForTimeout(120);
    assert.equal(submissions.filter(body => !body.preview).length, 0);
    assert.equal(await page.locator("dialog.change-review").count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoModule] });
});

test("overlapping route restores cannot let an aborted navigation replace the latest route", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    await page.goto(`${root}?settings=appearance&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#themeSettings h2:focus");
    let requests = 0;
    let firstSeen;
    const firstRequest = new Promise(resolve => { firstSeen = resolve; });
    let releaseGate;
    const gate = new Promise(resolve => { releaseGate = resolve; });
    await page.route("**/api/v1/nodes/peer/modules", async route => {
      requests++;
      if (requests === 1) firstSeen();
      await gate;
      await route.fallback();
    });
    const remote = `${root}?settings=appearance&settingsHub=fixture&settingsNode=peer&settingsMachine=peer`;
    await page.evaluate(url => {
      history.pushState({ orqellaSettingsRoute: true }, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, remote);
    await firstRequest;
    await page.waitForTimeout(80);
    releaseGate();
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator("#railNode").innerText(), "Peer");
    assert.equal(await page.getByRole("heading", { name: "Settings unavailable" }).count(), 0);
    assert.equal(new URL(page.url()).searchParams.get("settingsNode"), "peer");
    assert.equal(new URL(page.url()).searchParams.get("settingsMachine"), "peer");
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    modules: [demoModule, demoPage],
    modulesByNode: { peer: [demoModule, demoPage] },
    nodes: launchNodes,
  });
});

test("in-app route restore rechecks fresh target identity before mounting controls", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    await page.goto(`${root}?settings=appearance&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#themeSettings h2:focus");
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    await page.route("**/api/v1/nodes", route => route.fulfill({ json: [
      { id: "local", name: "Here", online: true, local: true },
      { id: "peer", name: "Peer", online: true, machine_id: "peer-b" },
    ] }));
    const pop = url => page.evaluate(target => {
      history.pushState({ orqellaSettingsRoute: true }, "", target);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, url);
    await pop(`${root}?settings=appearance&settingsHub=fixture&settingsNode=peer&settingsMachine=peer-a`);
    await page.getByRole("heading", { name: "Settings unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /identity has changed/i);
    assert.equal(await page.locator("#settingsView").isVisible(), false);
    assert.equal(await page.locator("#themeSettings").isVisible(), false);
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 0);
    await pop(`${root}?settings=appearance&settingsHub=fixture&settingsNode=peer&settingsMachine=peer-b`);
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator("#railNode").innerText(), "Peer");
    assert.equal(new URL(page.url()).searchParams.get("settingsMachine"), "peer-b");
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    modules: [demoPage],
    modulesByNode: { peer: [demoPage] },
    nodes: [
      { id: "local", name: "Here", online: true, local: true },
      { id: "peer", name: "Peer", online: true, machine_id: "peer-a" },
    ],
  });
});

test("route restore refuses cached identity when fresh inventory fails and retries with retained drafts", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    await page.goto(`${root}?settings=appearance&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#themeSettings h2:focus");
    await page.fill("#themePrompt", "Keep this local draft");
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    let failNodes = true;
    await page.route("**/api/v1/nodes", route => {
      if (failNodes) return route.fulfill({ status: 503, json: { error: "inventory unavailable" } });
      return route.fallback();
    });
    await page.evaluate(url => {
      history.pushState({ orqellaSettingsRoute: true }, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, `${root}?settings=modules&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.getByRole("heading", { name: "Settings unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /could not refresh computers.*try again/i);
    assert.equal(await page.locator("#settingsRetry:focus").count(), 1);
    assert.equal(await page.locator("#settingsView").isVisible(), false);
    assert.equal(await page.locator("#appsPanel").count(), 0);
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 0);
    assert.equal(await page.evaluate(() => document.getElementById("themePrompt")?.isConnected === true &&
      document.getElementById("themePrompt").value), "Keep this local draft");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "modules");
    assert.deepEqual(writes, []);
    failNodes = false;
    await page.click("#settingsRetry");
    await page.waitForSelector("#settingsPanel h2:focus");
    assert.equal((await page.locator("#settingsPanel h2:focus").innerText()).trim(), "Apps");
    assert.equal(await page.locator("#settingsView").isVisible(), true);
    assert.equal(await page.locator("#appsPanel").isVisible(), true);
    assert.equal(await page.evaluate(() => document.getElementById("themePrompt")?.isConnected === true &&
      document.getElementById("themePrompt").value), "Keep this local draft");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "modules");
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("Browse apps route restore refuses cached identity on fresh inventory failure and retries with retained drafts", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    const canonical = `${root}?browse=apps&browseHub=fixture&browseNode=local&browseMachine=fixture`;
    await page.goto(canonical);
    await page.waitForSelector("#catalogPanel h2:focus");
    await page.evaluate(() => { document.getElementById("installPath").value = "git+https://example.test/retained-browse.git"; });
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    let failNodes = true;
    await page.route("**/api/v1/nodes", route => {
      if (failNodes) return route.fulfill({ status: 503, json: { error: "inventory unavailable" } });
      return route.fallback();
    });
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    await page.evaluate(url => {
      history.pushState({ orqellaSettingsRoute: true }, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, canonical);
    await page.getByRole("heading", { name: "Browse apps unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /could not refresh computers.*try again/i);
    assert.equal(await page.locator("#browseRetry:focus").count(), 1);
    assert.equal(await page.locator("#catalogView").isVisible(), false);
    assert.equal(await page.locator("[data-install-index]:visible").count(), 0);
    assert.equal(await page.evaluate(() => document.getElementById("installPath")?.isConnected === true &&
      document.getElementById("installPath").value), "git+https://example.test/retained-browse.git");
    assert.deepEqual(writes, []);
    failNodes = false;
    await page.click("#browseRetry");
    await page.waitForSelector("#catalogPanel h2:focus");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    assert.equal(await page.inputValue("#installPath"), "git+https://example.test/retained-browse.git");
    assert.equal(new URL(page.url()).searchParams.get("browse"), "apps");
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("a stale rejected inventory refresh cannot overwrite a newer route", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    await page.goto(`${root}?settings=appearance&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#themeSettings h2:focus");
    let firstSeen;
    const firstRequest = new Promise(resolve => { firstSeen = resolve; });
    let releaseFirst;
    const gate = new Promise(resolve => { releaseFirst = resolve; });
    let calls = 0;
    await page.route("**/api/v1/nodes", async route => {
      calls++;
      if (calls === 1) {
        firstSeen();
        await gate;
        await route.fulfill({ status: 503, json: { error: "inventory unavailable" } }).catch(() => {});
        return;
      }
      await route.fallback();
    });
    const pop = target => page.evaluate(url => {
      history.pushState({ orqellaSettingsRoute: true }, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, target);
    await pop(`${root}?settings=modules&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await firstRequest;
    await pop(`${root}?settings=about&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#aboutPanel h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "about");
    releaseFirst();
    await page.waitForTimeout(150);
    assert.equal(await page.getByRole("heading", { name: "Settings unavailable" }).count(), 0);
    assert.equal(await page.locator("#aboutPanel").isVisible(), true);
    assert.equal(await page.locator("#appsPanel").count(), 0);
    assert.equal(new URL(page.url()).searchParams.get("settings"), "about");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("cross-node route restores switch machines and superseded switches cannot mutate a newer route", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    await page.goto(`${root}?settings=appearance&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#themeSettings h2:focus");
    let peerSeen;
    const peerRequest = new Promise(resolve => { peerSeen = resolve; });
    let releasePeer;
    const peerGate = new Promise(resolve => { releasePeer = resolve; });
    await page.route("**/api/v1/nodes/peer/modules", async route => {
      peerSeen();
      await peerGate;
      await route.fallback().catch(() => {});
    });
    const pop = target => page.evaluate(url => {
      history.pushState({ orqellaSettingsRoute: true }, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, target);
    await pop(`${root}?settings=appearance&settingsHub=fixture&settingsNode=peer&settingsMachine=peer`);
    await peerRequest;
    await pop(`${root}?settings=about&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
    await page.waitForSelector("#aboutPanel h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "about");
    releasePeer();
    await page.waitForTimeout(150);
    assert.equal(await page.locator("#railNode").innerText(), "Here");
    assert.equal(await page.evaluate(() => OrqellaStore.storage().getItem("orqella.node")), "local");
    assert.equal(await page.locator("#aboutPanel").isVisible(), true);
    assert.equal(await page.getByRole("heading", { name: "Settings unavailable" }).count(), 0);
    assert.equal(new URL(page.url()).searchParams.get("settings"), "about");
    assert.equal(new URL(page.url()).searchParams.get("settingsNode"), "local");
    await page.unroute("**/api/v1/nodes/peer/modules");
    await pop(`${root}?settings=appearance&settingsHub=fixture&settingsNode=peer&settingsMachine=peer`);
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator("#railNode").innerText(), "Peer");
    assert.equal(await page.evaluate(() => OrqellaStore.storage().getItem("orqella.node")), "peer");
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("settingsNode"), "peer");
    assert.equal(url.searchParams.get("settingsMachine"), "peer");
    assert.equal(await page.locator("#settingsView").isVisible(), true);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    modules: [demoPage],
    modulesByNode: { peer: [demoPage] },
    nodes: launchNodes,
  });
});

test("every settings page deep-links and reloads without a full settings-root loss", { skip: domSkip }, async () => {
  const pages = [
    ["general", "General"], ["appearance", "Appearance"], ["modules", "Apps"],
    ["dashboards", "Dashboards"], ["agents", "Agents"], ["computers", "Computers"],
    ["access", "Access & devices"], ["updates", "Updates"], ["backups", "Backups"],
    ["advanced", "Advanced"], ["about", "About Orqella"], ["interfaces", "Shell updates"],
    ["fleet", "Fleet"],
  ];
  await withPage(async (page, errors) => {
    const root = new URL("/", page.url()).href;
    for (const [id, heading] of pages) {
      await page.goto(`${root}?settings=${id}&settingsHub=fixture&settingsNode=local&settingsMachine=fixture`);
      await page.waitForSelector("#settingsPanel h2:focus");
      assert.equal((await page.locator("#settingsPanel h2:focus").innerText()).replace(/ \(\d+\)$/, "").trim(), heading, id);
      assert.equal(new URL(page.url()).searchParams.get("settings"), id);
      assert.equal(await page.locator("#settingsView").isVisible(), true);
      await page.reload();
      await page.waitForSelector("#settingsPanel h2:focus");
      assert.equal((await page.locator("#settingsPanel h2:focus").innerText()).replace(/ \(\d+\)$/, "").trim(), heading, id);
      assert.equal(new URL(page.url()).searchParams.get("settings"), id);
    }
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("settings and Browse apps navigation works by keyboard with focus and Back/Forward", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    await page.locator("#ecoAdd").focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#catalogPanel:visible");
    await page.waitForFunction(() => document.activeElement?.id === "moduleSearch");
    await page.keyboard.type("Demo");
    assert.equal(await page.locator(".module-index-item").count(), 1);
    await page.locator("[data-view='settings']").focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector(".settings-layout:visible");
    await page.locator("#settingsSearch").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.settingsTab), "general");
    const appearance = page.locator("[data-settings-tab='appearance']");
    await appearance.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#themeSettings h2:focus");
    await page.locator("#settingsSearch").focus();
    await page.keyboard.type("fleet");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 1);
    await page.keyboard.press("Enter");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    const interfacesButton = page.locator("[data-updates-open='interfaces']");
    await interfacesButton.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#shellSettings h2:focus");
    const back = page.locator("#interfacesBackToUpdates");
    await back.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await page.goBack();
    await page.waitForSelector("#shellSettings h2:focus");
    await page.goForward();
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });

  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.waitForSelector("#settingsSearch");
    const updates = page.locator("[data-settings-tab='updates']");
    await updates.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    const interfacesButton = page.locator("[data-updates-open='interfaces']");
    await interfacesButton.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#shellSettings h2:focus");
    const back = page.locator("#settingsBack");
    await back.focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await page.locator("#settingsBack").focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#settingsSearch:focus");
    await page.click("[data-view='home']");
    await page.waitForSelector("#ecosystem");
    await page.keyboard.press("Control+k");
    await page.getByRole("searchbox").fill("browse apps");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    await page.waitForFunction(() => document.activeElement?.id === "moduleSearch");
    assert.deepEqual(errors, []);
  }, { viewport: { width: 320, height: 740 }, dashboardHome: false, modules: [demoPage] });
});

test("all settings pages and Browse apps fit 320px with 200% text", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.addStyleTag({ content: "#settingsView, #settingsView *, #catalogView, #catalogView * { font-size: 28px !important; }" });
    assert.equal(await page.locator("#settingsView").isVisible(), true);
    const indexOverflow = await page.evaluate(() => {
      const view = document.querySelector("#settingsView");
      return {
        view: view.scrollWidth - view.clientWidth,
        document: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.ok(indexOverflow.view <= 1, `index #settingsView overflowed by ${indexOverflow.view}px at 320px/200%`);
    assert.ok(indexOverflow.document <= 1, `index document overflowed by ${indexOverflow.document}px at 320px/200%`);
    const ids = ["general", "appearance", "modules", "dashboards", "agents", "computers",
      "access", "updates", "interfaces", "backups", "advanced", "about", "fleet"];
    const measure = (label, viewSelector, panelSelector) => page.evaluate(({ label, viewSelector, panelSelector }) => {
      const view = document.querySelector(viewSelector);
      const panel = document.querySelector(panelSelector);
      const offenders = [...document.querySelectorAll(`${viewSelector} *`)]
        .filter(element => {
          if (!element.getClientRects().length || element.clientWidth <= 0) return false;
          if (getComputedStyle(element).visibility === "hidden") return false;
          return element.scrollWidth > element.clientWidth + 1;
        })
        .map(element => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${typeof element.className === "string" && element.className.trim()
          ? `.${element.className.trim().replace(/\s+/g, ".")}` : ""} (+${element.scrollWidth - element.clientWidth}px)`)
        .slice(0, 8);
      return {
        view: view.scrollWidth - view.clientWidth,
        panel: panel.scrollWidth - panel.clientWidth,
        document: document.documentElement.scrollWidth - window.innerWidth,
        offenders,
      };
    }, { label, viewSelector, panelSelector });
    for (const id of ids) {
      await openSettingsPage(page, id);
      await page.waitForSelector("#settingsPanel:visible");
      assert.equal(await page.locator("#settingsView").isVisible(), true, `${id}: settings view must be visible`);
      const overflow = await measure(id, "#settingsView", "#settingsPanel");
      assert.ok(overflow.view <= 1, `${id} #settingsView overflowed by ${overflow.view}px at 320px/200%: ${overflow.offenders.join(", ")}`);
      assert.ok(overflow.panel <= 1, `${id} #settingsPanel overflowed by ${overflow.panel}px at 320px/200%: ${overflow.offenders.join(", ")}`);
      assert.ok(overflow.document <= 1, `${id} document overflowed by ${overflow.document}px at 320px/200%: ${overflow.offenders.join(", ")}`);
    }
    await openCatalog(page);
    await page.waitForSelector("#moduleIndexSettings:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    assert.equal(await page.locator("#settingsView").isVisible(), false);
    const catalogOverflow = await measure("Browse apps", "#catalogView", "#catalogPanel");
    assert.ok(catalogOverflow.view <= 1, `Browse apps #catalogView overflowed by ${catalogOverflow.view}px at 320px/200%: ${catalogOverflow.offenders.join(", ")}`);
    assert.ok(catalogOverflow.panel <= 1, `Browse apps #catalogPanel overflowed by ${catalogOverflow.panel}px at 320px/200%: ${catalogOverflow.offenders.join(", ")}`);
    assert.ok(catalogOverflow.document <= 1, `Browse apps document overflowed by ${catalogOverflow.document}px at 320px/200%: ${catalogOverflow.offenders.join(", ")}`);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 320, height: 740 }, dashboardHome: false, modules: [demoPage] });
});

test("settings and Browse apps keep page-owned lazy reads", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/history", route => route.fulfill({ json: { events: [], audit_enabled: true } }));
    const requests = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/v1/")) requests.push(path);
    });
    await page.waitForSelector("#ecosystem");
    await page.waitForTimeout(100);
    await page.click("[data-view='settings']");
    await page.waitForSelector(".settings-layout:visible");
    const mark = () => requests.length;
    let since = mark();
    await openSettingsPage(page, "general");
    await page.waitForTimeout(80);
    assert.deepEqual(requests.slice(since).filter(path => /\/(module-index|history|tailnet|shell\/|update\/)/.test(path)), []);
    since = mark();
    await openSettingsPage(page, "access");
    await page.waitForFunction(() => document.querySelector("#tailnetStatusLine")?.textContent !== "Checking…");
    assert.ok(requests.slice(since).some(path => path === "/api/v1/tailnet"));
    assert.deepEqual(requests.slice(since).filter(path => /\/(module-index|history|shell\/|update\/)/.test(path)), []);
    since = mark();
    await openSettingsPage(page, "interfaces");
    await page.waitForFunction(() => document.querySelector("#shellStatusLine")?.textContent?.includes("v0.1.0"));
    assert.ok(requests.slice(since).some(path => path.startsWith("/api/v1/shell/")));
    assert.deepEqual(requests.slice(since).filter(path => /\/(module-index|history|tailnet|update\/)/.test(path)), []);
    since = mark();
    await openSettingsPage(page, "updates");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await page.waitForTimeout(80);
    assert.deepEqual(requests.slice(since).filter(path => /\/(module-index|history|tailnet|shell\/|update\/|nodes)/.test(path)), []);
    since = mark();
    await openCatalog(page);
    await page.waitForSelector(".module-index-item");
    assert.ok(requests.slice(since).some(path => path.endsWith("/module-index")));
    assert.deepEqual(requests.slice(since).filter(path => /\/(history|tailnet|shell\/|update\/)/.test(path)), []);
    since = mark();
    await openSettingsPage(page, "advanced");
    await page.waitForSelector("#advancedPanel:visible");
    await page.waitForTimeout(80);
    assert.deepEqual(requests.slice(since).filter(path => path === "/api/v1/history"), []);
    await page.locator("#changeHistory").getByRole("button", { name: "Show changes" }).click();
    await page.locator("#changeHistory", { hasText: "No recent changes" }).waitFor();
    assert.ok(requests.slice(since).includes("/api/v1/history"));
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("settings pages retain theme and catalog drafts, loading change history only on request", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const calls = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (/\/(module-index|history|tailnet|shell\/(?:peer-)?status)$/.test(path)) calls.push(path);
    });
    await page.route("**/api/v1/history", route => route.fulfill({ json: { events: [], audit_enabled: true } }));
    await page.click("[data-view='settings']");
    assert.equal(await page.locator("#moduleIndexList").count(), 0);
    assert.equal(await page.locator("#tailnetStatusLine").count(), 0);
    await openCatalog(page);
    await page.waitForSelector(".module-index-item");
    await openSettingsPage(page, "appearance");
    await page.fill("#themePrompt", "draft theme");
    await openCatalog(page);
    await page.fill("#moduleSearch", "demo");
    await openSettingsPage(page, "agents");
    await page.fill("#agentCommand", "unsaved command");
    await openSettingsPage(page, "agents");
    assert.equal(await page.locator("#agentCommand").inputValue(), "unsaved command");
    await openSettingsPage(page, "appearance");
    assert.equal(await page.locator("#themePrompt").inputValue(), "draft theme");
    await openSettingsPage(page, "agents");
    assert.equal(await page.locator("#agentCommand").inputValue(), "unsaved command");
    await page.evaluate(() => OrqellaSettings.renderSettings());
    assert.equal(await page.locator("#agentCommand").inputValue(), "unsaved command");
    page.once("dialog", dialog => dialog.dismiss());
    await page.click("#reloadAgent");
    assert.equal(await page.locator("#agentCommand").inputValue(), "unsaved command");
    await openCatalog(page);
    assert.equal(await page.locator("#moduleSearch").inputValue(), "demo");
    assert.deepEqual(calls.slice().sort(), [
      "/api/v1/nodes/local/module-index",
    ]);
    await openSettingsPage(page, "advanced");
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

test("Appearance opens without unrelated reads and retains its editor through refresh and About", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const unrelated = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/\/(module-index|history|tailnet|shell\/(?:peer-)?status)$/.test(path)) unrelated.push(path);
    });
    await page.goto(new URL("/?settings=appearance", page.url()).href);
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator("#generalPanel").count(), 0);
    await page.fill("#themePrompt", "Keep this draft on the serving hub");
    await page.evaluate(() => {
      window.originalThemeEditor = document.getElementById("themePrompt");
      OrqellaSettings.renderSettings();
    });
    assert.equal(await page.evaluate(() => window.originalThemeEditor === document.getElementById("themePrompt")), true);
    await page.click("[data-settings-tab='about']");
    assert.equal(await page.locator("#themeSettings").isVisible(), false);
    assert.equal(new URL(page.url()).searchParams.get("settings"), "about");
    await page.goBack();
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator("#themePrompt").inputValue(), "Keep this draft on the serving hub");
    assert.equal(await page.evaluate(() => window.originalThemeEditor === document.getElementById("themePrompt")), true);
    await page.goForward();
    await page.waitForSelector("#generalSettings h2:focus");
    await page.goBack();
    await page.waitForSelector("#themeSettings h2:focus");
    const bookmark = new URL(page.url());
    assert.equal(bookmark.searchParams.get("settingsHub"), "fixture");
    assert.equal(bookmark.searchParams.get("settingsNode"), "local");
    assert.equal(bookmark.searchParams.get("settingsMachine"), "fixture");
    page.once("dialog", dialog => dialog.accept());
    await page.reload();
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "appearance");
    assert.deepEqual(unrelated, []);
    assert.deepEqual(errors, []);
  });
});

test("settings bookmarks reject a different hub or computer identity without opening replacement controls", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    for (const scope of ["settingsHub=another-hub", "settingsHub=fixture&settingsNode=local&settingsMachine=replaced"]) {
      await page.goto(new URL(`/?settings=catalog&${scope}`, page.url()).href);
      await page.getByRole("heading", { name: "Browse apps unavailable" }).waitFor();
      assert.equal(await page.locator("#moduleIndexSettings").count(), 0);
      assert.equal(await page.locator("#browseHome:focus").count(), 1);
      await page.click("#browseHome");
      await page.waitForSelector("#ecosystem");
      assert.equal(new URL(page.url()).searchParams.has("settings"), false);
      assert.equal(new URL(page.url()).searchParams.has("browse"), false);
    }
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
});

test("settings search finds owning pages without loading them and keeps the active draft", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.goto(new URL("/?settings=appearance", page.url()).href);
    await page.fill("#themePrompt", "Keep this draft");
    const reads = [];
    page.on("request", request => {
      if (/\/(?:tailnet|module-index|history)$/.test(new URL(request.url()).pathname)) reads.push(request.url());
    });
    const search = page.getByRole("searchbox", { name: "Find a setting" });
    await search.fill("Tailscale");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 1);
    assert.equal(await page.locator("[data-settings-tab='access']").isVisible(), true);
    assert.deepEqual(reads, []);
    const status = page.waitForResponse("**/api/v1/tailnet");
    await search.press("Enter");
    await page.waitForSelector("#directSettings h2:focus");
    await status;
    assert.equal(reads.length, 1);
    await search.fill("no such setting");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 0);
    await page.getByRole("status", { name: "" }).filter({ hasText: "No matching settings" }).waitFor();
    await search.press("Escape");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 11);
    await page.click("[data-settings-tab='appearance']");
    assert.equal(await page.inputValue("#themePrompt"), "Keep this draft");
    assert.deepEqual(errors, []);
  });
});

test("Agents links to one app-owned conversation editor and reloads Build settings explicitly", { skip: domSkip }, async () => {
  const harness = { ...demoPage, id: "agent-harness", name: "Agent Harness", has_settings: true,
    config_revision: "workspace-v1", config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } };
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    assert.equal(await page.locator("[data-settings-frame]").count(), 0);
    assert.equal(await page.locator("[data-config-form='agent-harness']").count(), 0);
    const saved = await page.inputValue("#agentCommand");
    await page.fill("#agentCommand", "unsaved custom program");
    await page.click("[data-open-module-details]");
    assert.equal(await page.locator("[data-settings-frame='agent-harness']").count(), 1);
    assert.equal(await page.locator("[data-config-form='agent-harness']").count(), 1);
    await page.click("[data-settings-tab='agents']");
    assert.equal(await page.inputValue("#agentCommand"), "unsaved custom program");
    page.once("dialog", dialog => dialog.accept());
    await page.click("#reloadAgent");
    await page.waitForFunction(expected => document.getElementById("agentCommand").value === expected, saved);
    assert.deepEqual(errors, []);
  }, { modules: [harness], dashboardHome: false });
});

test("phone settings opens an index and keeps drafts through its Back action and browser history", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.click("[data-view='settings']");
    await page.waitForSelector("#settingsSearch");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "index");
    assert.equal(await page.locator("#generalPanel").count(), 0);
    assert.equal(await page.locator("#settingsPages").isVisible(), false);
    await page.fill("#settingsSearch", "theme");
    await page.locator("#settingsSearch").press("Enter");
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator(".settings-tabs").isVisible(), false);
    await page.fill("#themePrompt", "Phone theme draft");
    await page.evaluate(() => { window.phoneThemeDraft = document.getElementById("themePrompt"); });
    await page.click("#settingsBack");
    await page.waitForSelector("#settingsSearch:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "index");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 1);
    await page.locator("#settingsSearch").press("Escape");
    await page.click("[data-settings-tab='dashboards']");
    await page.fill("#newDashboardName", "Phone board draft");
    await page.goBack();
    await page.waitForSelector("#settingsSearch:focus");
    await page.goBack();
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.inputValue("#themePrompt"), "Phone theme draft");
    assert.equal(await page.evaluate(() => window.phoneThemeDraft === document.getElementById("themePrompt")), true);
    await page.goForward();
    await page.waitForSelector("#settingsSearch");
    await page.click("[data-settings-tab='dashboards']");
    assert.equal(await page.inputValue("#newDashboardName"), "Phone board draft");
    await page.click("#settingsBack");
    await page.addStyleTag({ content: ".settings-tab, #settingsSearch { font-size: 26px; }" });
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 11);
    assert.equal(await page.locator("#settingsView").isVisible(), true);
    const indexOverflow = await page.evaluate(() => ({
      view: document.querySelector("#settingsView").scrollWidth - document.querySelector("#settingsView").clientWidth,
      document: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.ok(indexOverflow.view <= 1, `index #settingsView overflowed by ${indexOverflow.view}px`);
    assert.ok(indexOverflow.document <= 1, `index document overflowed by ${indexOverflow.document}px`);
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.click("[data-settings-tab='appearance']");
    assert.equal(await page.locator("#settingsBack").isVisible(), false);
    assert.equal(await page.inputValue("#themePrompt"), "Phone theme draft");
    assert.deepEqual(errors, []);
  }, { viewport: { width: 320, height: 740 }, dashboardHome: false });
});

test("settings pages fit phone and desktop widths and load only their own controls", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    for (const width of [320, 390, 700, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      for (const id of ["general", "appearance", "access", "computers", "updates", "interfaces", "backups", "advanced", "about"]) {
        await openSettingsPage(page, id);
        assert.equal(await page.locator("#settingsPages > section:visible").count(), 1);
        assert.equal(await page.locator("#settingsView").isVisible(), true, `${id}: settings view must be visible`);
        assert.equal(await page.locator("#settingsPanel").isVisible(), true, `${id}: settings panel must be visible`);
        const overflow = await page.evaluate(() => {
          const settings = document.querySelector("#settingsView");
          const panel = document.querySelector("#settingsPanel");
          return {
            settings: settings.scrollWidth - settings.clientWidth,
            panel: panel.scrollWidth - panel.clientWidth,
            document: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        assert.ok(overflow.settings <= 1, `${id} at ${width}px #settingsView overflowed by ${overflow.settings}px`);
        assert.ok(overflow.panel <= 1, `${id} at ${width}px #settingsPanel overflowed by ${overflow.panel}px`);
        assert.ok(overflow.document <= 1, `${id} at ${width}px document overflowed by ${overflow.document}px`);
      }
    }
    assert.deepEqual(errors, []);
  });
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
    assert.deepEqual(await page.evaluate(() => OrqellaStore.loadPagePrefs()), { "peer:demo-index": false });
    await page.click('[data-app-details="repository"] > summary');
    await page.click("[data-open-index]");
    await page.waitForSelector(".module-index-item");
    assert.equal(await page.locator("#moduleSearch").inputValue(), "demo-index");
    assert.equal(await page.evaluate(() => window.originalFrame.isConnected), true);
    await openSettingsPage(page, "modules");
    assert.equal(await page.locator("[data-config-field='title']").inputValue(), "draft");
    assert.equal(await page.locator("[data-page-toggle='demo-index']").isChecked(), false);
    await page.click("#browseModuleIndex");
    assert.equal(await page.locator("#moduleSearch").inputValue(), "demo-index");
    assert.equal(await page.evaluate(() => window.originalFrame.isConnected), true);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    localStorage: { "orqella.node": "peer" },
    nodes: [{ id: "local", name: "test", local: true, online: true }, { id: "peer", name: "Peer", online: true }],
    modulesByNode: { peer: [
      { ...demoModule, name: "Alpha" },
      { ...demoPage, id: "demo-index", source: "index:demo-index", has_settings: true,
        config_revision: "fixture-revision", remote_node: "peer",
        pending_permissions: ["storage"], permissions: ["storage"],
        config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } },
    ] },
  });
});

test("app settings keep the same document and drafts while hidden access is paused", { skip: domSkip }, async () => {
  const editor = { ...demoPage, has_settings: true, config_revision: "config-v1",
    config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } };
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    const sdk = await readFile(sdkFile(), "utf8");
    await page.route("**/m/demo-page/settings*", route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><script>${sdk.replaceAll("</script", "<\\/script")}</script></head>
        <body><textarea id="draft" aria-label="App draft"></textarea><script>
        window.marker = Math.random();
        orqella.onContext(context => { document.body.dataset.paused = String(context.paused === true); });
        orqella.ready(() => { document.body.dataset.ready = "yes"; });
        </script></body></html>`,
    }));
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.selectOption("#settingsModuleSelect", "demo-page");
    const frame = page.frameLocator("[data-settings-frame='demo-page']");
    await frame.locator('body[data-ready="yes"]').waitFor();
    const marker = await frame.locator("body").evaluate(() => window.marker);
    await frame.locator("#draft").fill("private app draft");
    await page.locator("#settingsModulePanel [data-config-field='title']").fill("generic draft");
    await page.click("[data-settings-tab='appearance']");
    await page.waitForFunction(() => document.querySelector("[data-settings-frame='demo-page']")?.isConnected);
    // Inspect the paused, retained document without bringing it back on screen.
    await frame.locator('body[data-paused="true"]').waitFor({ state: "attached" });
    assert.match(await frame.locator("body").evaluate(async () => {
      try { await orqella.call("module.info"); return "unexpected access"; }
      catch (error) { return error.message; }
    }), /paused|disconnected/i);
    await page.click("[data-settings-tab='modules']");
    await frame.locator('body[data-paused="false"]').waitFor();
    await page.evaluate(() => OrqellaSettings.renderSettings());
    assert.equal(await frame.locator("body").evaluate(() => window.marker), marker);
    assert.equal(await frame.locator("#draft").inputValue(), "private app draft");
    assert.equal(await page.locator("#settingsModulePanel [data-config-field='title']").inputValue(), "generic draft");
    await page.selectOption("#settingsModuleSelect", "other");
    await page.selectOption("#settingsModuleSelect", "demo-page");
    assert.equal(await frame.locator("body").evaluate(() => window.marker), marker);
    assert.equal(await frame.locator("#draft").inputValue(), "private app draft");
    assert.equal(new URL(page.url()).searchParams.get("settingsApp"), "demo-page");
    for (const view of ["home", "build", "home"]) {
      await page.click(`[data-view='${view}']`);
      await frame.locator('body[data-paused="true"]').waitFor({ state: "attached" });
      assert.equal(await page.locator("#settingsView").isVisible(), false);
      await page.click("[data-view='settings']");
      await page.click("[data-settings-tab='modules']");
      await frame.locator('body[data-paused="false"]').waitFor();
      assert.equal(await frame.locator("body").evaluate(() => window.marker), marker);
      assert.equal(await frame.locator("#draft").inputValue(), "private app draft");
      assert.equal(await page.locator("#settingsModulePanel [data-config-field='title']").inputValue(), "generic draft");
    }
    await page.click(".brand");
    await page.waitForSelector("#ecosystem:visible");
    await page.click("#ecoAdd");
    await page.waitForSelector("#catalogPanel:visible");
    assert.equal(await page.locator("#catalogView").isVisible(), true);
    assert.equal(await page.locator("#settingsView").isVisible(), false);
    await frame.locator('body[data-paused="true"]').waitFor({ state: "attached" });
    assert.equal(await page.evaluate(() => document.querySelector("[data-settings-frame='demo-page']")?.isConnected), true);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await frame.locator('body[data-paused="false"]').waitFor();
    assert.equal(await frame.locator("body").evaluate(() => window.marker), marker);
    assert.equal(await frame.locator("#draft").inputValue(), "private app draft");
    assert.equal(await page.locator("#settingsModulePanel [data-config-field='title']").inputValue(), "generic draft");
    await page.click("[data-open='demo-page']");
    await page.waitForSelector("#moduleHost");
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    assert.equal(await frame.locator("body").evaluate(() => window.marker), marker);
    assert.equal(await frame.locator("#draft").inputValue(), "private app draft");
    assert.deepEqual(errors, []);
  }, { modules: [editor, { ...demoPage, id: "other", name: "Other" }], dashboardHome: false });
});

test("target changes guard retained app settings documents and purge them when accepted", { skip: domSkip }, async () => {
  const editor = { ...demoPage, has_settings: true };
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    const sdk = await readFile(sdkFile(), "utf8");
    await page.route("**/m/demo-page/settings*", route => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><script>${sdk.replaceAll("</script", "<\\/script")}</script></head>
        <body><textarea id="draft" aria-label="App draft"></textarea><script>
        window.marker = Math.random();
        orqella.ready(() => { document.body.dataset.ready = "yes"; });
        </script></body></html>`,
    }));
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const frame = page.frameLocator("[data-settings-frame='demo-page']");
    await frame.locator('body[data-ready="yes"]').waitFor();
    const marker = await frame.locator("body").evaluate(() => window.marker);
    await frame.locator("#draft").fill("iframe-only draft");
    await page.evaluate(() => { window.__settingsFrame = document.querySelector("[data-settings-frame='demo-page']"); });
    page.once("dialog", dialog => {
      assert.match(dialog.message(), /Settings drafts.*app settings documents will close/);
      dialog.dismiss();
    });
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.locator("#toasts", { hasText: "Machine switch cancelled. Your Settings drafts are unchanged." }).waitFor();
    assert.equal(await page.textContent("#railNode"), "Here");
    assert.equal(await page.evaluate(() => window.__settingsFrame.isConnected), true);
    assert.equal(await frame.locator("body").evaluate(() => window.marker), marker);
    assert.equal(await frame.locator("#draft").inputValue(), "iframe-only draft");
    page.once("dialog", dialog => dialog.accept());
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.waitForFunction(() => document.querySelector("#railNode")?.textContent === "Peer");
    await page.waitForSelector("#settingsModuleSelect");
    assert.equal(await page.evaluate(() => window.__settingsFrame.isConnected), false);
    assert.equal(await page.locator("[data-settings-frame='demo-page']").count(), 0);
    assert.equal(await page.locator("#settingsModuleSelect").inputValue(), "demo-page");
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    modules: [editor],
    modulesByNode: { peer: [demoPage] },
    nodes: launchNodes,
  });
});

test("a changed saved app configuration retains its draft and requires an explicit reload", { skip: domSkip }, async () => {
  const editor = { ...demoPage, config_revision: "config-v1", config: { title: "Original" },
    config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } };
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.fill("[data-config-field='title']", "Local draft");
    const newer = { ...editor, config_revision: "config-v2", config: { title: "Saved elsewhere" } };
    await page.route("**/nodes/local/modules", route => route.fulfill({ json: [newer] }));
    const writes = [];
    await page.route("**/nodes/local/modules/demo-page/checkpoint", route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, module: newer } });
    });
    // A normal inventory refresh after another operation discovers the edit.
    await page.click('[data-app-details="repository"] > summary');
    page.once("dialog", dialog => dialog.accept("Checkpoint"));
    await page.click("[data-git-checkpoint]");
    const reload = page.getByRole("button", { name: "Reload app settings", exact: true });
    await reload.waitFor();
    assert.equal(await page.inputValue("[data-config-field='title']"), "Local draft");
    assert.equal(await page.locator("[data-config-form] button[type=submit]").isDisabled(), true);
    page.once("dialog", dialog => dialog.dismiss());
    await reload.click();
    assert.equal(await page.inputValue("[data-config-field='title']"), "Local draft");
    page.once("dialog", dialog => dialog.accept());
    await reload.click();
    assert.equal(await page.inputValue("[data-config-field='title']"), "Saved elsewhere");
    assert.equal(await page.locator("[data-config-form] button[type=submit]").isEnabled(), true);
    assert.deepEqual(writes, [{ message: "Checkpoint" }]);
    assert.deepEqual(errors, []);
  }, { modules: [editor], dashboardHome: false });
});

test("Settings drafts survive Home, guard target changes, and clear at session end", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    await page.fill("#agentCommand", "private settings draft");
    await page.click(".brand");
    const unload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    assert.equal(await unload(), false);
    assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("private settings draft")), false);
    page.once("dialog", dialog => dialog.dismiss());
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.getByText("Machine switch cancelled. Your Settings drafts are unchanged.").waitFor();
    assert.equal(await page.textContent("#railNode"), "Here");
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    assert.equal(await page.inputValue("#agentCommand"), "private settings draft");
    page.once("dialog", dialog => dialog.accept());
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.locator("#railNode", { hasText: "Peer" }).waitFor();
    assert.notEqual(await page.inputValue("#agentCommand"), "private settings draft");
    assert.equal(await unload(), true);
    await page.click("[data-settings-tab='appearance']");
    await page.fill("#themePrompt", "another private draft");
    await page.click(".brand");
    assert.equal(await unload(), false);
    await page.evaluate(() => OrqellaSettings.endSession());
    assert.equal(await page.locator("#settingsView").textContent(), "");
    assert.equal(await unload(), true);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], nodes: launchNodes });
});

test("app settings keep diagnostics behind details and read logs only on request", { skip: domSkip }, async () => {
  const editor = { ...demoPage, backend: "sidecar", backend_command: ["fixture-program"],
    config_revision: "settings-v1", config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } };
  await withPage(async (page, errors) => {
    let logs = 0;
    await page.route("**/modules/demo-page/log", route => {
      logs++;
      return route.fulfill({ json: { module: "demo-page", text: "fixture log output" } });
    });
    await page.click("[data-view='settings']");
    await openSettingsPage(page, "modules");
    await page.fill("[data-config-field='title']", "Draft preference");
    assert.equal(await page.locator("[data-app-details][open]").count(), 0);
    assert.equal(await page.locator("[data-git-checkpoint]").isVisible(), false);
    assert.equal(await page.locator("[data-remove]").isVisible(), false);
    assert.equal(await page.locator("[data-sidecar-log]").isVisible(), false);
    await page.click('[data-app-details="troubleshooting"] > summary');
    assert.equal(logs, 0);
    await page.click("[data-sidecar-log]");
    await page.locator("[data-sidecar-log-panel]", { hasText: "fixture log output" }).waitFor();
    assert.equal(logs, 1);
    await page.click(".brand");
    await page.click("[data-view='settings']");
    await openSettingsPage(page, "modules");
    assert.equal(await page.inputValue("[data-config-field='title']"), "Draft preference");
    assert.equal(await page.locator('[data-app-details="troubleshooting"]').getAttribute("open"), "");
    assert.equal(logs, 1);
    assert.equal(await page.locator("#settingsView").isVisible(), true);
    assert.equal(await page.locator("#settingsPanel").isVisible(), true);
    const detailOverflow = await page.evaluate(() => {
      const view = document.querySelector("#settingsView");
      const panel = document.querySelector("#settingsPanel");
      return {
        view: view.scrollWidth - view.clientWidth,
        panel: panel.scrollWidth - panel.clientWidth,
        document: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.ok(detailOverflow.view <= 1, `app detail #settingsView overflowed by ${detailOverflow.view}px`);
    assert.ok(detailOverflow.panel <= 1, `app detail #settingsPanel overflowed by ${detailOverflow.panel}px`);
    assert.ok(detailOverflow.document <= 1, `app detail document overflowed by ${detailOverflow.document}px`);
    assert.deepEqual(errors, []);
  }, { modules: [editor], dashboardHome: false, viewport: { width: 320, height: 740 } });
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
    await page.click("[data-settings-tab='appearance']");
    await page.click("[data-settings-tab='dashboards']");
    assert.equal(await page.locator("#newDashboardName").inputValue(), "Draft");
    assert.equal(await page.locator(name).inputValue(), "Local edit");
    assert.deepEqual(errors, []);
  });
});

test("settings sidebar renders small appearance and about pages", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.waitForSelector("[data-settings-tab='general']");
    assert.equal(await page.locator("[data-settings-tab]").count(), 11);
    assert.equal(await page.locator("#generalSettings").count(), 0);
    assert.equal(await page.locator("#daemonSettings, #updateSettings, #linkSettings, #peerSettings").count(), 0);
    assert.equal(await page.locator(".module-index-item").count(), 0);
    assert.equal(await page.locator("#auditToggle").count(), 0);
    await openSettingsPage(page, "interfaces");
    await page.waitForFunction(() =>
      document.querySelector("#shellStatusLine")?.textContent?.includes("v0.1.0")
    );
    assert.equal(await page.locator("#shellUpdate").isVisible(), true);
    await page.click("[data-settings-tab='about']");
    assert.equal(await page.locator("#generalSettings").isVisible(), true);
    assert.equal(await page.locator("#auditToggle").count(), 0);
    await page.click("[data-settings-tab='advanced']");
    assert.equal(await page.locator("#auditToggle").isVisible(), true);
    assert.equal(await page.locator("#machineSettings").isVisible(), false);
    await page.click("[data-settings-tab='dashboards']");
    await page.waitForSelector("[data-settings-tab='dashboards'].active");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("[data-settings-tab='modules'].active");
    assert.deepEqual(errors, []);
  });
});

test("settings navigation groups pages and hides empty groups during search", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.waitForSelector("[data-settings-tab='updates']");
    assert.deepEqual(await page.locator(".settings-nav-label:visible").evaluateAll(labels =>
      labels.map(label => label.textContent.trim())), ["Your experience", "Workspace", "System"]);
    const groupTabs = group => page.locator(`[data-settings-group='${group}'] [data-settings-tab]`)
      .evaluateAll(buttons => buttons.map(button => [button.dataset.settingsTab, button.textContent.trim()]));
    assert.deepEqual(await groupTabs("experience"), [["general", "General"], ["appearance", "Appearance"]]);
    assert.deepEqual(await groupTabs("workspace"), [["modules", "Apps"], ["dashboards", "Boards"], ["agents", "Agents"]]);
    assert.deepEqual(await groupTabs("system"), [
      ["computers", "Computers"], ["access", "Access & devices"], ["updates", "Updates"],
      ["backups", "Backups"], ["advanced", "Advanced"],
    ]);
    assert.equal(await page.locator("[data-settings-group='footer'] [data-settings-tab='about']").count(), 1);
    assert.equal(await page.locator("[data-settings-tab='catalog'], [data-settings-tab='interfaces'], [data-settings-tab='fleet']").count(), 0);
    const search = page.locator("#settingsSearch");
    await search.fill("fleet");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 1);
    assert.equal(await page.locator("[data-settings-tab='updates']").isVisible(), true);
    assert.deepEqual(await page.locator(".settings-nav-label:visible").evaluateAll(labels =>
      labels.map(label => label.textContent.trim())), ["System"]);
    assert.equal(await page.locator("[data-settings-group='footer']").isVisible(), false);
    await search.press("Enter");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal((await page.locator("#updatesLandingPanel h2").innerText()).trim(), "Updates");
    await search.fill("interface updates");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 1);
    assert.equal(await page.locator("[data-settings-tab='updates']").isVisible(), true);
    await search.press("Enter");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await search.fill("theme");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 1);
    assert.equal(await page.locator("[data-settings-tab='appearance']").isVisible(), true);
    assert.deepEqual(await page.locator(".settings-nav-label:visible").evaluateAll(labels =>
      labels.map(label => label.textContent.trim())), ["Your experience"]);
    await search.fill("no such setting");
    assert.equal(await page.locator(".settings-nav-label:visible").count(), 0);
    assert.equal(await page.locator("[data-settings-group]:visible").count(), 0);
    assert.equal(await page.locator("#settingsSearchStatus").isVisible(), true);
    await search.press("Escape");
    assert.equal(await page.locator("[data-settings-tab]:visible").count(), 11);
    assert.equal(await page.locator(".settings-nav-label:visible").count(), 3);
    assert.deepEqual(errors, []);
  });
});

test("Updates landing scopes actions and loads update data only on drilldown", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    const requests = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/v1/")) requests.push(path);
    });
    await page.click("[data-settings-tab='updates']");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal((await page.locator("#updatesLandingPanel h2").innerText()).trim(), "Updates");
    await page.waitForTimeout(120);
    const lazy = requests.filter(path => /^\/api\/v1\/(?:nodes(?:\/|$)|shell(?:\/|$)|update(?:\/|$)|module-index(?:\/|$))/.test(path));
    assert.deepEqual(lazy, []);
    assert.equal(await page.locator("#machineSettings, #shellSettings, #fleetTable, #shellStatusLine, #fleetSearch").count(), 0);
    for (const action of ["computers", "interfaces", "fleet"]) {
      const card = page.locator(`[data-updates-action='${action}']`);
      assert.equal(await card.isVisible(), true);
      assert.equal(await card.locator("button").count(), 1);
    }
    const computers = await page.locator("[data-updates-action='computers']").innerText();
    assert.match(computers, /Per computer/i);
    assert.match(computers, /restart Orqella.*apps.*Terminal sessions.*save work/is);
    const interfaces = await page.locator("[data-updates-action='interfaces']").innerText();
    assert.match(interfaces, /Serving hub/i);
    assert.match(interfaces, /daemon keeps running.*unsaved work.*finish or copy drafts/is);
    const fleet = await page.locator("[data-updates-action='fleet']").innerText();
    assert.match(fleet, /Each target computer/i);
    assert.match(fleet, /background program.*individual review/is);
    await page.click("[data-updates-open='computers']");
    await page.waitForSelector("#machineSettings h2:focus");
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "false");
    await page.click("[data-settings-tab='updates']");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await page.click("[data-updates-open='interfaces']");
    await page.waitForSelector("#shellSettings h2:focus");
    await page.waitForFunction(() => document.querySelector("#shellStatusLine")?.textContent?.includes("v0.1.0"));
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "page");
    assert.equal(await page.locator("#interfacesBackToUpdates").isVisible(), true);
    assert.equal(await page.locator("#interfacesBackToUpdates").getAttribute("aria-label"), "Back to Updates");
    assert.equal(await page.locator("#shellSettings").count(), 1);
    assert.ok(requests.includes("/api/v1/shell/status"), "interfaces drilldown owns the shell status read");
    await page.click("#interfacesBackToUpdates");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "page");
    const fleetRead = page.waitForRequest(request => new URL(request.url()).pathname === "/api/v1/nodes");
    await page.click("[data-updates-open='fleet']");
    await fleetRead;
    await page.waitForSelector("#fleetTable");
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "page");
    assert.equal(await page.locator("#fleetBackToUpdates").isVisible(), true);
    assert.equal(await page.locator("#fleetBackToUpdates").getAttribute("aria-label"), "Back to Updates");
    assert.equal(await page.locator("[data-back-to-updates]:visible").count(), 1);
    assert.equal(await page.locator("#fleetTable").count(), 1);
    await page.click("#fleetBackToUpdates");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage], nodes: launchNodes });
});

test("Updates drilldowns keep deep links, history, retained editors and phone Back through Updates", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    await page.fill("#agentCommand", "Keep agent editor across Updates");
    await page.evaluate(() => { window.__agentEditor = document.getElementById("agentCommand"); });
    await page.click("[data-settings-tab='updates']");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await page.click("[data-updates-open='interfaces']");
    await page.waitForSelector("#shellSettings h2:focus");
    assert.equal(await page.locator("#updatesLandingPanel").isVisible(), false);
    await page.click("#interfacesBackToUpdates");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal(await page.locator("#updatesLandingPanel").isVisible(), true);
    await page.click("[data-settings-tab='agents']");
    await page.waitForSelector("#settingsPanel h2:focus");
    assert.equal(await page.locator("#agentCommand").inputValue(), "Keep agent editor across Updates");
    assert.equal(await page.evaluate(() => window.__agentEditor === document.getElementById("agentCommand")), true);
    await page.click("[data-settings-tab='updates']");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "updates");
    await page.goto(new URL("/?settings=interfaces", page.url()).href);
    await page.waitForSelector("#shellSettings h2:focus");
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "page");
    assert.equal(await page.locator("#interfacesBackToUpdates").isVisible(), true);
    await page.click("#interfacesBackToUpdates");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "updates");
    await page.goBack();
    await page.waitForSelector("#shellSettings h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "interfaces");
    await page.goto(new URL("/?settings=interface", page.url()).href);
    await page.waitForSelector("#shellSettings h2:focus");
    await page.goto(new URL("/?settings=fleet", page.url()).href);
    await page.waitForSelector("#settingsPanel h2:focus");
    assert.equal((await page.locator("#settingsPanel h2").innerText()).trim(), "Fleet");
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "page");
    assert.equal(await page.locator("#fleetBackToUpdates").isVisible(), true);
    assert.equal(await page.locator("[data-back-to-updates]:visible").count(), 1);
    await page.click("#fleetBackToUpdates");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.deepEqual(errors, []);
  }, { modules: [demoPage], dashboardHome: false });
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.waitForSelector("#settingsSearch");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "index");
    await page.addStyleTag({ content: "#settingsView, #settingsView * { font-size: 28px !important; }" });
    const assertPhoneSettingsFit = async (label, expectPanel) => {
      assert.equal(await page.locator("#settingsView").isVisible(), true, `${label}: settings view must be visible`);
      if (expectPanel) assert.equal(await page.locator("#settingsPanel").isVisible(), true, `${label}: settings panel must be visible`);
      const overflow = await page.evaluate(() => {
        const view = document.querySelector("#settingsView");
        const panel = document.querySelector("#settingsPanel");
        return {
          view: view.scrollWidth - view.clientWidth,
          panel: panel && panel.getClientRects().length ? panel.scrollWidth - panel.clientWidth : 0,
          document: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      assert.ok(overflow.view <= 1, `${label} #settingsView overflowed by ${overflow.view}px at 320px with 200% text`);
      assert.ok(overflow.panel <= 1, `${label} #settingsPanel overflowed by ${overflow.panel}px at 320px with 200% text`);
      assert.ok(overflow.document <= 1, `${label} document overflowed by ${overflow.document}px at 320px with 200% text`);
    };
    await assertPhoneSettingsFit("index", false);
    await page.click("[data-settings-tab='updates']");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "updates");
    await assertPhoneSettingsFit("Updates", true);
    await page.click("[data-updates-open='interfaces']");
    await page.waitForSelector("#shellSettings h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "interfaces");
    await assertPhoneSettingsFit("Interfaces", true);
    assert.equal(await page.locator("[data-settings-tab='updates']").getAttribute("aria-current"), "page");
    assert.equal(await page.locator("#settingsBack").isVisible(), true);
    assert.equal(await page.locator("#interfacesBackToUpdates").isVisible(), true);
    await page.click("#settingsBack");
    await page.waitForSelector("#updatesLandingPanel h2:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "updates");
    await page.click("#settingsBack");
    await page.waitForSelector("#settingsSearch:focus");
    assert.equal(new URL(page.url()).searchParams.get("settings"), "index");
    assert.deepEqual(errors, []);
  }, { viewport: { width: 320, height: 740 }, modules: [demoPage], dashboardHome: false });
});

test("settings search aliases map modules, dashboards and daemon to their exact pages", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    const search = page.locator("#settingsSearch");
    for (const [query, id, label] of [
      ["modules", "modules", "Apps"],
      ["dashboards", "dashboards", "Boards"],
      ["daemon", "about", "About Orqella"],
    ]) {
      await search.fill(query);
      const visible = page.locator("[data-settings-tab]:visible");
      assert.equal(await visible.count(), 1, query);
      assert.equal(await visible.getAttribute("data-settings-tab"), id, query);
      assert.equal((await visible.innerText()).trim(), label, query);
    }
    await search.fill("daemon");
    await search.press("Enter");
    await page.waitForSelector("#settingsPanel h2:focus");
    assert.equal((await page.locator("#settingsPanel h2").innerText()).trim(), "About Orqella");
    assert.deepEqual(errors, []);
  });
});

test("Apps picker filters names and IDs locally and retains selection, draft and query", { skip: domSkip }, async () => {
  const modules = [
    { ...demoPage, id: "alpha-tool", name: "Alpha Tool", has_settings: false, config_revision: "v1",
      config: { title: "Alpha" }, config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } },
    { ...demoPage, id: "beta-notes", name: "Beta Notes", has_settings: false, config_revision: "v1",
      config: { title: "Beta" }, config_schema: { fields: [{ key: "title", type: "text", label: "Title" }] } },
    { ...demoPage, id: "gamma-view", name: "Gamma View", has_settings: false },
  ];
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsAppSearch");
    const search = page.getByRole("searchbox", { name: "Search apps by name or ID" });
    const select = page.locator("#settingsModuleSelect");
    await select.selectOption("beta-notes");
    await page.fill("#settingsModulePanel [data-config-field='title']", "Retained beta draft");
    const reads = [];
    page.on("request", request => {
      if (new URL(request.url()).pathname.startsWith("/api/v1/")) reads.push(request.url());
    });
    const optionValues = () => select.locator("option").evaluateAll(options => options.map(option => option.value));
    await search.fill("alpha-tool");
    assert.ok((await optionValues()).includes("alpha-tool"));
    assert.ok((await optionValues()).includes("beta-notes"));
    assert.equal((await optionValues()).includes("gamma-view"), false);
    await search.fill("Gamma");
    assert.ok((await optionValues()).includes("gamma-view"));
    await search.fill("no-such-app");
    assert.equal(await select.inputValue(), "beta-notes");
    assert.ok(await page.locator("#settingsModulePanel").isVisible());
    assert.equal(await page.locator("#settingsModulePanel [data-config-field='title']").inputValue(), "Retained beta draft");
    assert.equal(await page.locator("#settingsAppSearchStatus").isVisible(), true);
    assert.match(await page.locator("#settingsAppSearchStatus").innerText(), /No apps match.*current app stays selected/i);
    assert.deepEqual(reads, []);
    await search.fill("gamma-view");
    await page.evaluate(() => OrqellaSettings.renderSettingsModules());
    assert.equal(await search.inputValue(), "gamma-view");
    assert.equal(await select.inputValue(), "beta-notes");
    assert.equal(await page.locator("#settingsModulePanel [data-config-field='title']").inputValue(), "Retained beta draft");
    await page.click("[data-settings-tab='appearance']");
    await page.click("[data-settings-tab='modules']");
    assert.equal(await page.locator("#settingsAppSearch").inputValue(), "gamma-view");
    await page.click(".brand");
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    assert.equal(await page.locator("#settingsAppSearch").inputValue(), "gamma-view");
    assert.equal(await select.inputValue(), "beta-notes");
    assert.equal(await page.locator("#settingsModulePanel [data-config-field='title']").inputValue(), "Retained beta draft");
    assert.deepEqual(errors, []);
  }, { modules, dashboardHome: false });
});

test("Agents and Apps expose one page heading and fit 320px with 200% text", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const assertSettingsFit = async (label) => {
      assert.equal(await page.locator("#settingsView").isVisible(), true, `${label}: settings view must be visible`);
      assert.equal(await page.locator("#settingsPanel").isVisible(), true, `${label}: settings panel must be visible`);
      const overflow = await page.evaluate(() => {
        const settings = document.querySelector("#settingsView");
        const panel = document.querySelector("#settingsPanel");
        const root = document.documentElement;
        const offenders = [...document.querySelectorAll("#settingsView *")]
          .filter(element => {
            if (!element.getClientRects().length || element.clientWidth <= 0) return false;
            if (getComputedStyle(element).visibility === "hidden") return false;
            return element.scrollWidth > element.clientWidth + 1;
          })
          .map(element => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${typeof element.className === "string" && element.className.trim()
            ? `.${element.className.trim().replace(/\s+/g, ".")}` : ""} (+${element.scrollWidth - element.clientWidth}px)`)
          .slice(0, 8);
        return {
          settings: settings.scrollWidth - settings.clientWidth,
          panel: panel.scrollWidth - panel.clientWidth,
          document: root.scrollWidth - window.innerWidth,
          offenders,
        };
      });
      assert.ok(overflow.settings <= 1, `${label} #settingsView overflowed by ${overflow.settings}px at 320px with 200% text: ${overflow.offenders.join(", ")}`);
      assert.ok(overflow.panel <= 1, `${label} #settingsPanel overflowed by ${overflow.panel}px at 320px with 200% text: ${overflow.offenders.join(", ")}`);
      assert.ok(overflow.document <= 1, `${label} document overflowed by ${overflow.document}px at 320px with 200% text: ${overflow.offenders.join(", ")}`);
    };
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    await page.waitForSelector("#settingsPanel h2:focus");
    assert.equal((await page.locator("#settingsPanel h2").innerText()).trim(), "Agents");
    assert.equal(await page.locator("#settingsPanel h2").count(), 1);
    const agentHeadings = await page.locator("#settingsPanel h3:visible").allInnerTexts();
    assert.ok(agentHeadings.some(text => text.trim() === "Defaults"));
    assert.ok(agentHeadings.some(text => text.trim() === "Workspace"));
    await page.addStyleTag({ content: "#settingsView, #settingsView * { font-size: 28px !important; }" });
    await assertSettingsFit("Agents");
    await page.click("#settingsBack");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsPanel h2:focus");
    assert.equal((await page.locator("#settingsPanel h2").innerText()).trim(), "Apps");
    assert.equal(await page.locator("#settingsPanel h2").count(), 1);
    const appHeadings = await page.locator("#settingsPanel h3:visible").allInnerTexts();
    assert.ok(appHeadings.some(text => text.trim() === "Demo page"));
    await assertSettingsFit("Apps");
    await page.click("#settingsBack");
    await page.click("[data-settings-tab='general']");
    await assertSettingsFit("General");
    assert.deepEqual(errors, []);
  }, { viewport: { width: 320, height: 740 }, modules: [demoPage], dashboardHome: false });
});

test("General startup preference saves without navigation and reverts on failure", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForFunction(() => !!window.OrqellaStore);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='agents']");
    await page.fill("#agentCommand", "Retain through startup change");
    await page.click("[data-settings-tab='general']");
    const select = page.getByLabel("When opening Orqella");
    assert.equal(await select.inputValue(), "resume");
    assert.equal(await page.evaluate(() => OrqellaStore.loadStartupMode()), "resume");
    const marker = await page.evaluate(() => {
      window.__documentMarker = crypto.randomUUID();
      return window.__documentMarker;
    });
    const urlBefore = page.url();
    await select.selectOption("home");
    await page.waitForFunction(() => document.querySelector("#startupModeStatus")?.textContent.includes("Startup preference saved"));
    assert.equal(await select.inputValue(), "home");
    assert.equal(await page.evaluate(() => OrqellaStore.loadStartupMode()), "home");
    assert.equal(page.url(), urlBefore);
    assert.equal(await page.evaluate(() => window.__documentMarker), marker);
    assert.equal(await page.locator("#generalPanel").isVisible(), true);
    await page.evaluate(() => {
      window.__originalStorageSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function() { throw new Error("storage unavailable"); };
    });
    await select.selectOption("resume");
    assert.equal(await select.inputValue(), "home");
    assert.match(await page.locator("#startupModeStatus").innerText(), /Could not save.*not changed/i);
    await page.locator("#toasts", { hasText: "Startup preference not saved" }).waitFor();
    assert.equal(await page.evaluate(() => OrqellaStore.loadStartupMode()), "home");
    assert.equal(page.url(), urlBefore);
    assert.equal(await page.evaluate(() => window.__documentMarker), marker);
    await page.evaluate(() => {
      Storage.prototype.setItem = window.__originalStorageSetItem;
      delete window.__originalStorageSetItem;
    });
    await select.selectOption("resume");
    await page.waitForFunction(() => document.querySelector("#startupModeStatus")?.textContent.includes("Startup preference saved") &&
      document.querySelector("#startupMode")?.value === "resume");
    assert.equal(await select.inputValue(), "resume");
    assert.equal(await page.evaluate(() => OrqellaStore.loadStartupMode()), "resume");
    assert.equal(page.url(), urlBefore);
    assert.equal(await page.evaluate(() => window.__documentMarker), marker);
    await page.click("[data-settings-tab='agents']");
    assert.equal(await page.inputValue("#agentCommand"), "Retain through startup change");
    assert.deepEqual(errors, []);
  }, { modules: [demoPage], dashboardHome: false });
});

test("cold root navigation resumes saved board, module, and settings views", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-dashboard='dashboard-home']");
    await page.waitForSelector("[data-dashboard='dashboard-home'].active");
    await page.waitForSelector("[data-overview-card='demo']");
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("[data-dashboard='dashboard-home'].active");
    await page.waitForSelector("[data-overview-card='demo']");
    assert.equal(await page.locator("#ecosystem").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoModule, demoPage] });
  await withPage(async (page, errors) => {
    await page.click("[data-module='demo-page']");
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.waitForSelector('#moduleFrame[src*="/m/demo-page/"]');
    assert.equal(await page.locator("[data-module='demo-page'].active").count(), 1);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoModule, demoPage] });
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsAppSearch");
    assert.equal(await page.locator("#settingsModuleSelect").inputValue(), "demo-page");
    assert.match(page.url(), /settingsApp=demo-page/);
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("#settingsAppSearch");
    assert.equal(await page.locator("#settingsModuleSelect").inputValue(), "demo-page");
    assert.equal((await page.locator("#settingsPanel h2").innerText()).trim(), "Apps");
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("settings"), "modules");
    assert.equal(url.searchParams.get("settingsHub"), "fixture");
    assert.equal(url.searchParams.get("settingsNode"), "local");
    assert.equal(url.searchParams.get("settingsMachine"), "fixture");
    assert.equal(url.searchParams.get("settingsApp"), "demo-page");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("home startup mode opens Home, reload retains the view, and explicit URLs override it", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-module='demo-page']");
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.evaluate(() => OrqellaStore.saveStartupMode("home"));
    const root = new URL("/", page.url()).href;
    await page.goto(root);
    await page.waitForSelector("#ecosystem");
    assert.equal(await page.locator("#ecosystem").isVisible(), true);
    assert.equal(await page.locator("#moduleHost").isVisible(), false);
    await page.click("[data-module='demo-page']");
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.reload();
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.waitForSelector('#moduleFrame[src*="/m/demo-page/"]');
    await page.goto(root + "?module=demo-page");
    await page.waitForSelector("#moduleHost:not([hidden])");
    await page.waitForSelector('#moduleFrame[src*="/m/demo-page/"]');
    assert.equal(new URL(page.url()).searchParams.has("module"), false);
    await page.goto(root + "?settings=appearance&settingsHub=fixture&settingsNode=local&settingsMachine=fixture");
    await page.waitForSelector("#themeSettings h2:focus");
    assert.equal(await page.locator("#settingsView").isVisible(), true);
    assert.equal(await page.evaluate(() => OrqellaStore.loadStartupMode()), "home");
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("resumed settings scope refuses changed hub, changed target machine, and removed apps", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsAppSearch");
    const oldKey = "orqella.preferences.v1:io.orqella.shell:official:fixture::orqella.view.v1";
    const saved = await page.evaluate(key => localStorage.getItem(key), oldKey);
    assert.ok(saved && saved.includes("settings") && saved.includes("demo-page"));
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.config.machine_id = "replacement";
      return route.fulfill({ json: data });
    });
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("#ecosystem");
    assert.equal(await page.locator("#ecosystem").isVisible(), true);
    assert.equal(await page.locator("#settingsAppSearch").count(), 0);
    assert.equal(await page.locator("#settingsModulePanel").count(), 0);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), oldKey), saved);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsAppSearch");
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("settingsNode"), "peer");
    assert.equal(url.searchParams.get("settingsMachine"), "peer-a");
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    await page.route("**/api/v1/nodes", route => route.fulfill({ json: [
      { id: "local", name: "Here", online: true, local: true, machine_id: "fixture" },
      { id: "peer", name: "Peer", online: true, machine_id: "peer-b" },
    ] }));
    await page.goto(new URL("/", page.url()).href);
    await page.getByRole("heading", { name: "Settings unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /identity has changed/i);
    assert.equal(await page.locator("#settingsAppSearch").count(), 0);
    assert.equal(await page.locator("#settingsModulePanel").count(), 0);
    assert.equal(await page.locator("#settingsHome:focus").count(), 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false, modules: [demoPage], localStorage: { "orqella.node": "peer" },
    nodes: [
      { id: "local", name: "Here", online: true, local: true, machine_id: "fixture" },
      { id: "peer", name: "Peer", online: true, machine_id: "peer-a" },
    ],
  });
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsAppSearch");
    assert.equal(new URL(page.url()).searchParams.get("settingsApp"), "demo-page");
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    const remaining = [{ ...demoPage, id: "other", name: "Other" }];
    await page.route("**/api/v1/nodes/local/modules", route => route.fulfill({ json: remaining }));
    await page.route("**/api/v1/modules", route => route.fulfill({ json: remaining }));
    await page.goto(new URL("/", page.url()).href);
    await page.getByRole("heading", { name: "Settings unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /no longer installed/i);
    assert.equal(await page.locator("#settingsAppSearch").count(), 0);
    assert.equal(await page.locator("#settingsModuleSelect").count(), 0);
    assert.equal(await page.locator("#settingsHome:focus").count(), 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage] });
});

test("remote settings identity falls back to verified node ID when machine_id is absent", { skip: domSkip }, async () => {
  const nodes = [
    { id: "local", name: "Here", online: true, local: true },
    { id: "peer-machine", name: "Studio", online: true },
  ];
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='appearance']");
    await page.waitForSelector("#themeSettings h2:focus");
    let url = new URL(page.url());
    assert.equal(url.searchParams.get("settingsNode"), "peer-machine");
    assert.equal(url.searchParams.get("settingsMachine"), "peer-machine");
    const saved = await page.evaluate(() => localStorage.getItem(
      "orqella.preferences.v1:io.orqella.shell:official:fixture::orqella.view.v1"));
    assert.ok(saved && JSON.parse(saved).settings);
    assert.deepEqual(JSON.parse(saved).settings, {
      page: "appearance", hub: "fixture", node: "peer-machine", machine: "peer-machine",
    });
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("#themeSettings h2:focus");
    url = new URL(page.url());
    assert.equal(url.searchParams.get("settings"), "appearance");
    assert.equal(url.searchParams.get("settingsNode"), "peer-machine");
    assert.equal(url.searchParams.get("settingsMachine"), "peer-machine");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsModuleSelect");
    assert.equal(await page.locator("#settingsModuleSelect").inputValue(), "demo-page");
    url = new URL(page.url());
    assert.equal(url.searchParams.get("settings"), "modules");
    assert.equal(url.searchParams.get("settingsApp"), "demo-page");
    assert.equal(url.searchParams.get("settingsMachine"), "peer-machine");
    await page.goto(new URL("/", page.url()).href);
    await page.waitForSelector("#settingsModuleSelect");
    assert.equal(await page.locator("#settingsModuleSelect").inputValue(), "demo-page");
    url = new URL(page.url());
    assert.equal(url.searchParams.get("settings"), "modules");
    assert.equal(url.searchParams.get("settingsApp"), "demo-page");
    assert.equal(url.searchParams.get("settingsNode"), "peer-machine");
    assert.equal(url.searchParams.get("settingsMachine"), "peer-machine");
    const writes = [];
    page.on("request", request => {
      if (["POST", "PUT", "DELETE"].includes(request.method())) writes.push(request.url());
    });
    await page.route("**/api/v1/nodes", route => route.fulfill({ json: [
      { id: "local", name: "Here", online: true, local: true },
      { id: "peer-machine-replaced", name: "Studio", online: true },
    ] }));
    await page.goto(new URL("/", page.url()).href);
    await page.getByRole("heading", { name: "Settings unavailable" }).waitFor();
    assert.match(await page.locator("#corePage").innerText(), /unavailable|identity has changed/i);
    assert.equal(await page.locator("#settingsAppSearch").count(), 0);
    assert.equal(await page.locator("#settingsModuleSelect").count(), 0);
    assert.equal(await page.locator("#settingsHome:focus").count(), 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    localStorage: { "orqella.node": "peer-machine" },
    nodes,
    modulesByNode: { "peer-machine": [demoPage] },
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

test("permission descriptions and actions fit a narrow dialog with enlarged text", { skip: domSkip }, async () => {
  const permission = "instances.export:disk.summary.v1";
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.click("[data-review='demo']");
    for (const width of [430, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      for (const size of [13, 26]) {
        await page.addStyleTag({ content: `#permissionModal .permission-row, #permissionModal .permission-row .perm { font-size:${size}px !important }` });
        const row = page.locator("#permissionList .permission-row").last();
        await row.scrollIntoViewIfNeeded();
        assert.ok((await row.innerText()).includes(permission));
        const overflow = await page.locator("#permissionModal .modal-box").evaluate(box =>
          [box, ...box.querySelectorAll(".permission-row, .permission-row span, .permission-actions")]
            .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
        assert.deepEqual(overflow, [], `${width}px / ${size}px: ${overflow}`);
        await page.locator("#grantPermissions").click({ trial: true });
      }
    }
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-review='demo']:focus");
    assert.deepEqual(errors, []);
  }, { modules: [{ ...demoModule, permissions: ["node.metrics", "backend", permission],
    granted_permissions: ["node.metrics"], pending_permissions: ["backend", permission] }] });
});

test("permission save failure keeps scope and announces one error in light and dark themes", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.waitForSelector("[data-overview-card=demo]");
    let attempts = 0;
    await page.route("**/modules/demo/permissions/reviewed", route => {
      attempts++;
      return route.fulfill({status:409, body:"Review changed"});
    });
    await page.locator("[data-view='settings']").press("Enter");
    await page.locator("[data-settings-tab='modules']").press("Enter");
    for (const theme of ["daybreak","night-city"]) {
      const style = await page.addStyleTag({path: new URL(`../themes/${theme}.css`, import.meta.url).pathname});
      await page.locator("[data-review='demo']").press("Enter");
      const sheet = page.getByRole("dialog",{name:"Demo"});
      await sheet.waitFor();
      const scope = await sheet.locator("#permissionIntro").innerText();
      assert.match(scope,/test \(local\)/);
      assert.equal(await sheet.getByRole("alert").innerText(),"");
      await sheet.getByRole("checkbox",{name:/node.metrics/}).press("Space");
      await sheet.getByRole("button",{name:"Save permissions"}).press("Enter");
      await sheet.getByRole("alert").filter({hasText:/Save unconfirmed/}).waitFor();
      assert.equal(await page.getByText(/Save unconfirmed/).count(),1);
      assert.equal(await sheet.locator("#permissionIntro").innerText(),scope);
      assert.ok(await sheet.locator("#grantPermissions").isDisabled());
      await sheet.locator("#cancelPermissions:focus").waitFor();
      await page.keyboard.press("Escape");
      await page.waitForSelector("[data-review='demo']:focus");
      await style.evaluate(el => el.remove());
    }
    assert.equal(attempts,2);
    assert.deepEqual(errors,[]);
  }, {modules:[{...demoModule,permissions:["node.metrics"],granted_permissions:["node.metrics"]}]});
});

test("permissions remain reviewable after all requested access was granted", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.click("[data-review='demo']");
    const access = page.locator("[data-permission='agent']");
    assert.ok(await access.isChecked());
    await access.uncheck();
    const request = page.waitForRequest(req => req.url().endsWith("/modules/demo/permissions/reviewed") && req.method() === "POST");
    await page.click("#grantPermissions");
    assert.deepEqual((await request).postDataJSON(), {
      permissions: ["node.metrics"], permission_revision: demoModule.permission_revision, sandbox_acknowledged: false,
    });
    assert.deepEqual(errors, []);
  }, { modules: [{ ...demoModule, permissions: ["node.metrics", "agent"], granted_permissions: ["node.metrics", "agent"], pending_permissions: [] }] });
});

test("unsupported sidecars keep unrelated permissions editable and cannot be restarted", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.click("[data-view=settings]");
    await page.click("[data-settings-tab=modules]");
    assert.ok(await page.isDisabled("[data-sidecar-restart=demo]"));
    assert.ok(await page.isEnabled("[data-sidecar-log=demo]"));
    await page.click("[data-review=demo]");
    assert.match(await page.innerText("#permissionIntro"), /No compatible backend on linux-aarch64/);
    assert.ok(await page.isDisabled("[data-permission=backend]"));
    assert.ok(await page.isDisabled("[data-permission=mcp]"));
    await page.check("[data-permission=storage]");
    const write = page.waitForRequest(req => req.url().endsWith("/modules/demo/permissions/reviewed"));
    await page.click("#grantPermissions");
    assert.deepEqual((await write).postDataJSON().permissions, ["storage"]);
    assert.deepEqual(errors, []);
  }, { modules: [{ ...demoModule, backend: "sidecar", backend_supported: false, backend_platform: "linux-aarch64",
    permissions: ["storage", "backend", "mcp"], pending_permissions: ["storage", "backend", "mcp"] }] });
});

test("older peer permission inventory is read-only and never falls back to an unverified save", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const writes = [];
    page.on("request", request => {
      if (request.method() === "POST" && request.url().includes("/permissions")) writes.push(request.url());
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.click("[data-review='demo']");
    assert.match(await page.textContent("#permissionIntro"), /Update Orqella/);
    assert.equal(await page.isDisabled("[data-permission=agent]"), true);
    assert.equal(await page.isDisabled("#grantPermissions"), true);
    await page.click("#cancelPermissions");
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  }, {
    localStorage: { "orqella.node": "peer" },
    nodes: [{ id: "local", name: "test", local: true, online: true }, { id: "peer", name: "Peer", online: true }],
    modulesByNode: { peer: [{ ...demoModule, permission_revision: undefined, permissions: ["agent"], pending_permissions: ["agent"] }] },
  });
});

test("same-name targets stay distinct in Home, search, fleet and diagnostics", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("[data-choose-machine='demo-page']").press("Enter");
    await page.waitForSelector("#ecoOverlayClose:focus");
    for (const id of ["local","peer"]) assert.ok((await page.innerText("#ecoOverlay")).includes(`Studio (${id})`));
    await page.keyboard.press("Escape");
    await page.click("#ecoSearch");
    await page.fill("#destinationSearch input", "Demo");
    for (const id of ["local","peer"]) {
      const row = page.locator(`[data-destination="module:${id}:demo-page"]`);
      assert.ok((await row.innerText()).includes(`Studio (${id})`));
    }
    await page.getByRole("button", {name:"Close search"}).press("Enter");
    await page.click("[data-view=settings]");
    await openSettingsPage(page, "fleet");
    await page.waitForSelector(".fleet-machine-name");
    for (const id of ["local","peer"]) assert.ok((await page.innerText("#fleetTable")).includes(`Studio (${id})`));
    await page.goto(new URL("/?settings=running", page.url()).href);
    await page.getByText("Developer diagnostics · MCP").click();
    assert.match(await page.innerText("#runningSummary"), /Studio \(local\).*mcp_profile.*node.machine_id/s);
    await page.click("#developerHistory");
    await page.waitForSelector("#changeHistory h2:focus");
    await page.goto(new URL("/?settings=activity", page.url()).href);
    await page.waitForSelector("#changeHistory h2:focus");
    assert.deepEqual(errors, []);
  }, { modules:[demoPage], nodes:launchNodes.map(n => ({...n,name:"Studio"})), dashboardHome:false });
});

test("machine picker returns focus to the app after a pin redraw on a narrow phone", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("[data-choose-machine='demo-page']").press("Enter");
    await page.waitForSelector("#ecoOverlayClose:focus");
    await page.locator('#ecoOverlay .app-pin[data-node="local"]').press("Enter");
    await page.waitForSelector('#ecoOverlay .app-pin[aria-pressed="true"]:focus');
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-choose-machine='demo-page']:focus");
    assert.equal(await page.locator("#ecoOverlay").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { modules: [demoPage], nodes: launchNodes, dashboardHome: false, viewport: { width: 280, height: 600 } });
});

test("Build guards a private draft away from the editor and clears it at session end", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view='build']");
    await page.fill("#buildPrompt", "draft never saved to disk");
    assert.equal(await page.locator("#draftWarning").isVisible(), true);
    await page.click("#copyDraft");
    await page.locator("#buildFeedback", { hasText: /copied|selected/i }).waitFor();
    await page.click(".brand");
    const unload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", {cancelable:true})));
    assert.equal(await unload(), false);
    assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("draft never saved")), false);
    await page.click("[data-view='build']");
    assert.equal(await page.inputValue("#buildPrompt"), "draft never saved to disk");
    await page.evaluate(() => OrqellaBuild.endSession());
    assert.equal(await unload(), true);
    assert.equal(await page.inputValue("#buildPrompt"), "");
    assert.deepEqual(errors, []);
  });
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

test("Build restores device-local drafts across renderer reload and never repeats an uncertain start", { skip: domSkip }, async () => {
  const module = { ...demoPage, recovery_id: "b".repeat(64) };
  await withPage(async (page, errors) => {
    page.on("dialog", dialog => dialog.accept());
    let starts = 0;
    await page.route("**/nodes/local/build", route => route.fulfill({ json: [] }));
    await page.route("**/nodes/local/build/workshop", route => {
      if (route.request().method() === "GET") return route.fulfill({
        json: { protocol: 1, available: true, configured: true, agent: "codex", viewer: false },
      });
      starts++;
      return route.abort();
    });
    const saved = (text, pending = false) => page.waitForFunction(async ({ text, pending }) => {
      const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
      const store = openRecoveryStore();
      try {
        return (await store.list()).some(row => row.schema === "build.workspace" &&
          row.state.drafts.some(([, d]) => d.text === text && (!pending || d.pending.length)));
      } finally { await store.close(); }
    }, { text, pending });
    await page.click("[data-view='build']");
    try { await page.waitForSelector("#buildPrompt:enabled", { timeout: 5000 }); }
    catch (error) { throw new Error(`${error.message}\n${JSON.stringify(errors)}\n${await page.locator("#corePage").innerText()}`); }
    await page.fill("#buildPrompt", "New app draft");
    await saved("New app draft");
    await page.click("#buildEdit");
    await page.locator("[data-edit-module='demo-page']").click();
    await page.fill("#buildPrompt", "Edit on original installation");
    await saved("Edit on original installation");
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.reload();
      await page.click("[data-view='build']");
      await page.waitForSelector("#buildPrompt:enabled");
      assert.equal(await page.inputValue("#buildPrompt"), "Edit on original installation");
    }
    await page.click("#buildNew");
    assert.equal(await page.inputValue("#buildPrompt"), "New app draft");
    await page.locator("#startBuild:enabled").click();
    await page.locator("#buildFeedback", { hasText: "Could not confirm start" }).waitFor();
    await saved("New app draft", true);
    assert.equal(starts, 1);
    await page.reload();
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt:enabled");
    assert.equal(await page.inputValue("#buildPrompt"), "New app draft");
    assert.equal(await page.locator("#buildUncertain").isVisible(), true);
    assert.equal(starts, 1);
    module.recovery_id = "c".repeat(64);
    await page.reload();
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt:enabled");
    await page.locator("#buildRetained summary").click();
    assert.match(await page.inputValue("#buildRetainedText"), /Edit on original installation/);
    await page.click("#buildEdit");
    await page.locator("[data-edit-module='demo-page']").click();
    assert.equal(await page.inputValue("#buildPrompt"), "");
    await page.evaluate(() => OrqellaBuild.clearSaved());
    await page.evaluate(() => OrqellaBuild.endSession());
    await page.reload();
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt:enabled");
    assert.equal(await page.inputValue("#buildPrompt"), "");
    assert.deepEqual(errors, []);
  }, { modules: [module], viewRecovery: true, dashboardHome: false });
});


async function surfacePage(page) {
  const surface = await page.context().newPage();
  await surface.goto(new URL("/__surface/", page.url()).href);
  return surface;
}

const surfaceScope = {
  version: 1,
  installation: "22222222-2222-4222-8222-222222222222",
  approval: "33333333-3333-4333-8333-333333333333",
  generation: "44444444-4444-4444-8444-444444444444",
  device: "55555555-5555-4555-8555-555555555555",
  destination: { kind: "module", id: "notes" },
};
const surfaceRow = {
  id: "surface-v3-row", root: "66666666-6666-4666-8666-666666666666",
  slot: "notes", destination: "module:notes", machine: "desk", module: "notes",
  owner: "b".repeat(64), binding: "surface-binding", purgeScope: surfaceScope,
  schema: "fixture", version: 1, state: { text: "Surface v3 draft" },
  dirty: true, updated: 20,
};

async function surfaceList(surface) {
  return surface.evaluate(async () => {
    const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
    const store = openRecoveryStore();
    try {
      return (await store.list()).map(row => ({
        id: row.id, schema: row.schema, text: row.state?.text ?? null,
        drafts: row.state?.drafts ?? null, scope: row.purgeScope?.destination?.id ?? null,
      }));
    } finally { await store.close(); }
  });
}

test("v2 Build draft survives SurfaceHost v3 upgrade and restores in rendered Build recovery", { skip: domSkip }, async () => {
  const module = { ...demoPage, recovery_id: "b".repeat(64) };
  await withPage(async (page, errors) => {
    const owner = "a".repeat(64), machine = "fixture";
    const root = "11111111-1111-4111-8111-111111111111";
    const slotKey = JSON.stringify([machine, "local", machine]);
    const binding = JSON.stringify(["build", owner, machine]);
    const legacyId = `${root}:build:${slotKey}`;
    const seed = await page.evaluate(async ({ root, legacyId, owner, machine, slotKey, binding }) => {
      const request = indexedDB.open("orqella-view-recovery-v1", 2);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("views", { keyPath: "id" });
        request.result.createObjectStore("epochs", { keyPath: "id" });
      };
      const db = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(["views", "epochs"], "readwrite");
          tx.objectStore("views").put({
            id: legacyId, root, slot: slotKey, destination: "build", machine,
            module: "build", owner, binding, schema: "build.workspace", version: 1,
            state: {
              target: null, selected: null, retained: [],
              drafts: [[JSON.stringify([null, null, null]), {
                text: "Legacy v2 Build draft", layout: "", review: true, pending: [],
              }]],
            },
            dirty: true, updated: 11, bytes: 240,
          });
          tx.objectStore("epochs").put({ id: JSON.stringify([owner, null]), value: "legacy-owner-epoch" });
          tx.objectStore("epochs").put({ id: JSON.stringify([owner, binding]), value: "legacy-binding-epoch" });
          tx.oncomplete = resolve;
          tx.onabort = tx.onerror = () => reject(tx.error);
        });
        return { version: db.version };
      } finally { db.close(); }
    }, { root, legacyId, owner, machine, slotKey, binding });
    assert.equal(seed.version, 2);

    const surface = await surfacePage(page);
    try {
      const upgraded = await surface.evaluate(async ({ surfaceScope, surfaceRow, legacyId }) => {
        const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
        const store = openRecoveryStore();
        try {
          const before = (await store.list()).map(row => row.id);
          // Exercise the authoritative v3 APIs, not a version-string check.
          const status = await store.purgeStatus(surfaceScope);
          const epoch = await store.epoch(surfaceRow.owner, surfaceRow.binding, surfaceScope);
          await store.put(surfaceRow, undefined, epoch);
          const rows = await store.list();
          return {
            before, status, epoch,
            ids: rows.map(row => row.id).sort(),
            legacyScope: rows.find(row => row.id === legacyId)?.purgeScope ?? null,
            surfaceScope: rows.find(row => row.id === surfaceRow.id)?.purgeScope ?? null,
          };
        } finally { await store.close(); }
      }, { surfaceScope, surfaceRow, legacyId });
      assert.deepEqual(upgraded.before, [legacyId]);
      assert.equal(upgraded.status, "none");
      assert.match(upgraded.epoch, /orqella-view-recovery-epoch-v2/);
      assert.deepEqual(upgraded.ids, [legacyId, surfaceRow.id].sort());
      assert.equal(upgraded.legacyScope, null);
      assert.deepEqual(upgraded.surfaceScope, surfaceScope);
    } finally { await surface.close(); }

    await page.evaluate(root => history.replaceState({
      ...history.state, "orqellaCheckpoint:build": [root],
    }, ""), root);
    await page.click("[data-view='build']");
    await page.waitForSelector("#buildPrompt:enabled", { timeout: 5000 });
    assert.equal(await page.inputValue("#buildPrompt"), "Legacy v2 Build draft");
    assert.equal(await page.locator("#buildRecovery").innerText(), "Device-local draft recovery enabled.");

    await page.fill("#buildPrompt", "Migrated v3 Build draft");
    await page.waitForFunction(async ({ legacyId, surfaceId }) => {
      const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
      const store = openRecoveryStore();
      try {
        const rows = await store.list();
        return rows.some(row => row.schema === "build.workspace"
            && row.state?.drafts?.some(([, draft]) => draft.text === "Migrated v3 Build draft")
            && row.root !== "11111111-1111-4111-8111-111111111111")
          && rows.some(row => row.id === surfaceId)
          && !rows.some(row => row.id === legacyId);
      } finally { await store.close(); }
    }, { legacyId, surfaceId: surfaceRow.id });

    const after = await page.evaluate(async () => {
      const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
      const store = openRecoveryStore();
      try {
        const rows = await store.list();
        return {
          build: rows.filter(row => row.schema === "build.workspace").map(row => ({
            root: row.root, text: row.state.drafts[0][1].text,
            hasPurgeScope: Object.hasOwn(row, "purgeScope"), bytes: typeof row.bytes,
          })),
          surface: rows.find(row => row.id === "surface-v3-row")?.state?.text,
        };
      } finally { await store.close(); }
    });
    assert.equal(after.build.length, 1);
    assert.equal(after.build[0].text, "Migrated v3 Build draft");
    assert.equal(after.build[0].hasPurgeScope, false);
    assert.equal(after.build[0].bytes, "number");
    assert.equal(after.surface, "Surface v3 draft");

    // Settings/native disconnect caller uses clearCheckpoints on the same store.
    const cleared = await page.evaluate(async () => {
      const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
      await OrqellaBuild.clearSaved();
      const store = openRecoveryStore();
      try {
        const rows = await store.list();
        return { ids: rows.map(row => row.id).sort() };
      } finally { await store.close(); }
    });
    assert.deepEqual(cleared.ids, [surfaceRow.id]);
    assert.deepEqual(errors, []);
  }, { modules: [module], viewRecovery: true, dashboardHome: false });
});

test("Dashboard and independent SurfaceHost preserve drafts in either open order", { skip: domSkip }, async () => {
  const buildDraft = text => page => page.waitForFunction(async expected => {
    const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
    const store = openRecoveryStore();
    try {
      return (await store.list()).some(row => row.schema === "build.workspace"
        && row.state?.drafts?.some(([, draft]) => draft.text === expected));
    } finally { await store.close(); }
  }, text);

  for (const order of ["dashboard-first", "surface-first"]) {
    await withPage(async (page, errors) => {
      const writeSurface = async () => {
        const surface = await surfacePage(page);
        try {
          return await surface.evaluate(async ({ surfaceScope, surfaceRow }) => {
            const { openRecoveryStore } = await import("/assets/js/recovery-store.js");
            const store = openRecoveryStore();
            try {
              const before = (await store.list()).map(row => row.id).sort();
              const epoch = await store.epoch(surfaceRow.owner, surfaceRow.binding, surfaceScope);
              await store.put(surfaceRow, undefined, epoch);
              const after = (await store.list()).map(row => row.id).sort();
              return { before, after };
            } finally { await store.close(); }
          }, { surfaceScope, surfaceRow });
        } finally { await surface.close(); }
      };
      if (order === "surface-first") {
        const result = await writeSurface();
        assert.deepEqual(result.before, []);
        assert.deepEqual(result.after, [surfaceRow.id]);
      }
      await page.click("[data-view='build']");
      await page.waitForSelector("#buildPrompt:enabled", { timeout: 5000 });
      const firstText = order === "dashboard-first" ? "Dashboard first draft" : "Dashboard after surface";
      await page.fill("#buildPrompt", firstText);
      await buildDraft(firstText)(page);
      if (order === "dashboard-first") {
        const result = await writeSurface();
        assert.equal(result.before.length, 1);
        assert.deepEqual(result.after, [result.before[0], surfaceRow.id].sort());
      }
      await page.reload();
      await page.click("[data-view='build']");
      await page.waitForSelector("#buildPrompt:enabled", { timeout: 5000 });
      assert.equal(await page.inputValue("#buildPrompt"), firstText);
      assert.equal(await page.locator("#buildRecovery").innerText(), "Device-local draft recovery enabled.");

      await page.fill("#buildPrompt", `${firstText} edited`);
      await buildDraft(`${firstText} edited`)(page);
      const surface = await surfacePage(page);
      try {
        const rows = await surfaceList(surface);
        assert.equal(rows.find(row => row.id === surfaceRow.id)?.text, "Surface v3 draft");
        assert.equal(rows.find(row => row.schema === "build.workspace")?.text ?? null, null);
        assert.ok(rows.some(row => row.schema === "build.workspace"
          && row.drafts?.[0]?.[1]?.text === `${firstText} edited`));
      } finally { await surface.close(); }
      assert.deepEqual(errors, []);
    }, { viewRecovery: true, dashboardHome: false });
  }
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
      manifest:{id:"timer",name:"Timer",version:"1",permissions:["backend"]}, digest:"a".repeat(64),
      comparison:{added:1,modified:0,deleted:0,files:[{path:"index.html",kind:"added",after:"<img src=x onerror=alert(1)>"}]},
    }}));
    await page.route("**/api/v1/nodes/local/modules", route => route.fulfill({json:job?.installed ?
      [{...demoModule,id:"timer",name:"Focus timer",permissions:["backend"],pending_permissions:["backend"]}] : []}));
    await page.click("[data-view='build']");
    await page.click("[data-example='0']");
    assert.equal(await page.isChecked("#buildReview"), true);
    await page.click("#startBuild");
    await page.getByRole("button",{name:"Review changes"}).click();
    assert.equal(writes[0].review,true);
    assert.equal(await page.isChecked("#buildReview"),true);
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
    assert.deepEqual(writes[1],{action:"apply",id:"sample",digest:"a".repeat(64)});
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
    const dashboards = await page.evaluate(() => OrqellaStore.loadDashboards());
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
      const body = route.request().postDataJSON();
      job = {id:"running",kind:"module",status:"running",prompt:body.prompt,progress:{review:body.review}};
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

test("Build cancels an in-flight viewer when follow is turned off or the selected job changes", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    const job = { id: "first", kind: "module", status: "running", prompt: "First", session_id: "late", progress: { review: true } };
    const other = { id: "second", kind: "module", status: "interrupted", prompt: "Second" };
    let started = false;
    await page.route("**/nodes/local/build/workshop", route => {
      if (route.request().method() === "GET") {
        return route.fulfill({ json: { protocol: 1, available: true, configured: true, viewer: true } });
      }
      started = true;
      return route.fulfill({ json: { job } });
    });
    await page.route("**/nodes/local/build", route => route.fulfill({ json: started ? [job, other] : [] }));
    await page.addInitScript(() => {
      window.openSignals = [];
      const original = window.fetch;
      window.fetch = (path, options) => {
        if (!String(path).endsWith("/build/first/open")) return original(path, options);
        openSignals.push(options.signal);
        return new Promise(resolve => options.signal.addEventListener("abort", () => resolve(Response.json({
          open: { module: "demo-page", path: "/?session=late" },
        })), { once: true }));
      };
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.click("[data-view=build]");
    await page.fill("#buildPrompt", "First");
    await page.check("#buildFollow");
    await page.click("#startBuild");
    await page.waitForFunction(() => openSignals.length === 1);
    await page.uncheck("#buildFollow");
    await page.waitForFunction(() => openSignals[0].aborted);
    await page.getByRole("button", { name: "Open conversation" }).click();
    await page.waitForFunction(() => openSignals.length === 2);
    await page.click("[data-job=second]");
    await page.waitForFunction(() => openSignals[1].aborted);
    await page.locator("#buildResult[data-id=second]").waitFor();
    assert.equal(await page.isVisible("#moduleHost"), false);
    assert.deepEqual(errors, []);
  }, { modules: [demoPage] });
});

test("Build distinguishes a committed backend failure and protects interrupted work during cleanup", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    const interrupted = { id: "pending", kind: "module", prompt: "Unfinished", status: "interrupted" };
    const failed = { id: "installed", kind: "edit", prompt: "Update", module_id: "demo", installed: true,
      status: "failed", error: "Backend did not start" };
    let jobs = [failed, interrupted];
    const writes = [];
    await page.route("**/nodes/local/build", route => route.fulfill({ json: jobs }));
    await page.route("**/nodes/local/build/workshop", route => {
      if (route.request().method() === "GET") return route.fulfill({ json: { protocol: 1, clear_finished: true } });
      writes.push(route.request().postDataJSON());
      jobs = [interrupted];
      return route.fulfill({ json: { ok: true, removed: 1 } });
    });
    await page.route("**/nodes/local/modules/demo/log", route =>
      route.fulfill({ json: { module: "demo", text: "Missing <library>" } }));
    await page.click("[data-view=build]");
    await page.locator("#buildResult", { hasText: "Installed, but backend" }).waitFor();
    await page.getByRole("button", { name: "Show backend log" }).click();
    assert.equal(await page.innerText("#buildExtra pre"), "Missing <library>");
    assert.equal(await page.locator("#buildExtra library").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Recover result" }).count(), 0);
    page.once("dialog", dialog => dialog.accept());
    await page.click("#clearFinished");
    await page.locator("#buildResult[data-id=pending]").waitFor();
    assert.deepEqual(writes, [{ action: "clear_finished", ids: ["installed"] }]);
    await page.click("#jobDetails summary");
    const warning = page.waitForEvent("dialog");
    const click = page.getByRole("button", { name: "Remove session" }).click();
    const dialog = await warning;
    const text = dialog.message();
    await dialog.dismiss();
    await click;
    assert.match(text, /Check that the external agent has stopped/);
    assert.equal(await page.locator("[data-job=pending]").count(), 1);
    assert.deepEqual(errors, []);
  });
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
    await page.waitForSelector("#buildReview:enabled");
    assert.equal(await page.locator("#startBuild").isDisabled(),true);
    await page.uncheck("#buildReview");
    await page.click("#startBuild");
    await page.waitForSelector("[data-job=one]");
    assert.equal(await page.isChecked("#buildReview"),true);
    await page.getByRole("button",{name:"Open conversation"}).click();
    await page.getByRole("button",{name:"Back to build"}).click();
    await page.waitForSelector("[data-job=one][aria-current=true]");
    assert.deepEqual(errors, []);
  }, { modules:[demoModule,demoPage] });
});

test("reloading a private module link offers a manual start without storing or replaying its route", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    const job = { id: "one", kind: "module", status: "interrupted", session_id: "private-example",
      prompt: "Private example prompt", can_recover: true };
    await page.route("**/nodes/local/build/workshop", route => route.fulfill({ status: 404, body: "" }));
    await page.route("**/nodes/local/build", route => route.fulfill({ json: [job] }));
    await page.route("**/nodes/local/build/one/open", route => route.fulfill({
      json: { open: { module: "demo-page", path: "/?session=private-example&cwd=private-folder" } },
    }));
    const loads = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === "/m/demo-page/") loads.push(url.searchParams.has("session"));
    });
    await page.click("[data-view='build']");
    await page.getByRole("button", { name: "Open conversation" }).click();
    await page.frameLocator("#moduleFrame").getByText("Page ready").waitFor();
    assert.equal(await page.evaluate(() => /private-example|private-folder|Private example prompt/.test(
      JSON.stringify([localStorage, sessionStorage, history.state]))), false);
    await page.reload();
    await page.getByRole("heading", { name: "The private page wasn’t saved" }).waitFor();
    assert.deepEqual(loads, [true]);
    await page.getByRole("button", { name: "Reopen module" }).click();
    await page.frameLocator("#moduleFrame").getByText("Page ready").waitFor();
    assert.deepEqual(loads, [true, false]);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage], dashboardHome: false });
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

test("manual pairing distinguishes this hub and two same-name devices before revocation", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    const devices = ["a", "b"].map(suffix => ({
      name: "test", machine_id: "f".repeat(31) + suffix, kind: "hub", transport: "direct",
      revoked: false, revision: suffix,
    }));
    const writes = [];
    await page.route("**/api/v1/pairing", route => route.fulfill({ json: { devices } }));
    await page.route("**/api/v1/pairing/revoke", route => {
      const body = route.request().postDataJSON();
      writes.push(body);
      devices[1].revoked = true;
      return route.fulfill({ json: { ok: true, ...body } });
    });
    await page.getByRole("button", { name: "Open navigation menu" }).press("Enter");
    await page.locator("[data-mobile-view='settings']").press("Enter");
    await page.click("[data-settings-tab='computers']");
    const panel = page.locator("#pairingPanel");
    await panel.locator("summary").press("Enter");
    const identity = panel.getByText("This hub’s machine ID: fixture", { exact: true });
    await identity.waitFor();
    const row = id => panel.getByRole("article").filter({ hasText: id });
    await row(devices[0].machine_id).waitFor();
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    let prompt;
    page.once("dialog", dialog => { prompt = dialog.message(); return dialog.accept(); });
    await row(devices[1].machine_id).getByRole("button", { name: "Revoke pairing" }).press("Enter");
    await page.getByText("Pairing revoked", { exact: true }).waitFor();
    await row(devices[0].machine_id).waitFor();
    assert.ok(prompt.includes(devices[1].machine_id));
    assert.deepEqual(writes, [{ machine_id: devices[1].machine_id, revision: "b" }]);
    assert.ok(await identity.isVisible());
    assert.deepEqual(errors, []);
  }, { viewport: { width: 320, height: 640 } });
});

test("uncertain pairing refreshes devices without replay, losing a new code or trusting a stale list", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    const writes = [];
    const device = { machine_id: "studio", name: "Studio", kind: "hub", transport: "direct", revoked: false, revision: "first" };
    let reads = 0, releaseList, releaseClaim;
    const firstList = new Promise(resolve => { releaseList = resolve; });
    const claim = new Promise(resolve => { releaseClaim = resolve; });
    await page.route("**/api/v1/pairing", async route => {
      if (++reads === 1) {
        await firstList;
        return route.fulfill({ json: { devices: [] } });
      }
      return route.fulfill({ json: { devices: [device] } });
    });
    await page.route("**/api/v1/pairing/*", async route => {
      writes.push(new URL(route.request().url()).pathname);
      if (writes.length === 1) {
        await claim;
        return route.fulfill({ status: 500, json: { code: "field", error: "synthetic-private-code" } });
      }
      return route.abort();
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='computers']");
    await page.click("#pairingPanel summary");
    const list = page.locator("#pairedDevices");
    await list.getByText("Checking devices…").waitFor();
    const input = page.locator("#pairCodeInput");
    const add = page.locator("#pairConnect");
    const status = page.locator("#pairStatus");
    await input.fill("synthetic-private-code");
    await page.fill("#pairTargetUrl", "http://studio.invalid/path");
    await add.press("Enter");
    await status.getByText(/without a path/).waitFor();
    assert.equal(await input.inputValue(), "synthetic-private-code");
    assert.deepEqual(writes, []);
    await page.fill("#pairTargetUrl", "http://studio.invalid");
    const submitted = page.waitForRequest("**/api/v1/pairing/connect");
    await add.press("Enter");
    await submitted;
    await input.fill("new invitation");
    releaseClaim();
    await status.getByText(/Pairing not confirmed.*both hubs.*fresh code/).waitFor();
    assert.equal(await input.inputValue(), "new invitation");
    assert.ok(!(await page.locator("body").innerText()).includes("synthetic-private-code"));
    await list.getByText("Studio", { exact: true }).waitFor();
    const late = page.waitForResponse("**/api/v1/pairing");
    releaseList();
    await (await late).finished();
    await add.press("Enter");
    await page.waitForFunction(() => document.getElementById("pairCodeInput").value === "");
    await list.getByText("Studio", { exact: true }).waitFor();
    assert.equal(reads, 3);
    assert.deepEqual(writes, ["/api/v1/pairing/connect", "/api/v1/pairing/connect"]);
    assert.deepEqual(errors, []);
  });
});

test("incomplete revocation keeps a restart warning and requires confirmation of the refreshed device", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    const requests = [];
    const device = { machine_id: "studio", name: "Studio", kind: "hub", transport: "direct", revoked: false, revision: "first" };
    await page.route("**/api/v1/pairing", route => route.fulfill({ json: { devices: [device] } }));
    await page.route("**/api/v1/pairing/revoke", route => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) {
        Object.assign(device, { revision: "retry", revocation_pending: "unsaved" });
        return route.fulfill({ status: 500, body: "Write failed" });
      }
      device.revoked = true;
      return route.fulfill({ json: { ok: true, ...requests.at(-1) } });
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='computers']");
    await page.click("#pairingPanel summary");
    const list = page.locator("#pairedDevices");
    page.once("dialog", dialog => dialog.accept());
    await list.getByText("Revoke pairing").click();
    await list.getByRole("alert").filter({ hasText: "Restarting may restore access" }).waitFor();
    const retry = list.getByRole("button", { name: "Retry revocation" });
    page.once("dialog", dialog => dialog.dismiss());
    await retry.click();
    assert.deepEqual(requests, [{ machine_id: "studio", revision: "first" }]);
    page.once("dialog", dialog => dialog.accept());
    await retry.click();
    await list.getByText("No active pairings", { exact: false }).waitFor();
    assert.deepEqual(requests.slice(1), [{ machine_id: "studio", revision: "retry" }]);
    assert.deepEqual(errors, []);
  });
});

test("A paused Tailnet pairing explains how to recover without offering Wake or updates", { skip: domSkip }, async () => {
  const error = "Tailnet pairing has no verified node ID. Enable Direct and pair again.";
  await withSettingsPage(async (page, errors) => {
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='computers']");
    const row = page.locator('#machineList [data-machine="peer"]');
    await row.getByText("paused", { exact: true }).waitFor();
    assert.equal(await row.locator("small").textContent(), error);
    assert.equal(await row.locator("button").isDisabled(), true);
    await page.click("#nodeButton");
    await page.click('[data-node-id="peer"]');
    await page.locator("#toasts", { hasText: error }).waitFor();
    assert.equal(await page.locator("#wakeModal").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { nodes: [launchNodes[0], { ...launchNodes[1], online: false, wake: false, transports: ["tailnet"], active_transport: null, error }] });
});

test("task links show the access audience, custom Serve port, pending cleanup and local backup", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async text => { window.copied = text; } },
    }));
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.config.tailnet = { browser_users:["visitor"], fleet:false };
      data.last_backup = { machine_id:"fixture", verified_at:"2026-12-23", files:27, shell_omissions:1, has_state:true, has_dashboards:true };
      return route.fulfill({ json: data });
    });
    await page.route("**/api/v1/tailnet", route => route.fulfill({ json: {
      enabled:true, running:true, serve_configured:true, serve_url:"https://desk.example:9443/", serve_port:9448,
    } }));
    await page.route("**/api/v1/pairing", route => route.fulfill({ json: { devices:[
      { machine_id:"other", name:"Tablet", revoked:false, revision:"one", revocation_pending:"storage", last_seen_at:"2026-12-22" },
      { machine_id:"old", name:"Old phone", revoked:true },
    ] } }));
    for (const [task, selector] of Object.entries({
      access: "#directSettings h2:focus",
      updates: "#updatesLandingPanel h2:focus",
      interface: "#shellSettings h2:focus",
      recovery: "#backupSettings h2:focus",
    })) {
      await page.goto(new URL(`/?settings=${task}`, page.url()).href);
      await page.waitForSelector(selector);
      if (task !== "access") continue;
      assert.match(await page.locator("#directSettings").innerText(), /restricts browser.*cannot list everyone.*discovery off/s);
      await page.click("#copyServe");
      assert.equal(await page.evaluate(() => window.copied), "https://desk.example:9448");
      await page.click("#reviewDevices");
      await page.getByRole("button", {name:"Retry revocation"}).waitFor();
      assert.match(await page.locator("#pairedDevices").innerText(), /Revoked: Old phone.*Revocation pending.*2026-12-22.*Restarting may restore access/s);
    }
    await page.click("#backupSettings summary");
    assert.match(await page.locator("#backupSettings").innerText(), /2026-12-23.*27 files.*1 interface/);
    await openSettingsPage(page, "about");
    await page.getByText("App versions and missing controls").click();
    assert.match(await page.locator("#runningSummary").innerText(), /Update the serving hub for Focus.*supported Mobile client.*Demo.*1.0.0/s);
    assert.deepEqual(errors, []);
  }, {viewport:{width:390,height:844}, dashboardHome:false});
});

test("Disable Direct warns about manual forwarding before and after confirmation", { skip: domSkip }, async () => {
  await withSettingsPage(async (page, errors) => {
    let enabled = true;
    await page.route("**/api/v1/tailnet", route => route.fulfill({
      json: { enabled, running: true, serve_configured: enabled },
    }));
    await page.route("**/api/v1/tailnet/disable", route => {
      enabled = false;
      return route.fulfill({ json: { enabled, serve_configured: false } });
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='access']");
    const disable = page.getByRole("button", { name: "Disable Direct" });
    for (const accept of [false, true]) {
      const response = page.waitForEvent("dialog").then(async dialog => {
        const message = dialog.message();
        await (accept ? dialog.accept() : dialog.dismiss());
        return message;
      });
      await disable.click();
      assert.match(await response, /Manual or shared Serve routes may still expose this hub/);
      if (!accept) assert.equal(enabled, true);
    }
    await page.locator("#tailnetStatusLine", { hasText: "Off" }).waitFor();
    assert.equal(enabled, false);
    await page.click("#tailnetRefresh");
    await page.locator("#tailnetHint", { hasText: "Remove forwarding in Tailscale" }).waitFor();
    assert.deepEqual(errors, []);
  }, { manualServe: true });
});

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
    await page.click("[data-settings-tab='access']");
    await page.click("#tailnetToggle");
    await page.waitForSelector("#tailnetRepair");
    assert.match(await page.locator("#tailnetError").textContent(), /Port in use/);
    await page.click("[data-settings-tab='agents']");
    await page.click("[data-settings-tab='access']");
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
    const review = id => (id === "local" ? "0" : id).repeat(64);
    const latest = id => id === "local" ? "0.2.0" : id === "a" ? "0.2.1" : "0.2.2";
    const receipt = id => ({ ok: true, id, node: id, action: "installed", review: review(id),
      shell: { product: { id: `org.${id}` }, version: latest(id) } });
    await page.route("**/api/v1/shell/check/*", route => {
      const id = route.request().url().split("/").pop();
      const result = id === "d" ? { ok: true, available: false, reason: "pinned" } : {
        ok: true, available: true, signed: true, review: review(id), machine_id: `machine-${id}`,
        latest: latest(id), current: "0.1.0", product: `org.${id}`, installation: "e".repeat(64), manifest_sha256: "f".repeat(64),
        below_previous_high: id === "a" ? "0.5.0" : null,
      };
      return route.fulfill({ json: id === "local" ? result : { id, ok: true, result } });
    });
    await page.route(/\/api\/v1\/shell\/reviewed(?:\/[^/]+)?$/, (route) => {
      const path = new URL(route.request().url()).pathname;
      calls.push(route.request().postDataJSON());
      if (calls.length === 1) return route.fulfill({ json: {
        local: receipt("local"),
        peers: [receipt("a"), { id: "b", node: "b", ok: false, action: "failed", error: "Disk full" }],
      } });
      if (calls.length === 2) return route.fulfill({ json: { local: null, peers: [
        { id: "b", node: "b", ok: false, action: "unconfirmed", error: "Offline" }, receipt("c"),
      ] } });
      return route.fulfill({ json: receipt(path.split("/").pop()) });
    });
    await page.click("[data-view='settings']");
    await openSettingsPage(page, "interfaces");
    await page.click("#shellUpdateFleet");
    const dialog = page.locator("dialog:has(#confirmShellUpdates)");
    assert.match(await dialog.textContent(), /Alpha.*org\.a.*0\.2\.1/s);
    assert.match(await dialog.textContent(), /Alpha.*Manual only: below previously installed v0\.5\.0/s);
    assert.match(await dialog.textContent(), /Delta.*Version pinned/s);
    await dialog.getByText("Cancel").click();
    assert.deepEqual(calls, []);
    await page.click("#shellUpdateFleet");
    await page.click("#confirmShellUpdates");
    await page.waitForSelector("#shellRetry");
    assert.match(await page.locator("[data-shell-result='local']").textContent(), /0\.2\.0/);
    assert.match(await page.locator("[data-shell-result='a']").textContent(), /0\.2\.1/);
    assert.match(await page.locator("[data-shell-result='b']").textContent(), /Disk full/);
    assert.match(await page.locator("[data-shell-result='c']").textContent(), /missing/);
    await page.click("[data-settings-tab='agents']");
    await openSettingsPage(page, "interfaces");
    await page.click("#shellRetry");
    await page.click("#confirmShellUpdates");
    await page.waitForFunction(() => document.querySelector("[data-shell-result='c']")?.textContent.includes("0.2.2"));
    assert.match(await page.locator("[data-shell-result='b']").textContent(), /Offline/);
    page.once("dialog", dialog => dialog.accept());
    await page.click("#shellReload");
    await page.waitForSelector("[data-view='settings']");
    await openSettingsPage(page, "interfaces");
    await page.click("#shellRetry");
    await page.click("#confirmShellUpdates");
    await page.waitForFunction(() => document.querySelector("[data-shell-result='b']")?.textContent.includes("0.2.2"));
    assert.equal(await page.locator("#shellRetry").isVisible(), false);
    assert.equal(await page.locator("#shellResults .chip.ok").count(), 4);
    assert.match(await page.locator("[data-shell-result='d']").textContent(), /Version pinned.*Skipped/);
    const batch = ids => ({ targets: ids.map(node => ({ node, review: review(node) })) });
    assert.deepEqual(calls, [batch(["local", "a", "b", "c"]), batch(["b", "c"]), { review: review("b") }]);
    assert.deepEqual(errors, []);
  }, { nodes: [
    { id: "local", name: "test", local: true, online: true },
    { id: "a", name: "Alpha", online: true },
    { id: "b", name: "Beta", online: true },
    { id: "c", name: "Gamma", online: false },
    { id: "d", name: "Delta", online: true },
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
    await openSettingsPage(page, "fleet");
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
    await page.route("**/api/v1/config/agent/checked", (route) => route.fulfill({ json: ++saves === 1
      ? { ok: false, error: "Cannot save configuration" }
      : { ok: true, agent_available: true, agent: { ...route.request().postDataJSON().changes, preset: "custom", revision: "v2" } },
    }));
    await page.evaluate(() => {
      window.OrqellaClient.backgroundKeepAlive = false;
      window.OrqellaClient.setBackgroundKeepAlive = () => {};
      window.OrqellaClient.disconnect = () => { window.disconnected = true; };
    });
    await page.route("**/api/v1/shell/check/local", (route) => route.fulfill({ json: { ok: false, error: "Signature unavailable" } }));
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='appearance']");
    assert.match(await page.locator("#themeSettings").textContent(), /Serving hub: test/);
    await openCatalog(page);
    assert.match(await page.locator("#moduleIndexSettings").textContent(), /Selected machine: Peer/);
    await openSettingsPage(page, "general");
    const mobile = await page.locator("#mobileSettings").textContent();
    assert.match(mobile, /This device/);
    assert.match(mobile, /iOS uses background location/);
    assert.doesNotMatch(mobile, /SSH|tunnel|journal/i);
    await page.click("#disconnectTunnel");
    assert.equal(await page.evaluate(() => window.disconnected), true);
    await openSettingsPage(page, "interfaces");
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
    await openCatalog(page);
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

test("phone board: keyboard controls and filtering remain usable with a pending peer", {skip:domSkip}, async t => {
  const modules = Array.from({length:24}, (_,i) => ({
    ...demoModule, id:`card-${i}`,name:`Example ${i}`,has_page:true,
  }));
  await withPage(async (page,errors) => {
    page.setDefaultTimeout(6000);
    await page.emulateMedia({reducedMotion:"reduce"});
    const open = page.getByRole("button",{name:"Open Example 0 · Here",exact:true});
    await open.waitFor();
    assert.equal(await page.locator("[data-overview-card]").count(),24);
    const edit = page.locator("#overviewEditToggle");
    for (const button of [edit,open]) {
      const {width,height} = await button.boundingBox();
      assert.ok(width >= 44 && height >= 44, `${width} × ${height}`);
      assert.equal(await button.evaluate(el => getComputedStyle(el).transitionDuration),"0s");
    }
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route("**/nodes/peer/modules",async route => {
      await blocked;
      await route.fallback();
    });
    try {
      const pending = page.waitForRequest("**/nodes/peer/modules");
      await edit.press("Enter");
      await pending;
      const search = page.getByRole("searchbox",{name:"Search cards and machines"});
      await search.focus();
      const start = performance.now();
      await page.keyboard.type("Example 23");
      assert.equal(await page.locator(".overview-pick:visible").count(),1);
      t.diagnostic(`24 cards, stalled peer, 10 typed characters through filtered result: ${Math.round(performance.now()-start)} ms`);
      release();
      await page.locator('[data-overview-toggle="peer:card-23"]').waitFor();
      assert.equal(await search.inputValue(),"Example 23");
      assert.ok(await search.evaluate(el => el === document.activeElement));
      await page.locator("#overviewEditDone").press("Enter");
      await page.waitForSelector("#overviewEditToggle:focus");
      assert.deepEqual(errors,[]);
    } finally { release(); }
  }, {modules,nodes:launchNodes,viewport:{width:390,height:844},
    dashboards:[{id:"board",name:"Board",visible:Object.fromEntries(modules.map(m => [m.id,true]))}]});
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

test("a pending update check ignores repeated keys and leaves new focus alone", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    let release, checks = 0;
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route("**/api/v1/update/check/local", async route => {
      checks++;
      await blocked;
      await route.fallback();
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='computers']");
    const action = page.locator("[data-machine-action='local']");
    try {
      const request = page.waitForRequest("**/api/v1/update/check/local");
      await action.press("Enter");
      await request;
      assert.equal(await action.getAttribute("aria-disabled"), "true");
      assert.ok(await action.evaluate(el => document.activeElement === el));
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await page.keyboard.press("Tab");
      assert.ok(await action.evaluate(el => document.activeElement !== el));
    } finally { release(); }
    await action.getByText("Update", { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(checks, 1);
    assert.ok(await action.evaluate(el => document.activeElement !== el));
    assert.deepEqual(errors, []);
  });
});

test("machine check confirms the signed daemon release and reports a manual restart", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const submissions = [], prompts = [];
    page.on("dialog", dialog => {
      prompts.push(dialog.message());
      return prompts.length === 1 ? dialog.dismiss() : dialog.accept();
    });
    await page.route("**/api/v1/update/reviewed/local", route => {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: "local", node: "local", ok: true, action: "accepted", review: "a".repeat(64) } });
    });
    await page.route("**/api/v1/update/status", route => route.fulfill({ json: {
      status: "pending_restart", version: "2.0.0", sha256: "b".repeat(64), review: "a".repeat(64),
    } }));
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='computers']");
    const action = page.locator("[data-machine-action='local']");
    assert.equal(await action.textContent(), "Check for updates");
    await action.press("Enter");
    await page.waitForFunction(() =>
      document.querySelector("[data-machine-action='local']")?.textContent === "Update"
    );
    assert.ok(await action.evaluate(el => document.activeElement === el));
    await page.keyboard.press("Enter");
    assert.match(prompts[0], /test-machine.*1\.0\.0 → v2\.0\.0.*example\/daemon/s);
    assert.ok(prompts[0].includes("b".repeat(64)));
    assert.deepEqual(submissions, []);
    await page.keyboard.press("Enter");
    await page.locator("#toasts", { hasText: "Restart required" }).waitFor();
    assert.match(prompts[0], /Terminal sessions.*cancel to update later/);
    await page.goto(new URL("/?settings=computers", page.url()).href);
    await page.locator("#daemonResults", { hasText:"Installed · restart required" }).waitFor({timeout:5000});
    for (const [machine_id, running_version, expected] of [
      ["other", "2.0.0", "restart required"], ["test-machine", "1.0.0", "Check the running version"],
      ["test-machine", "2.0.0", "Open your app to check readiness"],
    ]) {
      await page.route("**/api/v1/update/status", route => route.fulfill({ json: {
        machine_id, running_version, status:"succeeded", version:"2.0.0", sha256:"b".repeat(64), review:"a".repeat(64),
      } }));
      await page.click("#refreshDaemonResults");
      await page.locator("#daemonResults", {hasText:expected}).waitFor({timeout:4000});
    }
    assert.deepEqual(submissions, [{ review: "a".repeat(64) }]);
    assert.deepEqual(errors, []);
  });
});

test("settings links retain computer scope; preview and cancel leave the hub unchanged", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    const writes = [];
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.features.push("config.theme.preview");
      data.themes.push({ id: "daybreak", name: "Daybreak", color_scheme: "light" });
      return route.fulfill({ json: data });
    });
    await page.route("**/api/v1/config/theme/preview/daybreak", route => route.fulfill({ json: { id:"daybreak", css:":root{--bg: white;--ink: black;}" } }));
    await page.route("**/api/v1/config/theme", route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok:true, theme:"daybreak", theme_revision:"changed" } });
    });
    await page.goto(new URL("/?settings=running", page.url()).href);
    await page.waitForSelector("#generalSettings h2:focus");
    assert.match(await page.locator("#runningSummary").innerText(), /Studio \(peer\)/);
    assert.match(await page.title(), /Studio via Desk/);
    await page.goto(new URL("/?settings=appearance", page.url()).href);
    await page.waitForSelector("#themeSettings h2:focus");
    await page.selectOption("#themeSelect", "daybreak");
    await page.click("#previewTheme");
    await page.frameLocator(".theme-preview iframe").getByText("Open System").waitFor();
    await page.click(".theme-preview [value=cancel]");
    assert.deepEqual(writes, []);
    await page.click("#previewTheme");
    await page.click(".theme-preview [value=apply]");
    await page.waitForFunction(() => document.querySelector("#applyTheme")?.disabled === false && !document.querySelector(".theme-preview"));
    assert.deepEqual(writes, [{theme:"daybreak", theme_revision:"initial"}]);
    assert.deepEqual(errors, []);
  }, { dashboardHome:false, localStorage: { "orqella.node":"peer" },
    nodes:[{id:"local",name:"Desk",local:true,online:true},{id:"peer",name:"Studio",online:true}] });
});

test("theme prompt observes the hub selection without issuing a second selection", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const writes = [];
    page.on("request", req => {
      if (req.method() === "POST" && req.url().includes("/config/theme")) writes.push(req.postDataJSON());
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='appearance']");
    await page.fill("#themePrompt", "a moonlit theme");
    page.once("dialog", d => d.accept());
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
    assert.deepEqual(writes, [{ prompt: "a moonlit theme", theme_revision: "initial" }]);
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
    const stored = await page.evaluate(() => JSON.parse(OrqellaStore.storage().getItem("orqella.dashboards.v1")));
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

test("board copy previews one computer and rechecks after a competing edit without broadcasting", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.features.push("dashboards.copy.review", "dashboards.sync.fleet");
      return route.fulfill({ json: data });
    });
    const calls = [];
    const review = { destination: "b", revision: 3, matching: ["Work"], cards: ["demo"], omitted: ["other"] };
    await page.route("**/api/v1/dashboards/dashboard-home/copy", route => {
      const body = route.request().postDataJSON();
      calls.push(body);
      if (Object.hasOwn(body.action, "replace")) return route.fulfill({ status:409, body:"Destination changed" });
      return route.fulfill({json:{ destination:"b", preview:body.action === "preview", review, name:"Work (copy 1)" }});
    });
    await page.reload();
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    await page.getByText("Copy as template…").press("Enter");
    await page.keyboard.press("Escape");
    await page.waitForSelector("[data-dashboard-template='dashboard-home']:focus");
    await page.getByText("Copy to computers…").press("Enter");
    assert.equal(calls.length, 0);
    const dialog = page.locator("dialog.board-copy");
    await dialog.getByRole("button", { name: "Preview", exact: true }).press("Enter");
    await dialog.locator('[role="status"]').filter({ hasNotText: "Checking destination" }).waitFor();
    assert.match(await dialog.innerText(), /Omitted: other/);
    await page.keyboard.press("Tab");
    assert.equal(await dialog.locator(":focus").innerText(), "Create Work (copy 1)");
    page.once("dialog", d => d.dismiss());
    await dialog.getByText("Replace…").click();
    assert.equal(calls.length, 1);
    page.once("dialog", d => d.accept());
    await dialog.getByText("Replace…").click();
    await dialog.getByText("Retry preview").click();
    await dialog.getByText("Create Work (copy 1)").click();
    await dialog.getByText(/Copied as Work/).waitFor();
    assert.deepEqual(calls.map(c => c.node), ["peer", "peer", "peer", "peer"]);
    assert.deepEqual(calls.map(c => c.action), ["preview", {replace:{review}}, "preview", {create:{review}}]);
    await dialog.getByText("Close").press("Enter");
    await page.waitForSelector("[data-dashboard-sync='dashboard-home']:focus");
    assert.deepEqual(errors, []);
  }, { nodes:[{ id:"local", name:"Here", online:true }, { id:"peer", name:"Studio", online:true }] });
});

test("Dashboards settings syncs a dashboard to every machine and reports omitted modules", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    let request = null;
    const retry = "62da543e-af2f-40c9-a230-74d26a973f73";
    const retries = [];
    let broadcasts = 0;
    await page.route("**/api/v1/dashboards/dashboard-home/sync", async (route) => {
      broadcasts++;
      request = {
        method: route.request().method(),
        body: route.request().postDataJSON(),
        headers: route.request().headers(),
      };
      return route.fulfill({
        json: {
          revision: 1, retry,
          local: { id: "local", name: "test", ok: true, omitted: [] },
          peers: [
            { id: "peer-1", name: "Laptop", ok: true, omitted: ["second"] },
            { id: "peer-2", name: "Studio", ok: false, error: "Machine is offline" },
          ],
        },
      });
    });
    await page.route("**/api/v1/dashboards/dashboard-home/sync/retry", route => {
      retries.push(route.request().postDataJSON());
      return route.fulfill({ json: {
        revision: 1, retry: null, local: { id: "local", ok: true },
        peers: [{ id: "peer-2", name: "Studio", ok: true, omitted: [] }],
      } });
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='dashboards']");
    assert.equal(await page.locator("[data-dashboard-sync='dashboard-home']").count(), 0);
    const button = page.locator("[data-dashboard-template='dashboard-home']");
    assert.equal(await button.textContent(), "Use local modules");
    page.on("dialog", dialog => dialog.accept());
    await button.click();
    await page.locator("#toasts", { hasText: "Synced to 1 of 2 machines" }).waitFor();
    assert.equal(request.method, "POST");
    assert.equal(request.headers["x-orqella"], "1");
    assert.deepEqual(request.body, { revision: 1 });
    const toasts = await page.locator("#toasts").innerText();
    assert.match(toasts, /Studio: Machine is offline/);
    assert.match(toasts, /omitted missing modules: second/);
    assert.equal(await button.isEnabled(), true);
    assert.equal(await button.textContent(), "Use local modules");
    await page.getByText("Not synced: Studio").waitFor();
    await page.getByText("Retry failed machines").click();
    await page.locator("[data-dashboard-retry=dashboard-home]").waitFor({ state: "detached" });
    assert.deepEqual(retries, [{ revision: 1, retry }]);
    assert.equal(broadcasts, 1);
    assert.equal(await button.textContent(), "Use local modules");
    await button.click();
    await page.getByText("Retry failed machines").waitFor();
    await page.fill("[data-dashboard-name=dashboard-home]", "Edited");
    await page.click("[data-dashboard-rename=dashboard-home]");
    await page.locator("#toasts", { hasText: "Dashboard renamed" }).waitFor();
    await page.getByText("Retry failed machines").click();
    await page.locator("#toasts", { hasText: "start a new Sync" }).waitFor();
    assert.equal(retries.length, 1);
    assert.equal(broadcasts, 2);
    assert.deepEqual(errors, []);
  });
});

test("Open in Focus uses the chooser and forwards only the current page and machine", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-module='demo-page']");
    assert.ok(await page.locator("#focusModule").isHidden());
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.features.push("shell.focus");
      return route.fulfill({ json: data });
    });
    await page.route("**/api/v1/shell/products", route => route.fulfill({ json: {
      hub: "fixture", overrides: true, products: [{ releases: [{ compatible: true, approved: true,
        product: { id: "io.orqella.focus", clients: ["browser"] } }] }],
    } }));
    await page.reload();
    await page.click("[data-module='demo-page']");
    page.once("dialog", dialog => dialog.dismiss());
    await page.click("#focusModule");
    await page.route("**/?focus=*", route => route.fulfill({ body: "Chooser" }));
    page.once("dialog", dialog => dialog.accept());
    await page.click("#focusModule");
    await page.waitForURL("**/?focus=demo-page&focusNode=local&focusHub=fixture");
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage] });
});

test("dashboard installation reviews saved cards and scopes the native launch", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.locator("[data-page-key='dashboard:dashboard-home']").first().waitFor({state:"attached"});
    assert.ok(await page.locator("#homeScreenModule").isHidden());
    await page.addInitScript(() => {
      window.OrqellaClient = {
        version: 1, client: "android",
        resolveApp(target) { window.target = target; return "http://localhost:30201"; },
        openApp(app) { window.opened = app; return true; },
      };
    });
    await page.route("**/api/v1/info", route => {
      const data = info(new URL(route.request().url()).origin);
      data.platform.features.push("dashboards.home");
      return route.fulfill({ json: data });
    });
    const host = `${"a".repeat(48)}.pages.orqella.invalid`;
    const requests = [];
    await page.route("**/api/v1/dashboards/access", route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { origin: `http://${host}`, title: "Home", code: "b".repeat(32),
        approved: ["c".repeat(64)], cards: [{ key: "studio:demo", permissions: ["backend"] }] } });
    });
    await page.reload();
    const action = page.locator("#homeScreenModule");
    await action.waitFor({state:"visible",timeout:5000});
    const messages = [];
    for (const accept of [false, true]) {
      const prompt = page.waitForEvent("dialog");
      const click = action.click();
      const dialog = await prompt;
      messages.push(dialog.message());
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await click;
      if (!accept) assert.equal(await page.evaluate(() => window.target), undefined);
    }
    await page.waitForFunction(() => !!window.opened, null, {timeout:5000});
    assert.deepEqual(requests, [
      ...Array(2).fill({ machine: "fixture", dashboard: "dashboard-home", review: true }),
      { machine: "fixture", dashboard: "dashboard-home", approved: ["c".repeat(64)] },
    ]);
    assert.match(messages[0], /studio:demo — backend/);
    assert.deepEqual(await page.evaluate(() => window.target), { host, node: "local", mount: `dashboard:dashboard-home:${"c".repeat(64)}` });
    assert.deepEqual(await page.evaluate(() => window.opened), { title: "Home", url: `http://localhost:30201/?__orqella_access=${"b".repeat(32)}` });
    assert.deepEqual(errors, []);
  });
});

test("a dashboard icon can be drawn at creation and edited independently of its name", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const settings = async () => {
      await page.click("[data-view='settings']");
      await page.click("[data-settings-tab='dashboards']");
    };
    const save = () => page.waitForRequest(r => r.url().endsWith("/dashboards") && r.method() === "PUT");
    await settings();
    await page.fill("#newDashboardName", "Pocket");
    await page.click('[data-dashboard-icon=""]');
    await page.getByLabel("Row 5, column 5").click();
    await page.getByText("Use icon").click();
    const created = save();
    await page.click("#createDashboard");
    const board = (await created).postDataJSON().dashboards.find(d => d.name === "Pocket");
    assert.equal(board.homeIcon, "1000000");
    await settings();
    await page.click(`[data-dashboard-icon="${board.id}"]`);
    await page.getByLabel("Row 1, column 1").click();
    const edited = save();
    await page.getByText("Use icon").click();
    assert.equal((await edited).postDataJSON().dashboards.find(d => d.id === board.id).homeIcon, "1000001");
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

test("dashboard quota refusal offers a private download and retry without claiming durability", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-view=settings]");
    await page.click("[data-settings-tab=dashboards]");
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("orqella.workspace.")) throw new DOMException("No space", "QuotaExceededError");
        return write.call(this, key, value);
      };
    });
    let failed = false;
    await page.route("**/api/v1/dashboards", route => {
      if (failed || route.request().method() !== "PUT") return route.fallback();
      failed = true;
      return route.fulfill({ status: 503, json: { error: "Offline" } });
    });
    await page.fill("#newDashboardName", "Unsaved");
    await page.click("#createDashboard");
    const notice = page.locator("#dashboardSync", { hasText: "Only in this tab" });
    await notice.waitFor();
    const download = page.waitForEvent("download");
    await notice.getByText("Download private draft").click();
    const data = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.equal(data.record.data.dashboards.at(-1).name, "Unsaved");
    await notice.getByText("Retry", { exact: true }).click();
    await page.locator("#dashboardSync").waitFor({ state: "hidden" });
    const saved = await page.evaluate(async () => (await fetch("/api/v1/dashboards")).json());
    assert.equal(saved.dashboards.at(-1).name, "Unsaved");
    assert.deepEqual(errors, []);
  });
});

test("a late layout acknowledgement keeps the newer failed resize across reload", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const path = "**/api/v1/dashboards/dashboard-home/layout/desktop";
    const sent = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(path, async route => {
      sent.push(route.request().postDataJSON());
      if (sent.length === 1) {
        await gate;
        return route.fallback();
      }
      return route.fulfill({ status: 503, json: { error: "Offline" } });
    });
    await page.click("#overviewEditToggle");
    const grip = page.locator("[data-overview-resize=demo]");
    const first = page.waitForRequest(path);
    await grip.press("ArrowDown");
    await first;
    await grip.press("ArrowDown");
    release();
    await page.locator("#dashboardSync", { hasText: "Layout not synced" }).waitFor();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].layout.sizes.demo.height, sent[0].layout.sizes.demo.height + 1);
    assert.ok(sent[1].revision > sent[0].revision);
    // Another tab has refreshed the display cache with the older server layout.
    await page.evaluate(() => OrqellaStore.storage().removeItem("orqella.dashboards.v1"));
    const retry = page.waitForResponse(response => response.url().endsWith("/layout/desktop") && response.ok());
    await page.unroute(path);
    await page.reload();
    assert.deepEqual((await retry).request().postDataJSON(), sent[1]);
    await page.waitForFunction(() => !Object.keys(localStorage).some(key => key.startsWith("orqella.workspace.")));
    const saved = await page.evaluate(async () => (await fetch("/api/v1/dashboards")).json());
    assert.deepEqual(saved.layouts["dashboard-home"].desktop, sent[1].layout);
    assert.deepEqual(errors, []);
  });
});

test("unowned offline dashboards are discarded without writing to the current hub", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    const remote = await page.evaluate(async () => {
      const response = await fetch("/api/v1/dashboards", { headers: { "X-Orqella": "1" }, cache: "no-store" });
      return response.json();
    });
    assert.deepEqual(remote.dashboards, []);
    assert.equal(remote.revision, 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("orqella.dashboards.v1")), null);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    dashboards: false,
    unowned: true,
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
    const stored = await page.evaluate(() => JSON.parse(OrqellaStore.storage().getItem("orqella.dashboards.v1")));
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
    await openCatalog(page);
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
      OrqellaStore.loadDashboards()[0].layout.profiles.desktop.sizes);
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
      OrqellaStore.loadDashboards()[0].layout.profiles.mobile);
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
      OrqellaStore.loadDashboards()[0].layout.profiles.desktop.order),
    ["second", "demo"]);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, { ...demoModule, id: "second", name: "Second" }] });
});

test("a peer resize keeps local and unknown cards intact and opening does not write layouts", { skip: domSkip }, async () => {
  const desktop = {
    order: ["demo", "absent", "peer:demo"], columns: 4,
    sizes: { demo: { height: 8 }, absent: { height: 7 }, "peer:demo": { height: 3, extra: 1 } },
    positions: { demo: { x: 1, y: 5 }, absent: { x: 0, y: 9 } },
    extension: { keep: true },
  };
  await withPage(async (page, errors) => {
    const grip = page.locator("[data-overview-resize='peer:demo']");
    await page.waitForSelector("[data-overview-frame='peer:demo']");
    await page.waitForSelector("[data-overview-card=demo]");
    const read = () => page.evaluate(async () => (await fetch("/api/v1/dashboards")).json());
    assert.equal((await read()).revision, 1);
    await page.click("#overviewEditToggle");
    const saved = page.waitForResponse(r => r.url().endsWith("/dashboard-home/layout/desktop"));
    await grip.press("ArrowDown");
    await saved;
    const result = await read();
    assert.equal(result.revision, 2);
    const profiles = result.layouts["dashboard-home"];
    assert.deepEqual(profiles.mobile, {});
    assert.deepEqual(profiles.desktop.sizes.demo, desktop.sizes.demo);
    assert.deepEqual(profiles.desktop.sizes.absent, desktop.sizes.absent);
    assert.equal(profiles.desktop.sizes["peer:demo"].height, 4);
    assert.equal(profiles.desktop.sizes["peer:demo"].extra, 1);
    assert.deepEqual(profiles.desktop.positions.demo, desktop.positions.demo);
    assert.deepEqual(profiles.desktop.extension, desktop.extension);
    assert.deepEqual(errors, []);
  }, {
    nodes: launchNodes, localStorage: { "orqella.node": "peer" },
    dashboards: [{ id: "dashboard-home", name: "Home", visible: { demo: true, "peer:demo": true } }],
    layouts: { "dashboard-home": { desktop, mobile: {} } },
  });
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
      OrqellaStore.loadDashboards()[0].layout.profiles.desktop);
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
      OrqellaStore.loadDashboards()[0].layout.profiles.desktop.sizes.demo);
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
      OrqellaStore.loadDashboards()[0].layout.profiles);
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

test("keyboard enters mobile navigation directly and Escape returns to the trigger", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(4000);
    await page.waitForSelector("#overviewEditToggle");
    await page.locator("#mobileMenuButton").press("Enter");
    await page.waitForSelector("#mobileMenu button:focus");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#mobileMenuButton:focus");
    assert.equal(await page.locator("#mobileMenu").isVisible(), false);
    assert.deepEqual(errors, []);
  }, { viewport: { width: 390, height: 844 } });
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
    assert.deepEqual(await page.evaluate(() => OrqellaStore.loadPageOrder()),
      ["demo-page", "dashboard:dashboard-home"]);
    await page.setViewportSize({ width: 600, height: 900 });
    await page.locator("#mobileMenuButton").press("Enter");
    const mobile = "#mobileMenu [data-page-key='demo-page']";
    await page.locator(mobile).press("Shift+ArrowDown");
    assert.equal(await page.locator(`${mobile}:focus`).count(), 1);
    assert.deepEqual(await page.evaluate(() => OrqellaStore.loadPageOrder()),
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
    layouts: { "dashboard-home": layout.profiles },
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
    layouts: { "dashboard-home": layout.profiles },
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
    const stored = await page.evaluate(() => JSON.parse(OrqellaStore.storage().getItem("orqella.dashboards.v1")));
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
    layouts: { "dashboard-home": layout.profiles },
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
    const stored = await page.evaluate(() => JSON.parse(OrqellaStore.storage().getItem("orqella.dashboards.v1")));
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
    layouts: { "dashboard-home": layout.profiles },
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
        layoutRevisions: { ...store.layoutRevisions, [id]: {
          ...store.layoutRevisions?.[id], [profile]: store.revision + 1,
        } },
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
      const stored = JSON.parse(OrqellaStore.storage().getItem("orqella.dashboards.v1"));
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
      const { createModuleBroker } = await import("/assets/js/surfaces.js");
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
      const broker = createModuleBroker({ ...target, module: { id, enabled: true },
        origin: "https://demo.example.test", isCurrent: () => true });
      try {
        broker.receive({ ...target, type: "orqella:module-bootstrap", module: id, inline: true }, channel.port2);
        const bundle = await response;
        const scripts = new DOMParser().parseFromString(bundle.html, "text/html").scripts;
        return { requested, scripts: Array.from(scripts, element => element.textContent) };
      } finally {
        broker.close();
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

test("stale, foreign and duplicate frame announcements cannot replace a working private port", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-module='demo-page']");
    const status = page.frameLocator("#moduleFrame").locator("#status", { hasText: "Page ready" });
    await status.waitFor();
    await page.evaluate(() => {
      const frame = document.getElementById("moduleFrame");
      const { frameNonce: nonce, documentId } = frame.dataset;
      if (!nonce || !documentId) throw new Error("Missing module binding");
      const ready = { type: "orqella:frame-ready", nonce, documentId: "replacement" };
      for (const [source, origin, data] of [
        [window, "null", ready], [frame.contentWindow, "https://other.invalid", ready],
        [frame.contentWindow, "null", { ...ready, nonce: "expired" }],
        [frame.contentWindow, "null", { ...ready, documentId }],
      ]) window.dispatchEvent(new MessageEvent("message", { source, origin, data }));
    });
    assert.equal(await status.evaluate(async () => (await orqella.call("module.info")).name), "Page ready");
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoPage] });
});

async function openPickerFixture(page, owner = "local") {
  page.setDefaultTimeout(5000);
  const listings = [];
  await page.route("**/fs/dirs*", route => {
    listings.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { path: "/work", parent: null, entries: [{ name: "private", path: "/work/private" }] } });
  });
  await chooseMachine(page, owner, "demo-links");
  const status = page.frameLocator("#moduleFrame").locator("#status", { hasText: "ready" });
  await status.waitFor();
  const pick = node => status.evaluate((_, node) =>
    window.orqella.call("system.pick_directory", { node }).catch(error => ({ error: error.message })), node);
  return { pick, listings };
}

for (const permissions of [[], ["fs.pick"]]) {
  test(`folder picker blocks ${permissions.length ? "denied" : "undeclared"} access before listing`, { skip: domSkip }, async () => {
    await withPage(async (page, errors) => {
      const { pick, listings } = await openPickerFixture(page);
      assert.match((await pick("local")).error, /fs\.pick/);
      assert.deepEqual(listings, []);
      assert.equal(await page.isVisible("#pickDirModal"), false);
      assert.deepEqual(errors, []);
    }, { dashboardHome: false, modules: [{ ...demoLinks, permissions }], nodes: launchNodes });
  });
}

const pickerModule = { ...demoLinks, permissions: ["fs.pick"], granted_permissions: ["fs.pick"] };

for (const owner of ["local", "peer"]) {
  test(`private ${owner} module context excludes other machines even with nodes.read`, { skip: domSkip }, async () => {
    const module = { ...demoLinks, permissions: ["nodes.read"], granted_permissions: ["nodes.read"],
      ws_token: "fixture", git: { path: "/private" }, pending_permissions: ["agent"] };
    await withPage(async (page, errors) => {
      await openPickerFixture(page, owner);
      const projection = await page.frameLocator("#moduleFrame").locator("#status").evaluate(() => {
        const { node, nodes, module, ws_token } = window.orqella.context;
        return { node, nodes, module, tokenPresent: Boolean(ws_token), hashContainsToken: location.hash.includes("fixture"),
          initKeys: window.initKeys };
      });
      assert.deepEqual(projection.nodes, [projection.node]);
      assert.equal(projection.node.id, "local");
      assert.equal(projection.node.name, owner === "peer" ? "Peer" : "Here");
      assert.equal(projection.module.remote_node, owner === "peer" ? "peer" : undefined);
      assert.deepEqual(projection.module.pending_permissions, ["agent"]);
      assert.equal(projection.module.git, undefined);
      assert.equal(projection.module.ws_token, undefined);
      assert.equal(projection.tokenPresent, true);
      assert.equal(projection.hashContainsToken, false);
      assert.deepEqual(projection.initKeys, ["type"]);
      assert.deepEqual(errors, []);
    }, { dashboardHome: false, nodes: launchNodes, modules: [module], modulesByNode: { peer: [module] } });
  });
}

test("microphone releases on navigation and denies clips after revocation", { skip: domSkip }, async () => {
  const module = { ...demoLinks, permissions: ["media.record"], granted_permissions: ["media.record"] };
  await withPage(async (page, errors) => {
    await openPickerFixture(page);
    await page.evaluate(() => {
      window.trackStops = 0;
      Object.defineProperty(navigator, "mediaDevices", { value: { async getUserMedia() {
        const track = { stop() { window.trackStops++; } };
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      } } });
      window.MediaRecorder = class {
        mimeType = "audio/webm";
        start() { this.state = "recording"; }
        stop() {
          this.state = "inactive";
          this.ondataavailable?.({ data: new Blob(["clip"]) });
          this.onstop?.();
        }
      };
    });
    const status = page.frameLocator("#moduleFrame").locator("#status");
    const call = action => status.evaluate((_, action) =>
      window.orqella.call(`media.record.${action}`).catch(error => ({ error: error.message })), action);
    assert.deepEqual(await call("start"), { ok: true });
    assert.deepEqual(await call("stop"), { size: 4, mime: "audio/webm", audio: "Y2xpcA==" });
    await call("start");
    module.granted_permissions = [];
    assert.match((await call("stop")).error, /media.record/);
    assert.equal(await page.evaluate(() => window.trackStops), 2);
    module.granted_permissions = ["media.record"];
    await call("start");
    await page.click("[data-view='settings']");
    assert.equal(await page.evaluate(() => window.trackStops), 3);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, nodes: launchNodes, modules: [module] });
});

test("folder picker rechecks revocation before listing and disclosure", { skip: domSkip }, async () => {
  const module = { ...pickerModule };
  await withPage(async (page, errors) => {
    const { pick, listings } = await openPickerFixture(page);
    module.granted_permissions = [];
    assert.match((await pick("local")).error, /fs\.pick/);
    assert.deepEqual(listings, []);
    module.granted_permissions = ["fs.pick"];
    const pending = pick("local");
    await page.waitForSelector("#pickDirChoose:enabled");
    module.granted_permissions = [];
    await page.click("#pickDirChoose");
    assert.match((await pending).error, /fs\.pick/);
    assert.deepEqual(listings, ["/api/v1/fs/dirs"]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [module], nodes: launchNodes });
});

for (const owner of ["local", "peer"]) {
  test(`folder picker scopes ${owner} grants and returns only the chosen peer path`, { skip: domSkip }, async () => {
    await withPage(async (page, errors) => {
      const { pick, listings } = await openPickerFixture(page, owner);
      const target = owner === "peer" ? "local" : "peer";
      const first = pick(target);
      await page.waitForSelector("#pickDirChoose:enabled");
      assert.match(await page.textContent("#pickDirMachine"), /Peer \(peer\)/);
      const second = pick(target);
      assert.deepEqual(await first, { cancelled: true });
      await page.click("#pickDirCancel");
      assert.deepEqual(await second, { cancelled: true });
      const third = pick(target);
      await page.click("#pickDirChoose");
      assert.deepEqual(await third, { path: "/work" });
      assert.ok(listings.length >= 2 && listings.every(path => path === "/api/v1/nodes/peer/fs/dirs"));
      assert.deepEqual(errors, []);
    }, {
      dashboardHome: false, nodes: launchNodes,
      modules: [owner === "local" ? pickerModule : demoLinks],
      modulesByNode: { peer: [owner === "peer" ? pickerModule : demoLinks] },
    });
  });
}

test("a download ticket never reaches the module, even when dispatch fails", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click("[data-module='demo-links']");
    const status = page.frameLocator("#moduleFrame").locator("#status", { hasText: "ready" });
    await status.waitFor();
    const download = () => status.evaluate(() => window.orqella.call("download.prepare", { path: "/file" })
      .catch(error => ({ error: error.message })));
    const id = "a".repeat(32);
    const metadata = { filename: "report.txt", size: 3, content_type: "text/plain" };
    const result = { ...metadata, id };
    await page.route("**/modules/demo-links/rpc", route => route.fulfill({ json: { ok: true, result } }));
    await page.evaluate(() => { window.OrqellaClient = { version: 1, client: "ios",
      download(url) { window.delivered = url; return true; } }; });
    for (const url of [undefined, "/bad", `/api/v1/nodes/peer/downloads/${id}/x`, `/api/v1/downloads/${id}/..`]) {
      result.url = url;
      assert.deepEqual(await download(), { error: "Could not start the download." });
      assert.equal(await page.evaluate(() => window.delivered), undefined);
    }
    result.url = `/api/v1/downloads/${id}/report.txt`;
    assert.deepEqual(await download(), metadata);
    assert.equal(await page.evaluate(() => window.delivered), result.url);
    await page.evaluate(() => { window.OrqellaClient.download = () => false; });
    assert.deepEqual(await download(), { error: "Could not start the download." });
    assert.equal(await page.locator('iframe[name^="orqella-download-"]').count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [{ ...demoLinks, permissions: ["backend", "downloads"],
    granted_permissions: ["backend", "downloads"] }] });
});

test("module external links open once through the shell with no opener or referrer", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.context().route("https://example.com/article", route =>
      route.fulfill({ contentType: "text/html", body: "<p>Article</p>" }));
    await page.click("[data-module='demo-links']");
    const frame = page.frameLocator("#moduleFrame");
    await frame.locator("#status", { hasText: "ready" }).waitFor({ timeout: 5000 });
    const opened = page.waitForEvent("popup", { timeout: 5000 });
    await frame.locator("#ext").click();
    const popup = await opened;
    await popup.getByText("Article").waitFor({ timeout: 5000 });
    assert.deepEqual(await popup.evaluate(() => [window.opener === null, document.referrer]), [true, ""]);
    assert.equal(await page.locator(".external-link").count(), 0);
    await popup.close();
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoLinks] });
});

test("a blocked link offers only its host, waits for Open and expires with the module", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.context().route("https://example.com/article", route =>
      route.fulfill({ contentType: "text/html", body: "<p>Article</p>" }));
    await page.evaluate(() => {
      window.attempts = [];
      window.originalOpen = window.open;
      window.open = url => { window.attempts.push(url); return null; };
    });
    await page.click("[data-module='demo-links']");
    const frame = page.frameLocator("#moduleFrame");
    await frame.locator("#status", { hasText: "ready" }).waitFor();
    const link = frame.locator("#ext");
    await link.click();
    const offer = page.locator(".external-link");
    await offer.waitFor();
    assert.match(await offer.innerText(), /example.com/);
    assert.doesNotMatch(await offer.innerText(), /article/);
    assert.deepEqual(await page.evaluate(() => attempts), ["about:blank"]);
    await page.evaluate(() => { window.open = window.originalOpen; });
    const opened = page.waitForEvent("popup");
    await offer.getByRole("button", { name: "Open" }).click();
    const popup = await opened;
    await popup.getByText("Article").waitFor();
    assert.equal(popup.url(), "https://example.com/article");
    await popup.close();
    await offer.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement.id), "moduleFrame");
    await page.evaluate(() => { window.open = url => { window.attempts.push(url); return null; }; });
    await page.locator(".brand").focus();
    await frame.locator("#status").evaluate(() => window.orqella.openExternal("https://example.com/unused"));
    await offer.waitFor();
    await page.click("[data-view=home]");
    await offer.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => attempts), ["about:blank"]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoLinks] });
});

test("a native fullscreen request is released when its module goes away", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.evaluate(() => {
      window.changes = [];
      window.OrqellaClient = { version: 1, client: "desktop",
        fullscreen: async enabled => { changes.push(enabled); return true; } };
    });
    await page.click("[data-module='demo-links']");
    const status = page.frameLocator("#moduleFrame").locator("#status", { hasText: "ready" });
    await status.waitFor();
    assert.deepEqual(await status.evaluate(() => window.orqella.call("shell.fullscreen", { enabled: true })), { ok: true });
    await page.locator("html.shell-fullscreen").waitFor();
    await page.evaluate(() => document.querySelector("[data-view=home]").click());
    await page.locator("html:not(.shell-fullscreen)").waitFor();
    assert.deepEqual(await page.evaluate(() => changes), [true, false]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoLinks] });
});

test("desktop module links reach the navigation policy even with popups blocked", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      window.OrqellaClient = { version: 1, client: "desktop",
        openExternal(url) { window.location.assign(url); return true; } };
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

test("a stalled handoff closes after 15 seconds and retry gets a new login link", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    let launches = 0;
    const paths = [];
    await page.route("**/modules/demo-launcher/rpc", route => route.fulfill({ json: { ok: true, result: {
      mount: "demo", node: "local", host: "demo.orqella.localhost", url: "http://demo.orqella.localhost/",
      handoff: `/pair/${++launches}`, path: "/workspace",
    } } }));
    await page.route("http://demo.orqella.localhost:*/**", route => {
      const path = new URL(route.request().url()).pathname;
      paths.push(path);
      if (path !== "/pair/1") return route.fulfill({ contentType: "text/html", body: "<p>OK</p>" });
    });
    await page.click("[data-module='demo-launcher']");
    await page.waitForSelector('iframe[src*="/pair/1"]', { state: "attached", timeout: 5000 });
    await page.waitForSelector("#appRetry", { timeout: 18000 });
    assert.deepEqual(paths, ["/pair/1"]);
    assert.equal(await page.locator('iframe[src*="/pair/"]').count(), 0);
    assert.match(await page.textContent("#appLoadingText"), /15 seconds/);
    await page.click("#appRetry");
    await page.frameLocator("#appFrame").locator("p").waitFor({ timeout: 5000 });
    assert.deepEqual(paths, ["/pair/1", "/pair/2", "/workspace"]);
    assert.equal(launches, 2);
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher] });
});

test("Android without profile isolation keeps modules usable and explains the required update", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => { window.OrqellaClient.appUnavailable = "webview_update"; });
    await page.click("[data-module='demo-launcher']");
    await page.waitForSelector("#appRetry", { timeout: 5000 });
    assert.match(await page.textContent("#appLoadingText"), /Update Android System WebView/);
    assert.ok(["", null, "about:blank"].includes(await page.getAttribute("#appFrame", "src")));
    await page.click("[data-module='demo-page']");
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher, demoPage], nativeBridge: true });
});

test("a late native app resolution cannot replace the newly selected module", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      window.OrqellaClient = { version: 1, client: "desktop",
        resolveApp: () => new Promise(resolve => { window.finishOrigin = resolve; }) };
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

test("Back traverses the app then stops at a safe return view; Forward cannot replay the launch", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    let launches = 0;
    page.on("request", request => {
      if (new URL(request.url()).searchParams.has("__orqella_access")) launches++;
    });
    await page.click("[data-module='demo-launcher']");
    const app = page.frameLocator("#appFrame");
    await page.locator("#appFrame:not(.app-frame-loading)").waitFor();
    assert.match(await page.title(), /demo · test/i);
    await app.getByText("Details").evaluate(link => link.click());
    await app.getByText("Inner page").waitFor();
    // A child-only traversal does not produce a main-frame load.
    await page.evaluate(() => history.back());
    await app.getByText("Details").waitFor();
    await page.evaluate(() => history.back());
    await page.getByRole("button", { name: "Reopen module" }).waitFor();
    assert.equal(await page.locator("#appSurface").isVisible(), false);
    assert.equal(await page.locator("#moduleFrame").getAttribute("src"), "about:blank");
    await page.evaluate(() => history.forward());
    await page.waitForFunction(() => !!history.state?.orqellaApp);
    assert.equal(launches, 1);
    await page.click("#reopenModule");
    await app.getByText("Details").waitFor();
    assert.equal(launches, 2);
    await page.reload();
    await page.locator("#reopenModule").waitFor();
    assert.equal(launches, 2);
    await page.click("#appHome");
    await page.locator("#ecosystem").waitFor();
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher], dashboardHome: false });
});

test("independent Desktop windows leave their launcher mounted and never take over navigation", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.evaluate(() => {
      window.OrqellaClient.appWindows = true;
      window.OrqellaClient.resolveApp = () => "http://localhost:41357/";
      window.OrqellaClient.openApp = (_, signal, close) => {
        window.closeWindow = close;
        return true;
      };
    });
    await page.click("[data-module='demo-launcher']");
    await page.waitForFunction(() => !!window.closeWindow);
    assert.ok(await page.locator("#moduleFrame").isVisible());
    assert.equal(await page.locator("#appSurface").isVisible(), false);
    await page.click("[data-module='demo-page']");
    await page.evaluate(() => window.closeWindow());
    await page.frameLocator("#moduleFrame").getByText("Page ready").waitFor();
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher, demoPage], nativeBridge: true });
});

test("native Close retires only its launcher and a stale close cannot replace new navigation", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    page.setDefaultTimeout(5000);
    await page.evaluate(() => {
      window.closers = [];
      window.OrqellaClient.resolveApp = () => "http://localhost:41357/";
      window.OrqellaClient.openApp = (_, signal, close) => {
        window.closers.push({ signal, close });
        return true;
      };
    });
    await page.click("[data-module='demo-launcher']");
    await page.waitForFunction(() => window.closers.length === 1 && !document.querySelector("#appSurface").hidden);
    await page.evaluate(() => window.closers[0].close());
    await page.click("#reopenModule");
    await page.waitForFunction(() => window.closers.length === 2 && !document.querySelector("#appSurface").hidden);
    await page.click("[data-module='demo-page']");
    assert.ok(await page.evaluate(() => {
      window.closers[1].close();
      return window.closers.every(entry => entry.signal.aborted);
    }));
    await page.frameLocator("#moduleFrame").getByText("Page ready").waitFor();
    assert.deepEqual(errors, []);
  }, { modules: [demoModule, demoLauncher, demoPage], nativeBridge: true });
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

const REMEMBERED_A = "11111111-1111-4111-8111-111111111111";
const REMEMBERED_B = "22222222-2222-4222-8222-222222222222";
const REMEMBERED_FEATURE = ["views.approvals.local.v1"];

test("remembered module UI stays absent without the local Desktop capability", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      window.remoteCalls = [];
      const record = name => async () => {
        remoteCalls.push(name);
        return { available: true, reason: "ready" };
      };
      window.OrqellaClient = {
        version: 1, client: "android", rememberedModuleViews: true,
        rememberedModuleAvailability: record("availability"),
        listRememberedModules: async () => { remoteCalls.push("list"); return []; },
        statusRememberedModule: record("status"),
        reviewRememberedModule: record("review"),
        confirmRememberedModule: record("confirm"),
        reconcileRememberedModule: record("reconcile"),
        cancelRememberedModule: record("cancel"),
        openRememberedModule: record("open"),
        forgetRememberedModule: record("forget"),
        retryRememberedModuleForget: record("retry"),
      };
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForSelector("#settingsModuleSelect");
    assert.equal(await page.locator("[data-remembered-detail]").count(), 0);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem");
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(await page.evaluate(() => remoteCalls), []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE });
});

test("App details explicitly reviews and confirms remembered access without automatic enrollment", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      window.__rememberedList = [];
      const mock = window.__rememberedMock;
      mock.list = async () => window.__rememberedList;
      mock.review = async input => ({ action: A, module: input.module, resourceName: "Demo page resource",
        permissions: ["storage", "backend"], expiresInSecs: 120 });
      mock.confirm = async action => {
        window.__rememberedList = [{ action, module: "demo-page", label: "Demo page", phase: "remembered",
          localPurgeComplete: false, hubRevokeComplete: false }];
        return { action, phase: "remembered" };
      };
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    let calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.deepEqual(calls, ["availability", "list"]);
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.waitFor({ state: "visible" });
    await modal.getByRole("heading", { name: "Remember Demo page on this device?" }).waitFor();
    const copy = await modal.innerText();
    assert.match(copy, /test \(local\) · demo-page 1\.0\.0/);
    assert.match(copy, /storage/);
    assert.match(copy, /backend/);
    assert.match(copy, /lasts until you Forget or revoke it/);
    assert.match(copy, /Local drafts and app data stay on this device/);
    assert.match(copy, /Forget clears this app’s drafts, access and local data/);
    assert.match(copy, /expires in 120 seconds; this is only the review timeout/);
    await modal.getByRole("button", { name: "Confirm and remember" }).click();
    await modal.getByRole("heading", { name: "Remembered on this device" }).waitFor();
    calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.deepEqual(calls.filter(call => call.method === "confirm"), [{ method: "confirm", action: REMEMBERED_A }]);
    assert.equal(calls.filter(call => call.method === "open").length, 0);
    await modal.locator("#rememberedCancel").click();
    await modal.waitFor({ state: "hidden" });
    await detail.getByText("Opening this app from Home uses its remembered app window").waitFor();
    assert.equal(await detail.getByRole("button", { name: "Open app window" }).count(), 1);
    assert.equal(await detail.getByRole("button", { name: "Open another view" }).count(), 1);
    assert.equal(await detail.getByRole("button", { name: "Forget" }).count(), 1);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("canceling a review modal retires the exact pending action and never claims an uncertain cancel succeeded", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [];
      mock.review = async input => ({ action: A, module: input.module, resourceName: "Demo page resource",
        permissions: ["storage"], expiresInSecs: 90 });
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    const remember = detail.getByRole("button", { name: "Remember on this device" });
    await remember.click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Remember Demo page on this device?" }).waitFor();
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    let calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.deepEqual(calls.filter(call => call.method === "cancel"), [{ method: "cancel", action: REMEMBERED_A }]);
    assert.equal(calls.filter(call => call.method === "confirm").length, 0);
    await page.waitForSelector("[data-remembered-detail='demo-page'] [data-remembered-review='demo-page']:focus");

    await page.evaluate((B) => {
      const mock = window.__rememberedMock;
      mock.review = async input => ({ action: B, module: input.module, resourceName: "Demo page resource",
        permissions: ["storage"], expiresInSecs: 90 });
      mock.cancel = async action => {
        throw Object.assign(new Error("uncertain"), { code: "uncertain_commit", action });
      };
      mock.reconcile = async action => ({ action, phase: "not_remembered" });
    }, REMEMBERED_B);
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    await modal.getByRole("heading", { name: "Remember Demo page on this device?" }).waitFor();
    await modal.getByRole("button", { name: "Cancel" }).click();
    await modal.getByRole("heading", { name: "Review not discarded" }).waitFor();
    assert.match(await modal.innerText(), /pending review could not be discarded; approval outcome is unconfirmed/);
    assert.equal(await modal.getByRole("button", { name: "Confirm and remember" }).count(), 0);
    await modal.getByRole("button", { name: "Reconcile status" }).click();
    await modal.getByRole("heading", { name: "Not remembered" }).waitFor();
    calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.deepEqual(calls.filter(call => call.method === "reconcile"), [{ method: "reconcile", action: REMEMBERED_B }]);
    assert.equal(calls.filter(call => call.method === "confirm").length, 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("keychain and cleanup review failures are precise, and uncertain confirm uses read-only reconcile", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      const mock = window.__rememberedMock;
      mock.list = async () => [];
      mock.review = async () => { throw Object.assign(new Error("keychain"), { code: "keychain_unavailable" }); };
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Could not remember app" }).waitFor();
    assert.match(await modal.innerText(), /system keychain is locked or unavailable\. Approval was not confirmed/);
    assert.equal(await modal.getByRole("button", { name: "Confirm and remember" }).count(), 0);
    await modal.locator("#rememberedCancel").click();
    await page.evaluate(() => {
      window.__rememberedMock.review = async () => { throw Object.assign(new Error("cleanup"), { code: "cleanup_pending" }); };
    });
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    await modal.getByRole("heading", { name: "Could not remember app" }).waitFor();
    assert.match(await modal.innerText(), /Keychain cleanup is still pending\. The operation did not complete/);
    await modal.locator("#rememberedCancel").click();

    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.review = async input => ({ action: A, module: input.module, resourceName: "Demo page resource",
        permissions: ["storage"], expiresInSecs: 90 });
      mock.confirm = async action => ({ action, phase: "uncertain" });
      mock.reconcile = async action => {
        window.__rememberedList = [{ action, module: "demo-page", label: "Demo page", phase: "remembered",
          localPurgeComplete: false, hubRevokeComplete: false }];
        return { action, phase: "remembered" };
      };
      window.__rememberedList = [];
      mock.list = async () => window.__rememberedList;
    }, REMEMBERED_A);
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    await modal.getByRole("heading", { name: "Remember Demo page on this device?" }).waitFor();
    await modal.getByRole("button", { name: "Confirm and remember" }).click();
    await modal.getByRole("heading", { name: "Approval not confirmed" }).waitFor();
    assert.match(await modal.innerText(), /Check status before trying again; do not repeat confirmation/);
    assert.equal(await modal.getByRole("button", { name: "Confirm and remember" }).count(), 0);
    await modal.getByRole("button", { name: "Reconcile status" }).click();
    await modal.getByRole("heading", { name: "Remembered on this device" }).waitFor();
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.equal(calls.filter(call => call.method === "confirm").length, 1);
    assert.deepEqual(calls.filter(call => call.method === "reconcile"), [{ method: "reconcile", action: REMEMBERED_A }]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("remembered Home activation focuses or opens natively, with explicit duplicate only on request", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      const remembered = { action: A, module: "demo-page", label: "Demo page", phase: "remembered",
        localPurgeComplete: false, hubRevokeComplete: false };
      mock.list = async () => [remembered];
      mock.open = async input => ({ state: input.duplicate ? "opened" : "focused", action: A });
      mock.review = async () => { throw new Error("review must not run on launch"); };
      mock.confirm = async () => { throw new Error("confirm must not run on launch"); };
    }, REMEMBERED_A);
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.getByText("Focused Demo page app window.").waitFor();
    assert.equal(await page.locator('#moduleFrame[src^="/m/demo-page/"]').count(), 0);
    assert.equal(await page.locator("#moduleHost").isVisible(), false);
    let calls = await page.evaluate(() => __rememberedMock.calls);
    assert.deepEqual(calls.map(call => call.method), ["open"]);
    assert.deepEqual(calls[0].input, { module: "demo-page", duplicate: false });

    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Opening this app from Home uses its remembered app window").waitFor();
    await detail.getByRole("button", { name: "Open another view" }).click();
    await detail.getByText("Opened another app window.").waitFor();
    await detail.getByRole("button", { name: "Open app window" }).click();
    await detail.getByText("Focused the existing app window.").waitFor();
    calls = await page.evaluate(() => __rememberedMock.calls);
    assert.deepEqual(calls.filter(call => call.method === "open").map(call => call.input), [
      { module: "demo-page", duplicate: false },
      { action: REMEMBERED_A, module: "demo-page", duplicate: true },
      { action: REMEMBERED_A, module: "demo-page", duplicate: false },
    ]);
    assert.equal(calls.filter(call => call.method === "review" || call.method === "confirm").length, 0);
    assert.equal(await page.locator('#moduleFrame[src^="/m/demo-page/"]').count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("unremembered native open falls back to embedded once, while ambiguity and native failure do not duplicate work", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.deepEqual(calls, ["open"]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });

  await withPage(async (page, errors) => {
    await page.evaluate(({ A, B }) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [
        { action: A, module: "demo-page", label: "First approval", phase: "remembered",
          localPurgeComplete: false, hubRevokeComplete: false },
        { action: B, module: "demo-page", label: "Second approval", phase: "remembered",
          localPurgeComplete: false, hubRevokeComplete: false },
      ];
      mock.open = async input => input.action === B
        ? { state: "opened", action: B }
        : { state: "ambiguous", action: null };
    }, { A: REMEMBERED_A, B: REMEMBERED_B });
    await page.click('.eco-first [data-open-module="demo-page"]');
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Choose a remembered approval for Demo page" }).waitFor();
    await modal.getByRole("button", { name: /Second approval/ }).click();
    await page.getByText("Opened Demo page in a new window.").waitFor();
    await modal.waitFor({ state: "hidden" });
    assert.equal(await page.locator('#moduleFrame[src^="/m/demo-page/"]').count(), 0);
    let calls = await page.evaluate(() => __rememberedMock.calls);
    assert.deepEqual(calls.filter(call => call.method === "open").map(call => call.input), [
      { module: "demo-page", duplicate: false },
      { action: REMEMBERED_B, module: "demo-page", duplicate: false },
    ]);

    await page.evaluate(() => {
      window.__rememberedMock.open = async () => {
        throw Object.assign(new Error("changed"), { code: "connection_changed" });
      };
    });
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.getByText(/Could not open Demo page:.*dashboard session or computer changed/).waitFor();
    assert.equal(await page.locator('#moduleFrame[src^="/m/demo-page/"]').count(), 0);
    calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.equal(calls.filter(method => method === "open").length, 3);
    await page.evaluate(() => { window.__rememberedMock.open = async () => null; });
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.getByText(/Could not open Demo page:.*invalid response.*status couldn’t be confirmed/).waitFor();
    assert.equal(await page.locator('#moduleFrame[src^="/m/demo-page/"]').count(), 0);
    calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.equal(calls.filter(method => method === "open").length, 4);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("D012 Forget confirms explicitly, shows local/hub pending flags, retries explicitly, and never calls server revoke directly", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    const writes = [];
    page.on("request", request => {
      if (request.method() === "POST" && request.url().includes("/api/v1/views/approvals/revoke")) writes.push(request.url());
    });
    await page.route("**/api/v1/views/approvals", route => route.fulfill({ json: { approvals: [] } }));
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      let phase = "remembered";
      const summary = () => phase === "forgotten"
        ? { action: A, module: "", label: "", phase: "forgotten", localPurgeComplete: true, hubRevokeComplete: true }
        : phase === "pending"
          ? { action: A, module: "demo-page", label: "Demo page", phase: "pending-forget-revoke",
            localPurgeComplete: true, hubRevokeComplete: false }
          : { action: A, module: "demo-page", label: "Demo page", phase: "remembered",
            localPurgeComplete: false, hubRevokeComplete: false };
      mock.list = async () => [summary()];
      mock.forget = async action => {
        phase = "pending";
        return { action, phase: "pending", localPurgeComplete: true, hubRevokeComplete: false };
      };
      mock.retry = async action => {
        phase = "forgotten";
        return { action, phase: "forgotten", localPurgeComplete: true, hubRevokeComplete: true };
      };
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='access']");
    const approvals = page.locator("#rememberedApprovals");
    await approvals.getByText("Remembered on this device").waitFor();
    await approvals.getByRole("button", { name: "Forget" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Forget Demo page?" }).waitFor();
    assert.match(await modal.innerText(), /clears Demo page’s local drafts, app data and access/);
    assert.match(await modal.innerText(), /Close keeps the approval and drafts/);
    await modal.getByRole("button", { name: "Cancel" }).click();
    await modal.waitFor({ state: "hidden" });
    assert.equal((await page.evaluate(() => __rememberedMock.calls.filter(call => call.method === "forget").length)), 0);
    await approvals.getByText("Remembered on this device").waitFor();

    await approvals.getByRole("button", { name: "Forget" }).click();
    await modal.getByRole("button", { name: "Forget on this device" }).click();
    await modal.getByRole("heading", { name: "Forget app" }).waitFor();
    let text = await modal.innerText();
    assert.match(text, /Cleared on this device; hub revocation pending/);
    assert.match(text, /Local app data: Cleared on this device/);
    assert.match(text, /Hub approval: Hub revocation pending/);
    await modal.locator("#rememberedCancel").click();
    await modal.waitFor({ state: "hidden" });
    await approvals.getByText("Cleared on this device; hub revocation pending.").waitFor();
    assert.equal(await approvals.getByRole("button", { name: "Retry Forget" }).count(), 1);
    assert.equal(writes.length, 0);
    await approvals.getByRole("button", { name: "Retry Forget" }).click();
    await approvals.getByText("No active remembered approvals for this sign-in.").waitFor();
    const historyDetails = approvals.locator("details.small", { hasText: "Forgotten or revoked approvals (1)" });
    await historyDetails.waitFor();
    await historyDetails.locator(":scope > summary").click();
    assert.match(await historyDetails.innerText(), /Forgotten on this device and hub approval revoked/);
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.deepEqual(calls.filter(call => call.method === "forget"), [{ method: "forget", action: REMEMBERED_A }]);
    assert.deepEqual(calls.filter(call => call.method === "retry"), [{ method: "retry", action: REMEMBERED_A }]);
    assert.equal(writes.length, 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("remembered list/status reads abort on navigation and stale responses never overwrite the current view", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      const mock = window.__rememberedMock;
      window.__rememberedReads = [];
      mock.list = () => {
        const signal = window.__rememberedMock.signals.list;
        return new Promise(resolve => window.__rememberedReads.push({ resolve, signal }));
      };
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    await page.waitForFunction(() => window.__rememberedReads.length === 1);
    assert.equal(await page.evaluate(() => window.__rememberedReads[0].signal.aborted), false);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem");
    await page.waitForFunction(() => window.__rememberedReads[0].signal.aborted === true);
    await page.evaluate((A) => {
      window.__rememberedReads[0].resolve([{ action: A, module: "demo-page", label: "Stale remembered",
        phase: "remembered", localPurgeComplete: false, hubRevokeComplete: false }]);
    }, REMEMBERED_A);
    await page.evaluate(() => {
      window.__rememberedReads.length = 0;
      window.__rememberedMock.list = async () => [];
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    assert.doesNotMatch(await detail.innerText(), /Stale remembered/);
    let calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action || null })));
    assert.equal(calls.filter(call => call.method === "review" || call.method === "confirm" || call.method === "open").length, 0);

    await page.route("**/api/v1/views/approvals", route => route.fulfill({ json: { approvals: [] } }));
    await page.evaluate(() => {
      window.__approvalRead = null;
      window.__rememberedMock.list = () => {
        const signal = window.__rememberedMock.signals.list;
        return new Promise(resolve => { window.__approvalRead = { resolve, signal }; });
      };
    });
    await page.click("[data-settings-tab='access']");
    await page.waitForFunction(() => Boolean(window.__approvalRead));
    assert.equal(await page.evaluate(() => window.__approvalRead.signal.aborted), false);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem");
    await page.waitForFunction(() => window.__approvalRead.signal.aborted === true);
    await page.evaluate((A) => {
      window.__approvalRead.resolve([{ action: A, module: "demo-page", label: "Stale approval",
        phase: "remembered", localPurgeComplete: false, hubRevokeComplete: false }]);
      window.__rememberedMock.list = async () => [];
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='access']");
    await page.locator("#rememberedApprovals").getByText("No active remembered approvals for this sign-in.").waitFor();
    assert.doesNotMatch(await page.locator("#rememberedApprovals").innerText(), /Stale approval/);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("startup, refresh and bookmarked module routes keep embedded behavior and never replay native open", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.waitForSelector("#ecosystem");
    assert.deepEqual(await page.evaluate(() => __rememberedMock.calls.filter(call =>
      ["review", "confirm", "open"].includes(call.method))), []);
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [{ action: A, module: "demo-page", label: "Demo page", phase: "remembered",
        localPurgeComplete: false, hubRevokeComplete: false }];
      mock.open = async input => ({ state: "opened", action: A, input });
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Opening this app from Home uses its remembered app window").waitFor();
    assert.equal(await page.evaluate(() => __rememberedMock.calls.filter(call =>
      ["review", "confirm", "open"].includes(call.method)).length), 0);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem");
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.getByText("Opened Demo page in a new window.").waitFor();
    assert.equal(await page.evaluate(() => __rememberedMock.calls.filter(call => call.method === "open").length), 1);

    await page.click('[data-module="demo-page"]');
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(await page.evaluate(() => __rememberedMock.calls.filter(call =>
      ["review", "confirm", "open"].includes(call.method))), []);
    await page.goto(new URL("/?module=demo-page", page.url()).href, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.deepEqual(await page.evaluate(() => __rememberedMock.calls.filter(call =>
      ["review", "confirm", "open"].includes(call.method))), []);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("remote remembered availability hides opt-in and keeps embedded Home launch", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate(() => {
      const mock = window.__rememberedMock;
      mock.availability = async () => ({ available: false, reason: "remote" });
      mock.list = async () => { throw new Error("list must not run for unavailable remote"); };
      mock.open = async () => { throw Object.assign(new Error("remote"), { code: "unsupported" }); };
    });
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText(/not available for this remote connection/).waitFor();
    assert.equal(await detail.getByRole("button", { name: "Remember on this device" }).count(), 0);
    let calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.deepEqual(calls, ["availability"]);
    await page.click(".brand");
    await page.waitForSelector("#ecosystem");
    await page.click('.eco-first [data-open-module="demo-page"]');
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.deepEqual(calls, ["availability", "open"]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("confirm keychain failure is precise and offers read-only reconcile without replaying confirmation", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [];
      mock.review = async input => ({ action: A, module: input.module, resourceName: "Demo page resource",
        permissions: ["storage"], expiresInSecs: 90 });
      mock.confirm = async () => { throw Object.assign(new Error("keychain"), { code: "keychain_unavailable" }); };
      mock.reconcile = async action => ({ action, phase: "not_remembered" });
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("button", { name: "Confirm and remember" }).click();
    await modal.getByRole("heading", { name: "Keychain unavailable" }).waitFor();
    assert.match(await modal.innerText(), /system keychain is locked or unavailable\. Approval was not confirmed/);
    assert.equal(await modal.getByRole("button", { name: "Confirm and remember" }).count(), 0);
    await modal.getByRole("button", { name: "Reconcile status" }).click();
    await modal.getByRole("heading", { name: "Not remembered" }).waitFor();
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.equal(calls.filter(call => call.method === "confirm").length, 1);
    assert.deepEqual(calls.filter(call => call.method === "reconcile"), [{ method: "reconcile", action: REMEMBERED_A }]);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("programmatic module navigation stays embedded and cannot trigger remembered native launch", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [{ action: A, module: "demo-page", label: "Demo page", phase: "remembered",
        localPurgeComplete: false, hubRevokeComplete: false }];
      mock.open = async input => ({ state: "opened", action: input.action || A });
    }, REMEMBERED_A);
    await page.click('[data-module="demo-links"]');
    await page.waitForSelector('#moduleFrame[src^="/m/demo-links/"]');
    const frame = page.frameLocator("#moduleFrame");
    await frame.locator("#status", { hasText: "ready" }).waitFor();
    const result = await frame.locator("body").evaluate(async () => {
      try {
        return await window.orqella.call("modules.open", { module: "demo-page", node: "local", path: "/" });
      } catch (error) {
        return { error: error.message };
      }
    });
    assert.ok(result?.ok === true || /disconnected/i.test(result?.error || ""), JSON.stringify(result));
    await page.waitForSelector('#moduleFrame[src^="/m/demo-page/"]');
    assert.equal(await page.evaluate(() => __rememberedMock.calls.filter(call => call.method === "open").length), 0);
    assert.equal(await page.locator("#moduleHost").isVisible(), true);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage, demoLinks], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("completed Forget shows no Retry control in modal or history", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/views/approvals", route => route.fulfill({ json: { approvals: [] } }));
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      window.__forgetDone = false;
      mock.list = async () => [window.__forgetDone
        ? { action: A, module: "", label: "", phase: "forgotten", localPurgeComplete: true, hubRevokeComplete: true }
        : { action: A, module: "demo-page", label: "Demo page", phase: "remembered",
            localPurgeComplete: false, hubRevokeComplete: false }];
      mock.forget = async action => {
        window.__forgetDone = true;
        return { action, phase: "forgotten", localPurgeComplete: true, hubRevokeComplete: true };
      };
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='access']");
    const approvals = page.locator("#rememberedApprovals");
    await approvals.getByRole("button", { name: "Forget" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("button", { name: "Forget on this device" }).click();
    await modal.getByRole("heading", { name: "Forget app" }).waitFor();
    assert.match(await modal.innerText(), /Forgotten on this device and hub approval revoked/);
    assert.equal(await modal.locator("#rememberedRetryForget").count(), 0);
    await modal.locator("#rememberedCancel").click();
    await modal.waitFor({ state: "hidden" });
    const historyDetails = approvals.locator("details.small", { hasText: "Forgotten or revoked approvals (1)" });
    await historyDetails.waitFor();
    assert.equal(await historyDetails.getByRole("button", { name: "Retry Forget" }).count(), 0);
    await approvals.getByText("No active remembered approvals for this sign-in.").waitFor();
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("Back during held review retires the stale modal and cancels the exact pending action without false rollback", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [];
      mock.review = () => new Promise(resolve => { window.__heldReview = resolve; });
      mock.cancel = async () => { throw Object.assign(new Error("uncertain"), { code: "uncertain_commit" }); };
      mock.confirm = async () => { throw new Error("confirm must not run"); };
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Remember on this device" }).waitFor();
    await page.waitForFunction(() => typeof window.__heldReview === "function");
    assert.equal(await page.evaluate(() => __rememberedMock.signals.review.aborted), false);
    await page.goBack();
    await modal.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => __rememberedMock.signals.review.aborted), true);
    await page.evaluate((A) => window.__heldReview({
      action: A, module: "demo-page", resourceName: "Demo page resource",
      permissions: ["storage"], expiresInSecs: 90,
    }), REMEMBERED_A);
    await page.waitForFunction(() => __rememberedMock.calls.filter(call => call.method === "cancel").length === 1);
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => ({ method: call.method, action: call.action })));
    assert.deepEqual(calls.filter(call => call.method === "cancel"), [{ method: "cancel", action: REMEMBERED_A }]);
    assert.equal(calls.filter(call => call.method === "confirm").length, 0);
    assert.equal(await modal.isVisible(), false);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("programmatic navigation retires a held chooser and aborts its stale list read", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.open = async input => input.action
        ? { state: "opened", action: input.action }
        : { state: "ambiguous", action: null };
      mock.list = () => new Promise(resolve => { window.__heldChooser = resolve; });
    }, REMEMBERED_A);
    await page.click('.eco-first [data-open-module="demo-page"]');
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Choose a remembered approval for Demo page" }).waitFor();
    await page.waitForFunction(() => typeof window.__heldChooser === "function");
    assert.equal(await page.evaluate(() => __rememberedMock.signals.list.aborted), false);
    await page.evaluate(() => document.querySelector("[data-view='settings']").click());
    await modal.waitFor({ state: "hidden" });
    await page.waitForSelector("#settingsView:not([hidden])");
    assert.equal(await page.evaluate(() => __rememberedMock.signals.list.aborted), true);
    await page.evaluate((A) => window.__heldChooser([
      { action: A, module: "demo-page", label: "Stale approval", phase: "remembered",
        localPurgeComplete: false, hubRevokeComplete: false },
    ]), REMEMBERED_A);
    await page.waitForTimeout(50);
    assert.equal(await modal.isVisible(), false);
    const opens = await page.evaluate(() => __rememberedMock.calls.filter(call => call.method === "open").length);
    assert.equal(opens, 1);
    assert.equal(await page.locator('#moduleFrame[src^="/m/demo-page/"]').count(), 0);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("navigation during an accepted in-flight confirm retires modal without cancel or replay", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [];
      mock.review = async input => ({ action: A, module: input.module, resourceName: "Demo page resource",
        permissions: ["storage"], expiresInSecs: 90 });
      mock.confirm = () => new Promise(resolve => { window.__heldConfirm = resolve; });
      mock.cancel = async () => { throw new Error("cancel must not run for accepted commit"); };
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    await detail.getByText("Not remembered on this device").waitFor();
    await detail.getByRole("button", { name: "Remember on this device" }).click();
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("button", { name: "Confirm and remember" }).click();
    await modal.getByRole("heading", { name: "Remember Demo page on this device?" }).waitFor();
    await page.waitForFunction(() => typeof window.__heldConfirm === "function");
    await page.evaluate(() => document.querySelector(".brand").click());
    await modal.waitFor({ state: "hidden" });
    await page.evaluate((A) => {
      window.__rememberedMock.list = async () => [{ action: A, module: "demo-page", label: "Demo page",
        phase: "remembered", localPurgeComplete: false, hubRevokeComplete: false }];
      window.__heldConfirm({ action: A, phase: "remembered" });
    }, REMEMBERED_A);
    await page.waitForTimeout(100);
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.equal(calls.filter(method => method === "confirm").length, 1);
    assert.equal(calls.filter(method => method === "cancel").length, 0);
    assert.equal(await modal.isVisible(), false);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});

test("Access & Devices native actions stay hidden on a remote selected computer and make no action calls", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.route("**/api/v1/views/approvals", route => route.fulfill({ json: { approvals: [] } }));
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      mock.list = async () => [{ action: A, module: "demo-page", label: "Demo page", phase: "remembered",
        localPurgeComplete: false, hubRevokeComplete: false }];
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='access']");
    const approvals = page.locator("#rememberedApprovals");
    await approvals.getByText("Select this local computer to manage this device-local remembered record.").waitFor();
    assert.equal(await approvals.getByRole("button", { name: "Forget" }).count(), 0);
    assert.equal(await approvals.getByRole("button", { name: "Reconcile status" }).count(), 0);
    assert.equal(await approvals.getByRole("button", { name: "Cancel review" }).count(), 0);
    assert.equal(await approvals.getByRole("button", { name: "Retry Forget" }).count(), 0);
    const calls = await page.evaluate(() => __rememberedMock.calls.map(call => call.method));
    assert.deepEqual(calls, ["availability", "list"]);
    assert.deepEqual(errors, []);
  }, {
    dashboardHome: false,
    modules: [demoPage],
    infoFeatures: REMEMBERED_FEATURE,
    remembered: true,
    localStorage: { "orqella.node": "peer" },
    nodes: [
      { id: "local", name: "Here", online: true, local: true, machine_id: "fixture" },
      { id: "peer", name: "Peer", online: true, machine_id: "peer-machine" },
    ],
  });
});

test("keyboard modal focus restores cancel-pending and equivalent Access & Devices controls after rerender", { skip: domSkip }, async () => {
  await withPage(async (page, errors) => {
    await page.evaluate((A) => {
      window.__rememberedMock.list = async () => [{ action: A, module: "demo-page", label: "Demo page",
        phase: "unconfirmed", localPurgeComplete: false, hubRevokeComplete: false }];
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='modules']");
    const detail = page.locator("[data-remembered-detail='demo-page']");
    const cancelReview = detail.locator(`[data-remembered-cancel-pending="${REMEMBERED_A}"]`);
    await cancelReview.waitFor();
    await cancelReview.focus();
    await page.keyboard.press("Enter");
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Discard pending review?" }).waitFor();
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    const focused = await page.evaluate(() => ({
      attr: document.activeElement?.getAttribute("data-remembered-cancel-pending"),
      text: document.activeElement?.textContent,
    }));
    assert.equal(focused.attr, REMEMBERED_A);
    assert.match(focused.text, /Cancel review/);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });

  await withPage(async (page, errors) => {
    await page.route("**/api/v1/views/approvals", route => route.fulfill({ json: { approvals: [] } }));
    await page.evaluate((A) => {
      const mock = window.__rememberedMock;
      let pending = false;
      mock.list = async () => [pending
        ? { action: A, module: "demo-page", label: "Demo page", phase: "pending-forget-revoke",
            localPurgeComplete: true, hubRevokeComplete: false }
        : { action: A, module: "demo-page", label: "Demo page", phase: "remembered",
            localPurgeComplete: false, hubRevokeComplete: false }];
      mock.forget = async action => {
        pending = true;
        return { action, phase: "pending", localPurgeComplete: true, hubRevokeComplete: false };
      };
    }, REMEMBERED_A);
    await page.click("[data-view='settings']");
    await page.click("[data-settings-tab='access']");
    const approvals = page.locator("#rememberedApprovals");
    const forget = approvals.locator(`[data-remembered-forget="${REMEMBERED_A}"]`);
    await forget.waitFor();
    await forget.focus();
    await page.keyboard.press("Enter");
    const modal = page.locator("#rememberedModal");
    await modal.getByRole("heading", { name: "Forget Demo page?" }).waitFor();
    await modal.locator("#rememberedForgetConfirm").focus();
    await page.keyboard.press("Enter");
    await modal.getByRole("heading", { name: "Forget app" }).waitFor();
    const retry = approvals.locator(`[data-remembered-retry-forget="${REMEMBERED_A}"]`);
    await retry.waitFor();
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    const focused = await page.evaluate(() => ({
      attr: document.activeElement?.getAttribute("data-remembered-retry-forget"),
      text: document.activeElement?.textContent,
    }));
    assert.equal(focused.attr, REMEMBERED_A);
    assert.match(focused.text, /Retry Forget/);
    assert.deepEqual(errors, []);
  }, { dashboardHome: false, modules: [demoPage], infoFeatures: REMEMBERED_FEATURE, remembered: true });
});
