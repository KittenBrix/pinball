/**
 * Cross-environment determinism test: npm run det-test [-- seconds]
 *
 * Runs the same scripted 4-player match in Node and in every Playwright
 * browser installed here (Chromium, Firefox, WebKit) and compares the state
 * hash after every second of play. Any difference = a determinism bug.
 * Also run it on real devices: open the bundle (.det-test/det.html) on a
 * phone / Pi / TV browser and compare the printed final hash.
 */
import { build } from "esbuild";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runDetScript } from "./entry.ts";

const seconds = Number(process.argv[2] ?? 60);
mkdirSync(".det-test", { recursive: true });
await build({ entryPoints: ["tools/det-test/entry.ts"], bundle: true, format: "iife", outfile: ".det-test/det.js", target: "es2020", logLevel: "error" });
const bundle = readFileSync(".det-test/det.js", "utf8");
writeFileSync(".det-test/det.html", `<!doctype html><meta name=viewport content="width=device-width"><pre id=o>running...</pre><script>${bundle}
const h = runDetScript(${seconds}); document.getElementById('o').textContent = 'final hash after ${seconds}s: ' + h[h.length-1];</script>`);

const results: Record<string, string[]> = { node: runDetScript(seconds) };

const require = createRequire(import.meta.url);
// playwright is optional and loaded dynamically, so it is typed loosely here
let pw: any;
try { pw = require("playwright"); } catch { console.warn("playwright not available: only Node was tested"); }
if (pw) {
  for (const name of ["chromium", "firefox", "webkit"] as const) {
    try {
      const browser = await pw[name].launch();
      const page = await browser.newPage();
      await page.addScriptTag({ content: bundle });
      results[name] = await page.evaluate((s: number) => (globalThis as any).runDetScript(s), seconds);
      await browser.close();
    } catch (e) {
      console.warn(`skip ${name}: ${String(e).split("\n")[0]}`);
    }
  }
}

const ref = results.node!;
let ok = true;
for (const [env, hashes] of Object.entries(results)) {
  const bad = hashes.findIndex((h, i) => h !== ref[i]);
  if (bad >= 0) { ok = false; console.log(`MISMATCH ${env}: first differs at second ${bad + 1} (${hashes[bad]} vs node ${ref[bad]})`); }
  else console.log(`match    ${env}: ${hashes.length} checkpoints, final ${hashes.at(-1)}`);
}
process.exit(ok ? 0 : 1);
