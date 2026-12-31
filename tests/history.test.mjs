import assert from "node:assert/strict";
import test from "node:test";
import { loadActivity } from "./activity.mjs";

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright").catch(() => null);

test("change history stays on the hub and opens review screens without applying changes", {
  skip: !playwright && "playwright is not installed",
}, async (t) => {
  const browser = process.env.ORQELLA_TEST_BROWSER === "firefox"
    ? await playwright.firefox.launch({ headless: true })
    : await playwright.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 700 } });
  await page.setContent(`
    <button data-view="build">Build</button>
    <button id="showModuleHistory">History &amp; recovery</button>
    <div id="settingsModulePanel"><details><summary>Troubleshooting</summary><button data-sidecar-log="demo">Show log</button></details></div>
    <button data-machine-action="local">Check for updates</button>
    <h2 id="updatesHeading" tabindex="-1">Updates</h2>
    <div id="history"></div>`);
  await loadActivity(page);
  await page.addScriptTag({ path: new URL("../js/history.js", import.meta.url).pathname });
  await page.evaluate(async () => {
    const state = {
      info: { api: { current: "1", min: "1" }, node: { name: "Hub" } },
      node: "local", localModules: [{ id: "demo", backend: "sidecar" }],
    };
    window.calls = [];
    window.state = state;
    window.OrqellaSettings = {
      openTask: task => {
        calls.push(`settings:${task}`);
        if (task === "updates") document.getElementById("updatesHeading").focus({ preventScroll: true });
      },
    };
    document.querySelector("[data-view]").onclick = () => calls.push("build");
    document.getElementById("showModuleHistory").onclick = () => calls.push("review");
    document.querySelector("[data-sidecar-log]").onclick = () => calls.push("unexpected log");
    document.querySelector("[data-machine-action]").onclick = () => calls.push("unexpected update");
    window.feed = {
      audit_enabled: true,
      events: ["build.edit", "backup.code", "module.permissions", "update.failed", "module.sidecar.restart"].map((action) => ({
        action, at: "2026-12-01T00:00:00Z", module: action.startsWith("update.") ? null : "demo",
        source: "Audit log", prompt: "private", url: "https://private", log: "private",
      })),
    };
    window.OrqellaApi = { activity: OrqellaWorkspace.createActivity({
      request: async (path) => {
        calls.push(path);
        if (window.failure) throw window.failure;
        return window.feed;
      },
    }) };
    await window.OrqellaHistory.mount({
      container: document.getElementById("history"), state,
      toast: (message) => calls.push(message),
      render: () => calls.push(`${state.node}:${state.settingsTab}:${state.settingsModule}`),
    });
  });
  const history = page.locator("#history");
  const button = (name) => history.getByRole("button", { name, exact: true });
  assert.match(await history.innerText(), /Serving hub: Hub/);
  assert.doesNotMatch(await history.innerText(), /private/);
  await button("Build sessions").click();
  await button("Update controls").click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "updatesHeading");
  assert.notEqual(await page.evaluate(() => document.activeElement.dataset.machineAction), "local");
  await button("Go to sidecar log").click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.sidecarLog), "demo");
  await button("Review saved copies").first().click();
  await page.evaluate(() => { window.state.node = "other"; });
  await button("Module settings").first().click();
  await button("Review saved copies").first().click();
  assert.deepEqual(await page.evaluate(() => window.calls), [
    "/api/v1/history", "build", "settings:updates", "local:modules:demo", "local:modules:demo", "review",
    "Select the serving hub", "Select the serving hub",
  ]);
  await page.evaluate(() => { window.failure = { status: 404, message: "private" }; });
  await button("Refresh").click();
  assert.match(await history.innerText(), /Update the serving hub/);
  assert.doesNotMatch(await history.innerText(), /private|Agent edit/);
  await page.evaluate(() => {
    window.failure = null;
    window.feed = { audit_enabled: false, events: [] };
  });
  await button("Refresh").click();
  assert.match(await history.innerText(), /Log Events is off.*No recent changes/);
});
