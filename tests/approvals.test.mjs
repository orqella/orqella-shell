import assert from "node:assert/strict";
import test from "node:test";

const playwright = await import(process.env.PLAYWRIGHT_MODULE || "playwright").catch(() => null);
const revision = "12345678-0000-4000-8000-000000000001";

test("remembered approvals stay hub-scoped and retry only explicitly after uncertain revocation", {
  skip: !playwright && "playwright is not installed",
}, async t => {
  const browser = await playwright.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await page.setContent('<div id="approvals"></div>');
  await page.addScriptTag({ path: new URL("../js/approvals.js", import.meta.url).pathname });
  await page.evaluate(async revision => {
    window.calls = [];
    window.state = { node: "peer", nodes: [{ local: true, name: "Studio" }],
      info: { config: { machine_id: "studio" }, platform: { features: ["views.approvals.local.v1"] } } };
    window.record = {
      receipt: { installation: revision, id: revision, generation: revision, action: revision, ignored: "private" },
      label: "<img src=x onerror=alert(1)> Editor", created_at: "2026-12-30T00:00:00Z", revoked_at: null,
      scope: { owner: { device: revision }, target: { machine: "studio" }, resource: { kind: "app", mount: "editor" } },
      credential_hash: "do-not-render", principal: "do-not-render",
    };
    window.fail = true;
    window.options = {
      container: document.getElementById("approvals"), state,
      confirm: message => { calls.push({ confirmation: message }); return true; },
      api: async (path, options) => {
        calls.push({ path, ...(options || {}) });
        if (!options) return { approvals: [record, { ...record, label: "Old board", revoked_at: "2026-12-30T01:00:00Z" }] };
        if (fail) throw new Error("private error");
        return { ok: true };
      },
    };
    await OrqellaApprovals.mount(options);
  }, revision);
  const pane = page.locator("#approvals");
  assert.match(await pane.innerText(), /Serving hub: Studio/);
  assert.match(await pane.innerText(), /1 active approval/);
  assert.doesNotMatch(await pane.innerText(), /do-not-render|private/);
  assert.equal(await pane.locator("img").count(), 0);
  await pane.getByRole("button", { name: "Revoke access", exact: true }).click();
  await page.waitForFunction(() => document.getElementById("approvals").textContent.includes("Revocation was not confirmed"));
  assert.equal(await page.evaluate(() => calls.filter(call => call.method === "POST").length), 1);
  assert.doesNotMatch(await pane.innerText(), /Access revoked\.|private error/);
  await page.evaluate(() => { fail = false; state.node = "another-peer"; });
  await pane.getByRole("button", { name: "Retry revocation" }).click();
  await page.waitForFunction(() => document.getElementById("approvals").textContent.includes("Access revoked."));
  const writes = await page.evaluate(() => calls.filter(call => call.method === "POST"));
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(writes[0].path, "/api/v1/views/approvals/revoke");
  assert.deepEqual(JSON.parse(writes[0].body), { installation: revision, id: revision, generation: revision, action: revision });
  assert.equal(await pane.getByRole("button", { name: "Revoke access", exact: true }).count(), 0);
  assert.ok((await page.evaluate(() => calls.filter(call => call.confirmation).map(call => call.confirmation))).every(text => text.includes("Studio")));
});

test("unknown approval support is quiet and late reads cannot populate a different hub", {
  skip: !playwright && "playwright is not installed",
}, async t => {
  const browser = await playwright.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="approvals"></div>');
  await page.addScriptTag({ path: new URL("../js/approvals.js", import.meta.url).pathname });
  await page.evaluate(() => {
    window.calls = 0;
    window.state = { info: { config: { machine_id: "studio" }, platform: { features: [] } } };
    window.options = { container: document.getElementById("approvals"), state, api: () => {
      calls++;
      return new Promise(resolve => { window.finishRead = resolve; });
    } };
    OrqellaApprovals.mount(options);
  });
  assert.equal(await page.evaluate(() => calls), 0);
  assert.equal(await page.locator("#approvals").innerText(), "");
  await page.evaluate(() => {
    state.info.platform.features.push("views.approvals.local.v1");
    window.done = OrqellaApprovals.mount(options);
    state.info.config.machine_id = "other";
    finishRead({ approvals: [] });
  });
  await page.evaluate(() => done);
  assert.equal(await page.evaluate(() => calls), 1);
  assert.doesNotMatch(await page.locator("#approvals").innerText(), /No active remembered/);
  await page.getByRole("button", { name: "Refresh approvals" }).evaluate(button => button.click());
  assert.equal(await page.evaluate(() => calls), 1);
});
