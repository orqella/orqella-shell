import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const root = new URL("..", import.meta.url);
const app = readFileSync(new URL("app.js", root), "utf8");
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

test("the shell version constant matches package.json", () => {
  const match = app.match(/const SHELL_VERSION = "([^"]+)"/);
  assert.ok(match, "app.js must declare SHELL_VERSION");
  assert.equal(match[1], pkg.version);
});

test("the declared API range is non-empty", () => {
  assert.match(app, /const SHELL_API_MIN = "\d+"/);
  assert.match(app, /const SHELL_API_MAX = "\d+"/);
});
