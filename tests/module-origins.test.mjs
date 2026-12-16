import assert from "node:assert/strict";
import { test } from "node:test";
import { createOriginPolicy } from "../js/surfaces.js";

function load({ suffix = "", port = "", protocol = "https:", required = false, search = "" } = {}) {
  const location = {
    protocol,
    hostname: "orqella.localhost",
    port,
    href: `${protocol}//orqella.localhost${port ? `:${port}` : ""}/`,
    origin: `${protocol}//orqella.localhost${port ? `:${port}` : ""}`,
    search,
  };
  return createOriginPolicy({ moduleOriginSuffix: suffix, requireIsolation: required }, { location, crypto });
}

const local = { id: "voice-assistant", browser_origin_id: "m-0123456789abcdef", frame_origins: [] };
const remote = { ...local, remote_node: "laptop" };

test("shared Connect cannot be selected by query, injected option or top-level browser window", () => {
  const location = new URL("https://hub.test/?__orqella_transport=tab&sharedOrigin=1");
  const adapter = Object.freeze({ version: 1, client: "connect", transportId: "tab",
    sharedOrigin: true, documentUrl: url => url });
  const direct = { location, OrqellaClient: adapter };
  direct.parent = direct;
  for (const policy of [createOriginPolicy({}, { location }), createOriginPolicy(adapter, direct),
    createOriginPolicy(adapter, { location, parent: {} })]) {
    assert.equal(policy.messageOriginAllowed(local, location.origin), false);
    assert.equal(policy.messageOriginAllowed(local, "null"), true);
    assert.doesNotMatch(policy.sandbox(false), /allow-same-origin/);
  }
  for (const client of ["android", "ios"]) {
    const policy = createOriginPolicy({ client }, { location: new URL("http://localhost:4567/?moduleOrigins=1") });
    assert.equal(policy.originFor({ ...local, frame_origins: ["https://provider.test"] }), "");
  }
});

test("module origins stay disabled without a configured suffix", () => {
  const origins = load();
  assert.equal(origins.originFor(local), "");
  assert.equal(origins.frameSrc(local, "page", "/", "nonce"), "");
});

test("required origins reject legacy opaque modules", () => {
  const disabled = load({ required: true });
  assert.equal(disabled.required(), true);
  assert.equal(disabled.usable(local), false);
  const enabled = load({ required: true, suffix: ".modules.example.com" });
  assert.equal(enabled.usable(local), true);
});

test("declared frame origins isolate only that module on the canonical host", () => {
  const framed = { ...local, id: "feed", frame_origins: ["https://www.youtube-nocookie.com"] };
  const disabled = load();
  assert.equal(disabled.originFor(local), "");
  assert.match(
    disabled.originFor(framed),
    /^https:\/\/m-0123456789abcdef-[a-f0-9]{24}\.modules\.orqella\.localhost$/,
  );
  const killed = load({ search: "?moduleOrigins=0" });
  assert.equal(killed.originFor(framed), "");
});

test("module origins use the stable browser id and configured suffix", () => {
  const origins = load({ suffix: ".modules.example.com" });
  assert.match(origins.originFor(local), /^https:\/\/m-0123456789abcdef-[a-f0-9]{24}\.modules\.example\.com$/);
  const url = new URL(origins.frameSrc(local, "page", "/settings?tab=voice", "abc"));
  assert.equal(url.origin, origins.originFor(local));
  assert.equal(url.pathname, "/module-bootstrap.html");
  assert.equal(url.searchParams.get("module"), "voice-assistant");
  assert.equal(url.searchParams.get("surface"), "page");
  assert.equal(url.searchParams.get("nonce"), "abc");
  assert.equal(url.searchParams.get("path"), "/settings?tab=voice");
  assert.equal(url.hash, "#__orqella_frame=abc");
});

test("local module origins keep the shell port", () => {
  const origins = load({ suffix: ".localhost", port: "8801", protocol: "http:" });
  assert.match(origins.originFor(local), /^http:\/\/m-0123456789abcdef-[a-f0-9]{24}\.localhost:8801$/);
});

test("a required origin never falls back to opaque when isolation is disabled", () => {
  const origins = load({ suffix: ".modules.example.com", required: true, search: "?moduleOrigins=0" });
  assert.equal(origins.usable(local), false);
  assert.equal(origins.messageOriginAllowed(local, "null"), false);
});

test("isolated module frames may keep their own origin", () => {
  const origins = load({ suffix: ".modules.example.com" });
  assert.match(origins.sandbox(true), /allow-same-origin/);
  assert.doesNotMatch(origins.sandbox(false), /allow-same-origin/);
});

test("broker paths allow only the module's own data and shared assets", () => {
  const origins = load({ suffix: ".modules.example.com" });
  for (const path of [
    "/m/voice-assistant/",
    "/m/voice-assistant/ui/app.js?v=1",
    "/m/voice-assistant/ws/session",
    "/assets/theme.css",
    "/assets/module.css",
    "/assets/themes/nocturne.css",
  ]) {
    assert.equal(origins.brokerPathAllowed(local, path), true, path);
  }
  for (const path of [
    "/api/v1/info",
    "/v1/web",
    "/p/opencode",
    "/m/terminal/",
    "/m/voice-assistant/../terminal/",
    "/m/voice-assistant/%2e%2e/terminal/",
    "/m/voice-assistant/%252e%252e/terminal/",
    "//evil.example/m/voice-assistant/",
    "/assets/../../api",
    "/module-bootstrap.html",
  ]) {
    assert.equal(origins.brokerPathAllowed(local, path), false, path);
  }
});

test("local and remote brokers request public hub styles without personal overrides", () => {
  const origins = load();
  for (const target of [local, remote]) {
    assert.equal(origins.brokerTargetPath(target, "/assets/theme.css?v=3"), "/assets/themes/current.css?v=3");
    for (const path of ["/assets/module.css", "/assets/logo.png", "/assets/themes/night-city.css"]) {
      assert.equal(origins.brokerTargetPath(target, path), path);
    }
    assert.equal(origins.brokerTargetPath(target, "/assets/app.js"), "");
  }
});

test("remote module paths are rewritten to the selected node", () => {
  const origins = load({ suffix: ".modules.example.com" });
  assert.equal(
    origins.brokerTargetPath(remote, "/m/voice-assistant/ui/app.js?v=1"),
    "/n/laptop/m/voice-assistant/ui/app.js?v=1",
  );
  assert.equal(
    origins.brokerTargetPath(remote, "/n/laptop/m/voice-assistant/ui/app.js"),
    "/n/laptop/m/voice-assistant/ui/app.js",
  );
  assert.equal(
    origins.brokerTargetPath(remote, "/n/other/m/voice-assistant/ui/app.js"),
    "",
  );
  assert.equal(origins.brokerTargetPath(local, "/n/laptop/m/voice-assistant/ui/app.js"), "");
});

test("only module WebSocket paths are brokered as sockets", () => {
  const origins = load({ suffix: ".modules.example.com" });
  assert.equal(
    origins.brokerWsTargetPath(local, "/m/voice-assistant/ws/session?since=1"),
    "/m/voice-assistant/ws/session?since=1",
  );
  assert.equal(
    origins.brokerWsTargetPath(local, "/m/voice-assistant/ws"),
    "/m/voice-assistant/ws",
  );
  assert.equal(origins.brokerWsTargetPath(local, "/m/voice-assistant/ui/ws/app.js"), "");
  assert.equal(origins.brokerWsTargetPath(local, "/m/voice-assistant/ui/app.js"), "");
  assert.equal(origins.brokerWsTargetPath(local, "/api/v1/web"), "");
});

test("frame messages are accepted only from the assigned module origin", () => {
  const origins = load({ suffix: ".modules.example.com" });
  assert.equal(origins.messageOriginAllowed(local, origins.originFor(local)), true);
  assert.equal(origins.messageOriginAllowed(local, "https://m-fedcba9876543210-tab0-00000000.modules.example.com"), false);
  assert.equal(origins.messageOriginAllowed(local, "null"), false);
  assert.equal(origins.messageOriginAllowed({ id: "legacy" }, "null"), true);
  const required = load({ required: true });
  assert.equal(required.messageOriginAllowed({ id: "legacy" }, "null"), false);
});

test("different browser tabs get different module origins", () => {
  const first = load({ suffix: ".modules.example.com" });
  const second = load({ suffix: ".modules.example.com" });
  assert.notEqual(first.originFor(local), second.originFor(local));
  assert.equal(first.originFor(local), first.originFor({ ...local, remote_node: "" }));
});

test("different nodes get different module origins", () => {
  const origins = load({ suffix: ".modules.example.com" });
  assert.notEqual(origins.originFor(local), origins.originFor(remote));
});

test("a suffix cannot redirect module content to the shell", () => {
  const origins = load({ suffix: "@orqella.localhost" });
  assert.equal(origins.originFor(local), "");
});
