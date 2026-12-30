import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inspect } from "../js/private.js";

test("private enrollment verifies the exact canonical request bytes", async () => {
  const expires = Math.floor(Date.now() / 1000) + 300;
  const key = "ab".repeat(1952);
  const raw = JSON.stringify({ key, expires });
  const result = await inspect(raw + "\n");
  assert.equal(result.fingerprint, createHash("sha256").update(raw).digest("hex"));
  for (const value of [{ key, expires: 1 }, { key, expires: expires + 1000 },
    { key: "ab", expires }, { key, expires, secret: [] }, { expires, key }]) {
    await assert.rejects(inspect(JSON.stringify(value)));
  }
  await assert.rejects(inspect(`{"key":"bad",${raw.slice(1)}`));
});
