import { readFile } from "node:fs/promises";

// The isolated search/history fixtures have no HTTP document or session.
export async function loadActivity(page) {
  const source = await readFile(new URL("../js/workspace.js", import.meta.url), "base64");
  await page.evaluate(async url => {
    window.OrqellaWorkspace = await import(url);
  }, `data:text/javascript;base64,${source}`);
}
