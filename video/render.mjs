// Renders intro.html to numbered JPEG frames using headless Chrome, several tabs at once.
// node render.mjs <outDir> [comma-separated times for stills]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [out, stills] = process.argv.slice(2);
const FPS = 60, DUR = 31, TABS = 8, PORT = 9377;
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
mkdirSync(out, { recursive: true });
const times = stills ? stills.split(",").map(Number) : Array.from({ length: DUR * FPS }, (_, i) => i / FPS);
const profile = mkdtempSync(join(tmpdir(), "stoic-video-"));
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const url = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "intro.html")).href + "?capture";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tab() {
  const info = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { const [ok, no] = wait.get(d.id); wait.delete(d.id); d.error ? no(new Error(d.error.message)) : ok(d.result); } };
  const send = (method, params = {}) => new Promise((ok, no) => { wait.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url });
  for (let i = 0; !(await run("document.readyState==='complete' && typeof render==='function'").catch(() => false)); i++) { if (i > 150) throw new Error("page did not load"); await sleep(100); }
  const fonts = await run("Promise.all(['300 80px Fraunces','400 80px Fraunces','italic 300 80px Fraunces','400 30px Inter','500 30px Inter'].map(f=>document.fonts.load(f))).then(a=>a.every(f=>f.length))");
  if (!fonts) throw new Error("fonts did not load (internet needed)");
  return { send, run };
}

try {
  for (let i = 0; ; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; } catch { if (i > 100) throw new Error("Chrome did not start"); await sleep(100); } }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(TABS, times.length) }, async () => {
    const p = await tab();
    while (next < times.length) {
      const i = next++;
      await p.run(`render(${times[i]})`);
      const { data } = await p.send("Page.captureScreenshot", { format: "jpeg", quality: 95 });
      writeFileSync(join(out, `${String(i).padStart(5, "0")}.jpg`), Buffer.from(data, "base64"));
    }
  }));
  console.log(`${times.length} frames`);
} finally {
  const gone = new Promise((r) => chrome.once("exit", r));
  chrome.kill(); await Promise.race([gone, sleep(3000)]); await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
