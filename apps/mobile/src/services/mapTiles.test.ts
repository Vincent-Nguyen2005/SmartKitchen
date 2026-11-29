/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  finalizeMapPage, isTileDiagnostic, MAP_TILES, MAP_WEBVIEW_USER_AGENT, mapPageBaseUrl, mapPageEnd, mapPageStart, mapTileUrl,
  parseTileMessage, TILE_DIAG_TOKEN, TILE_ERROR_TEXT, TILE_URL_TOKEN, tileLayerScript, tileNotice,
} from "./mapTiles";
import { focusPlan, mapViewHtml, pinsMapHtml, straightRoute } from "../screens/shipper/shipper";
import { mapPickerHtml } from "../screens/shopping-cart/orders";

const customer = { latitude: 10.7725, longitude: 106.698 };
const me = { latitude: 10.76, longitude: 106.69 };
const pages = {
  picker: mapPickerHtml(customer),
  orderSmallMap: mapViewHtml(customer.latitude, customer.longitude),
  shipperMapFocused: (() => {
    const plan = focusPlan({ id: "p1", status: "PENDING", latitude: customer.latitude, longitude: customer.longitude, deliveryAddress: null, codAmount: 0, distanceKm: null }, [], me);
    return pinsMapHtml(plan.pins, me, straightRoute(me, customer), { index: plan.focusIndex, fit: plan.fit });
  })(),
  shipperMap: pinsMapHtml([{ id: "o1", kind: "mine", latitude: customer.latitude, longitude: customer.longitude, deliveryAddress: null, codAmount: 0, distanceKm: null }], me, straightRoute(me, customer)),
};
const API = "https://demo.ngrok-free.dev";

test("tile URL: the gateway proxy under the API base, for phones and web alike", () => {
  assert.equal(MAP_TILES.proxyPath, "/api/map-tiles/{z}/{x}/{y}.png");
  assert.equal(mapTileUrl(API), "https://demo.ngrok-free.dev/api/map-tiles/{z}/{x}/{y}.png");
  assert.equal(mapTileUrl("http://10.0.2.2:4000/"), "http://10.0.2.2:4000/api/map-tiles/{z}/{x}/{y}.png");
  assert.match(MAP_TILES.attribution, /openstreetmap\.org\/copyright/);
  assert.ok(!/Mozilla|Chrome|Safari/.test(MAP_WEBVIEW_USER_AGENT), "not a browser user agent (ngrok warning page)");
});

test("every map page uses the shared head, tile layer, attribution and notice (picker, order map, route map, shipper Bản đồ)", () => {
  for (const [name, html] of Object.entries(pages)) {
    assert.ok(html.startsWith(mapPageStart()), `${name}: shared head`);
    assert.ok(html.endsWith(mapPageEnd()), `${name}: shared end`);
    assert.ok(html.includes(tileLayerScript()), `${name}: shared tile layer`);
    assert.ok(!html.includes("tile.openstreetmap.org"), `${name}: no direct OSM tiles`);
    assert.ok(html.includes(`<div id="tile-notice" role="status">${TILE_ERROR_TEXT}</div>`), `${name}: notice`);
    assert.ok(html.includes(MAP_TILES.attribution), `${name}: attribution`);
    assert.ok(html.indexOf("var map = L.map(") < html.indexOf("L.tileLayer("), `${name}: map exists before its tile layer`);
  }
});

test("finalizeMapPage fills the tile URL and the diagnostics flag; every page is valid JavaScript", () => {
  for (const [name, html] of Object.entries(pages)) {
    for (const diagnostics of [true, false]) {
      const page = finalizeMapPage(html, { apiBaseUrl: API, diagnostics });
      assert.ok(!page.includes(TILE_URL_TOKEN) && !page.includes(TILE_DIAG_TOKEN), name);
      assert.ok(page.includes(`L.tileLayer('${API}/api/map-tiles/{z}/{x}/{y}.png'`), name);
      assert.ok(page.includes(`tileDiag = ${diagnostics}`), name);
      const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
      assert.equal(scripts.length, 1, name);
      assert.doesNotThrow(() => new vm.Script(scripts[0]), name);
    }
  }
  // A base URL can never break out of the JavaScript string.
  const odd = finalizeMapPage(pages.picker, { apiBaseUrl: "https://x.test/a'b<c", diagnostics: false });
  assert.ok(odd.includes("https://x.test/a\\'b\\x3cc/api/map-tiles"));
});

test("tile notice: only when tiles failed and none loaded", () => {
  assert.equal(tileNotice(0, 0), null);
  assert.equal(tileNotice(0, 3), "Không tải được bản đồ nền");
  assert.equal(tileNotice(12, 2), null);
  assert.equal(tileNotice(5, 0), null);
});

test("page messages: statistics parsed, diagnostics recognised, pins / coordinates left alone", () => {
  assert.deepEqual(parseTileMessage("tiles:12:3"), { loaded: 12, errors: 3 });
  for (const other of ["pin:3", '{"latitude":1,"longitude":2}', "tiles:x:1", "tiles:1", null, 42]) assert.equal(parseTileMessage(other), null);
  assert.equal(isTileDiagnostic("tilediag:error event=error image=0x0 url=x"), true);
  assert.equal(isTileDiagnostic("pin:1"), false);
});

test("page base URL: the gateway origin, never a path; null for non-http values", () => {
  assert.equal(mapPageBaseUrl("https://demo.ngrok-free.dev"), "https://demo.ngrok-free.dev/");
  assert.equal(mapPageBaseUrl("https://demo.ngrok-free.dev/api/x?y=1"), "https://demo.ngrok-free.dev/");
  assert.equal(mapPageBaseUrl("not a url"), null);
  assert.equal(mapPageBaseUrl("file:///tmp/x"), null);
});

const runTileScript = (diagnostics: boolean, fetchImpl?: (url: string) => Promise<unknown>) => {
  const handlers: Record<string, (event?: unknown) => void> = {};
  const notice = { style: { display: "none" } };
  const posted: string[] = [];
  const timers: Array<() => void> = [];
  const context = {
    map: {},
    L: { tileLayer: () => ({ addTo() { return this; }, on(event: string, handler: () => void) { handlers[event] = handler; } }) },
    document: { getElementById: (id: string) => (id === "tile-notice" ? notice : null) },
    window: { ReactNativeWebView: { postMessage: (text: string) => posted.push(text) }, fetch: fetchImpl },
    fetch: fetchImpl,
    setTimeout: (run: () => void) => { timers.push(run); return timers.length; },
    clearTimeout: () => undefined,
  };
  vm.runInNewContext(finalizeMapPage(tileLayerScript(), { apiBaseUrl: API, diagnostics }), context);
  return { handlers, notice, posted, timers };
};

test("in the page: failed tiles show the notice, a loaded tile hides it, counts are posted to the app", () => {
  const { handlers, notice, posted, timers } = runTileScript(false);
  handlers.tileerror({ tile: { src: "u", naturalWidth: 0, naturalHeight: 0 } });
  handlers.tileerror({ tile: { src: "u", naturalWidth: 0, naturalHeight: 0 } });
  assert.equal(notice.style.display, "block");
  timers.at(-1)?.();
  assert.deepEqual(posted, ["tiles:0:2"]);
  handlers.tileload({ tile: { src: "u", naturalWidth: 256, naturalHeight: 256 } });
  assert.equal(notice.style.display, "none");
  timers.at(-1)?.();
  assert.deepEqual(posted, ["tiles:0:2", "tiles:1:2"]);
});

test("diagnostics (development only): first failure and first load reported once, with event kind, size and re-fetch", async () => {
  const fetchImpl = async (url: string) => ({ status: url.includes("bad") ? 403 : 200, headers: { get: () => "image/png" }, blob: async () => ({ size: url.includes("bad") ? 6725 : 5182 }) });
  const { handlers, posted } = runTileScript(true, fetchImpl);
  handlers.tileerror({ tile: { src: `${API}/api/map-tiles/1/0/bad.png`, naturalWidth: 0, naturalHeight: 0 } });
  handlers.tileerror({ tile: { src: `${API}/api/map-tiles/1/1/bad.png`, naturalWidth: 0, naturalHeight: 0 } });
  handlers.tileload({ tile: { src: `${API}/api/map-tiles/1/0/0.png`, naturalWidth: 256, naturalHeight: 256 } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(posted, [
    `tilediag:error event=error image=0x0 url=${API}/api/map-tiles/1/0/bad.png refetch=403 type=image/png bytes=6725`,
    `tilediag:load event=load image=256x256 url=${API}/api/map-tiles/1/0/0.png refetch=200 type=image/png bytes=5182`,
  ]);
  const quiet = runTileScript(false, fetchImpl);
  quiet.handlers.tileerror({ tile: { src: "x", naturalWidth: 0, naturalHeight: 0 } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(quiet.posted, [], "no diagnostics outside development builds");
});
