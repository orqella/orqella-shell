import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createSession } from "../js/kit.js";
import * as OrqellaWorkspace from "../js/workspace.js";

const source = readFileSync(new URL("../js/api.js", import.meta.url), "utf8");

async function load(fetchImpl, extras = {}) {
  const window = { OrqellaWorkspace, location: { origin: "https://example.test", hash: "" }, ...extras };
  vm.runInNewContext(source, { window, JSON });
  const session = createSession({
    host: window,
    transport: (path, options) => path === "/__orqella/session"
      ? Response.json({ privileged: !window.expired }) : fetchImpl(path, options),
  });
  await session.connect();
  window.OrqellaApi.bind(session);
  return { window, session, ...window.OrqellaApi };
}

test("official commands reach the kit without double encoding their payload", async () => {
  let seen;
  const { api } = await load(async (path, options) => {
    seen = { path, options };
    return Response.json({ ok: true });
  });
  const body = JSON.stringify({ permissions: ["fs.pick"] });
  const path = "/api/v1/modules/demo/permissions";
  assert.deepEqual(await api(path, { method: "POST", body }), { ok: true });
  assert.equal(seen.path, path);
  assert.equal(seen.options.body, body);
  assert.equal(seen.options.headers["X-Orqella"], "1");
  assert.equal(seen.options.headers["Content-Type"], "application/json");
});

test("official UI preserves HTTP failures and plain text error messages", async () => {
  const { read } = await load(async path => path.endsWith("private")
    ? Response.json({ error: "not allowed" }, { status: 403 })
    : new Response("boom", { status: 500 }));
  await assert.rejects(read("/api/v1/private"), { status: 403, message: "not allowed" });
  await assert.rejects(read("/api/v1/boom"), { status: 500, message: "boom" });
});

test("locked UI preserves the Tailscale session denial reason", async () => {
  const { api } = await load(assert.fail, {
    __orqellaSessionReady: false,
    __orqellaSessionError: { error: "this Tailscale user is not allowed to control this hub" },
  });
  await assert.rejects(api("/api/v1/private"), /not allowed to control this hub/);
});

test("a target denial keeps the dashboard open; expired hub access stops further requests", async () => {
  let requests = 0;
  const { api, window, session } = await load(async () => {
    requests++;
    return new Response("session required", { status: 401 });
  });
  await assert.rejects(api("/api/v1/nodes/peer/modules"), { status: 401 });
  assert.equal(session.state.phase, "authorized");
  window.expired = true;
  await assert.rejects(api("/api/v1/modules"), { status: 401 });
  assert.equal(session.state.phase, "locked");
  await assert.rejects(api("/api/v1/modules"), { code: "locked" });
  assert.equal(requests, 2);
});
