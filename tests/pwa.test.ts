import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

test("PWA manifest exposes SlotGo as an installable standalone app", () => {
  const manifest = JSON.parse(read("client/public/site.webmanifest"));
  assert.equal(manifest.name, "SlotGo");
  assert.equal(manifest.short_name, "SlotGo");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.start_url, "/");
  assert.ok(manifest.icons.some((icon: { src: string; purpose?: string }) => icon.src === "/favicon.svg" && icon.purpose?.includes("maskable")));
});

test("HTML declares modern and iOS standalone metadata without changing brand assets", () => {
  const html = read("client/index.html");
  assert.match(html, /rel="manifest" href="\/site\.webmanifest"/);
  assert.match(html, /name="mobile-web-app-capable" content="yes"/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /apple-touch-icon/);
  assert.match(html, /theme-color/);
  assert.match(html, /SlotGo/);
});

test("service worker never caches private API or avatar responses", () => {
  const worker = read("client/public/sw.js");
  assert.match(worker, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(worker, /url\.pathname\.startsWith\("\/avatars\/"\)/);
  assert.match(worker, /request\.mode === "navigate"/);
  assert.match(worker, /OFFLINE_URL/);
});

test("offline fallback is included in the service worker install precache", () => {
  const worker = read("client/public/sw.js");
  assert.match(worker, /const OFFLINE_URL = "\/offline\.html"/);
  assert.match(worker, /cache\.addAll\(PRECACHE_URLS\)/);
  assert.ok(fs.existsSync(path.join(root, "client/public/offline.html")));
});

test("service worker handles push messages and notification clicks", () => {
 const worker=read("client/public/sw.js");
 assert.match(worker,/addEventListener\("push"/);
 assert.match(worker,/showNotification/);
 assert.match(worker,/addEventListener\("notificationclick"/);
 assert.match(worker,/clients\.openWindow/);
});

test("server-rendered Yandex Metrika inline bootstrap carries the request CSP nonce", () => {
  const source = read("server/static.ts");
  assert.match(source, /function renderSeoHtml\(distPath:string,pathname:string,nonce:string/);
  assert.match(source, /<script nonce="'\+escape\(nonce\)\+'/);
  assert.match(source, /https:\/\/mc\.yandex\.ru\/metrika\/tag\.js/);
  assert.match(source, /res\.locals\.cspNonce/);
});
