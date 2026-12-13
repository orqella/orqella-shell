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

test("packaged and running shell agree on the API range", () => {
  const script = readFileSync(new URL("scripts/package.py", root), "utf8");
  for (const bound of ["MIN", "MAX"]) {
    const match = script.match(new RegExp(`API_${bound} = "([0-9.]+)"`));
    assert.ok(match);
    assert.ok(app.includes(`const SHELL_API_${bound} = "${match[1]}"`));
  }
});
