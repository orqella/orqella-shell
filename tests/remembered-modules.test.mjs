import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const read = name => readFileSync(new URL(name, root), "utf8");

test("remembered-module UI consumes only the optional native capability and never advertises forwarded-app destinations", () => {
  const remembered = read("js/remembered.js");
  const approvals = read("js/approvals.js");
  const app = read("app.js");
  const ecosystem = read("js/ecosystem.js");
  const settings = read("js/settings.js");
  const index = read("index.html");
  assert.match(remembered, /adapter\.rememberedModuleViews !== true/);
  assert.match(remembered, /adapter\.client !== "desktop"/);
  for (const name of ["rememberedModuleAvailability", "listRememberedModules", "statusRememberedModule",
    "reviewRememberedModule", "confirmRememberedModule", "reconcileRememberedModule",
    "cancelRememberedModule", "openRememberedModule", "forgetRememberedModule",
    "retryRememberedModuleForget"]) {
    assert.ok(remembered.includes(`adapter.${name} !== "function"`), `missing explicit optional method check: ${name}`);
  }
  assert.doesNotMatch(remembered, /adapter\s*\[\s*[^"']/, "adapter members must be explicit for boundary review");
  assert.match(remembered, /views\.approvals\.local\.v1/);
  assert.match(remembered, /rememberedReview = moduleId/);
  assert.match(remembered, /rememberedDuplicate/);
  assert.match(remembered, /duplicate: duplicate === true/);
  assert.match(approvals, /retryRememberedModuleForget/);
  assert.match(approvals, /openForget/);
  assert.match(app, /rememberedLaunch = false/);
  assert.match(app, /rememberedLaunch: true/);
  assert.match(ecosystem, /rememberedLaunch: true/);
  assert.doesNotMatch(app, /openModuleOnNode\([^\n]*rememberedLaunch: true[^\n]*modules\.open/);
  assert.match(app, /openLocalModule/);
  assert.match(settings, /mountAppDetail/);
  assert.match(index, /id="rememberedModal"/);
  for (const text of [remembered, approvals, app, settings, index]) {
    assert.doesNotMatch(text, /views\.destinations\.v1/);
  }
  assert.doesNotMatch(remembered, /openApp\s*\(|focusApp\s*\(/);
});
