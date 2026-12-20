import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";

// Only run real sidecars from explicitly supplied, locally reviewed sources.
const { ORQELLA_TEST_MODULES: modules, ORQELLA_SHELL_KIT: kit } = process.env;
test("Files switches installations; Terminal keeps local and peer PTYs in one strip", {
  timeout: 90000,
}, async t => {
  assert.ok(modules && kit, "Set ORQELLA_TEST_MODULES and ORQELLA_SHELL_KIT to reviewed local sources");
  const { machine, daemon } = await import(resolve(kit, "conformance/fleet.mjs"));
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
  const peer = await machine(t, { machineId: "studio" });
  const hub = await machine(t, { machineId: "hub", routes: [peer.routeAs("studio")],
    web: new URL("../..", import.meta.url).pathname });
  const ids = ["files", "terminal"];
  for (const [instance, name] of [[peer, "studio"], [hub, "local"]]) {
    await instance.stop();
    const home = instance.home;
    const user = join(home, "user");
    await mkdir(join(user, name));
    await writeFile(join(user, name, `${name}.txt`), name);
    await writeFile(join(user, "machine.txt"), `${name}\n`);
    for (const id of ids) {
      const dir = join(home, id);
      await mkdir(dir);
      for (const entry of ["module.toml", "backend", "ui"]) {
        await cp(join(modules, id, entry), join(dir, entry), { recursive: true });
      }
      execFileSync(daemon, ["module", "install", dir], { stdio: "pipe",
        env: { HOME: user, ORQELLA_HOME: home, PATH: process.env.PATH } });
    }
    await instance.restart();
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => t.diagnostic(error.message));
  const isolated = process.env.TEST_ISOLATED === "1";
  await hub.unlock(page, `/?module=sample&moduleOrigins=${Number(isolated)}`, isolated);
  const open = async id => {
    const button = page.locator(`#moduleNav button[data-module="${id}"]`);
    await button.waitFor();
    await button.press("Enter");
    await page.locator(`#moduleFrame[data-frame-id="${id}"]`).waitFor();
  };
  await page.locator('[data-module="files"]').first().waitFor();
  const headers = { "X-Orqella": "1" };
  for (const node of ["local", "studio"]) {
    const url = `${new URL(page.url()).origin}/api/v1/nodes/${node}/modules`;
    const list = await (await page.request.get(url, { headers })).json();
    for (const id of ids) {
      const { permission_revision, permissions } = list.find(m => m.id === id);
      const result = await page.request.post(`${url}/${id}/permissions/reviewed`, {
        headers, data: { permissions, permission_revision, sandbox_acknowledged: true },
      });
      assert.ok(result.ok(), `${node}/${id}: permission review HTTP ${result.status()}`);
      assert.equal((await result.json()).sidecar_error, undefined, `${node}/${id}: sidecar startup failed`);
    }
  }
  await page.reload();
  await open("files");
  const main = page.frameLocator("#moduleFrame");
  const files = main.locator(".files-location");
  const picker = page.getByRole("dialog", { name: "Choose machine" });
  for (const machine of ["local", "studio"]) {
    await files.getByLabel("Root folder").waitFor();
    await main.getByText(machine, { exact: true }).first().dblclick();
    await main.getByText(`${machine}.txt`, { exact: true }).first().waitFor();
    await files.locator(".files-machine").click();
    if (machine === "local") await picker.getByText("Peer").click();
    else await picker.locator("button").first().click();
  }
  await main.getByText("local.txt", { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  for (const selector of [".files-machine", "select"]) {
    assert.ok(await files.locator(selector).evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.width >= 40 && box.left >= 0 && box.right <= innerWidth &&
        el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), `Visible Files control: ${selector}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await open("terminal");
  const plus = page.getByRole("button", { name: "New tab", exact: true });
  const tabs = page.locator(".instance-pick");
  const peerFrame = page.frameLocator("#moduleHost iframe:not(#moduleFrame)");
  const checkShell = async (pane, expected) => {
    const terminal = pane.locator(".xterm-rows");
    await terminal.filter({ hasText: /[$#]/ }).waitFor();
    await pane.locator(".xterm-screen").click();
    await page.keyboard.type("echo machine-$(cat machine.txt)");
    await page.keyboard.press("Enter");
    await terminal.filter({ hasText: `machine-${expected}` }).waitFor();
  };
  try {
    await tabs.first().waitFor();
  } catch (error) {
    t.diagnostic(JSON.stringify(await main.locator("body").evaluate(() => ({
      context: window.orqella?.context?.instances,
      version: window.orqella?.context?.module?.version,
      localStrip: !document.querySelector(".topbar")?.hidden,
      banner: document.querySelector("#banner:not([hidden])")?.innerText,
    }))));
    throw error;
  }
  assert.equal(await page.locator("#moduleFrame").evaluate(el => el.sandbox.contains("allow-same-origin")), isolated);
  await checkShell(main, "local");
  await plus.click();
  await page.locator(".instance-menu").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await tabs.count(), 1);
  for (const count of [2, 3]) {
    await plus.click();
    await page.locator(".instance-menu button").filter({ hasText: "Peer" }).click();
    await tabs.nth(count - 1).waitFor();
    assert.equal(await tabs.nth(count - 1).getAttribute("aria-selected"), "true");
    assert.equal(await tabs.count(), count);
    await checkShell(peerFrame, "studio");
  }
  await tabs.first().click();
  await main.locator(".xterm-rows").filter({ hasText: "machine-local" }).waitFor();
  await page.setViewportSize({ width: 375, height: 812 });
  await plus.click();
  await page.locator(".instance-menu button").filter({ hasText: "Peer" }).waitFor();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator(".instance-close").last().click();
  await peerFrame.locator("#closeConfirm").click();
  await tabs.nth(2).waitFor({ state: "detached" });
  assert.equal(await tabs.count(), 2);
  await page.locator(".instance-close").last().click();
  await peerFrame.locator("#closeConfirm").click();
  await tabs.nth(1).waitFor({ state: "detached" });
  await main.locator(".xterm-rows").filter({ hasText: "machine-local" }).waitFor();
  await plus.click();
  const choice = page.locator(".instance-menu button").filter({ hasText: "Peer" });
  await choice.waitFor();
  await peer.stop();
  await choice.click();
  await page.getByText("Could not open tab", { exact: true }).waitFor();
  assert.equal(await tabs.count(), 1);
  await main.locator(".xterm-rows").filter({ hasText: "machine-local" }).waitFor();
  await plus.click();
  await tabs.nth(1).waitFor();
  assert.equal(await page.locator(".instance-menu").count(), 0);
  assert.equal(await page.locator("#moduleHost iframe").count(), 1);
  await open("files");
  await files.locator(".files-machine").waitFor();
  assert.equal(await page.locator("#moduleHost iframe").count(), 1);
  assert.equal(await page.locator(".instance-bar").count(), 0);
});
