import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { moduleIconUrl } from "../js/surfaces.js";

const source = readFileSync(new URL("../js/dashboard.js", import.meta.url), "utf8");

function load() {
  const window = {};
  vm.runInNewContext(source, { window, console });
  return window.OrqellaDashboard;
}

test("module icons stay inside their own local or peer asset tree", () => {
  const local = { id: "sample", icon: "ui/App Icon.svg" };
  const peer = { ...local, remote_node: "away" };
  assert.equal(moduleIconUrl(local), "/m/sample/ui/App%20Icon.svg");
  assert.equal(moduleIconUrl(peer), "/n/away/m/sample/ui/App%20Icon.svg");
  for (const icon of ["/icon.png", "../icon.png", "ui/../../x.png", "ui\\icon.jpg",
    "https://other.invalid/icon.png", "x.html", "x%2Ficon.svg", 'icon" onerror="x.png']) {
    assert.equal(moduleIconUrl({ ...peer, icon }), "", icon);
  }
});

const placements = () => [
  { id: "ah", x: 0, y: 0, width: 3, height: 3 },
  { id: "wp", x: 3, y: 0, width: 2, height: 3 },
  { id: "va", x: 5, y: 0, width: 2, height: 2 },
  { id: "overview", x: 0, y: 3, width: 10, height: 6 },
];

test("a wide card can be dropped above several cards", () => {
  const Dashboard = load();
  const result = Dashboard.overviewDropPlacement(
    placements(),
    "overview",
    { x: 0, y: 0 },
    10,
    6,
    { x: 0, y: 3 },
    10,
  );
  assert.equal(result.kind, "push");
  assert.deepEqual(result.target, { x: 0, y: 0 });
  assert.deepEqual(result.displaced.sort(), ["ah", "va", "wp"]);
});

test("a single overlapping card still uses a swap when it fits", () => {
  const Dashboard = load();
  const result = Dashboard.overviewDropPlacement(
    [
      { id: "a", x: 0, y: 0, width: 2, height: 2 },
      { id: "b", x: 2, y: 0, width: 2, height: 2 },
    ],
    "a",
    { x: 2, y: 0 },
    2,
    2,
    { x: 0, y: 0 },
    4,
  );
  assert.equal(result.kind, "swap");
  assert.equal(result.other.id, "b");
});

test("an empty target remains a plain move", () => {
  const Dashboard = load();
  const result = Dashboard.overviewDropPlacement(
    placements(),
    "overview",
    { x: 0, y: 9 },
    10,
    6,
    { x: 0, y: 3 },
    10,
  );
  assert.equal(result.kind, "move");
  assert.deepEqual(result.target, { x: 0, y: 9 });
});
