import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

const kit = process.env.ORQELLA_SHELL_KIT;
test("Build recovers private work across a real hub restart without invoking an agent", {
  skip: !kit && "requires ORQELLA_SHELL_KIT", timeout: 60000,
}, async t => {
  const { machine } = await import(resolve(kit, "conformance/fleet.mjs"));
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
  const hub = await machine(t, { machineId: "desk", web: new URL("../..", import.meta.url).pathname,
    buildAgent: "process.exit(0);" });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("dialog", dialog => dialog.accept());
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let starts = 0;
  await page.route("**/nodes/local/build/workshop", route => {
    if (route.request().method() !== "POST") return route.continue();
    starts++;
    return route.abort();
  });
  await hub.unlock(page, "/");
  await page.locator('[data-view="build"]').click();
  await page.locator("#buildPrompt:enabled").fill("Private build instructions");
  await page.locator("#startBuild:enabled").click();
  await page.locator("#buildFeedback", { hasText: "Could not confirm start" }).waitFor();
  assert.equal(starts, 1);
  await hub.stop();
  await hub.restart();
  // Local proof renews only the fixture's cookie; the original document keeps
  // its history/view identity. Production scoped renewal is a separate gate.
  const unlock = await context.newPage();
  await hub.unlock(unlock, "/__orqella/recovery");
  await unlock.close();
  await page.reload();
  await page.locator('[data-view="build"]').click();
  await page.locator("#buildPrompt:enabled").waitFor();
  assert.equal(await page.inputValue("#buildPrompt"), "Private build instructions");
  assert.equal(await page.locator("#buildUncertain").isVisible(), true);
  assert.equal(starts, 1);
  const jobs = await (await page.request.get(hub.origin + "/api/v1/nodes/local/build")).json();
  assert.deepEqual(jobs, []);
  assert.deepEqual(errors, []);
});
