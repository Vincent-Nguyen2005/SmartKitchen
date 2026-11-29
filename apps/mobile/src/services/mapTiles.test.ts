/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  MAP_TILES, mapPageBaseUrl, mapPageEnd, mapPageStart, parseTileMessage, TILE_ERROR_TEXT, tileLayerScript, tileNotice,
} from "./mapTiles";
import { mapViewHtml, pinsMapHtml, routeMapHtml, straightRoute } from "../screens/shipper/shipper";
import { mapPickerHtml } from "../screens/shopping-cart/orders";

const customer = { latitude: 10.7725, longitude: 106.698 };
const me = { latitude: 10.76, longitude: 106.69 };
const pages = {
  picker: mapPickerHtml(customer),
  orderSmallMap: mapViewHtml(customer.latitude, customer.longitude),
  routeMap: routeMapHtml(customer, me, straightRoute(me, customer)),
  shipperMap: pinsMapHtml([{ id: "o1", kind: "mine", latitude: customer.latitude, longitude: customer.longitude, deliveryAddress: null, codAmount: 0, distanceKm: null }], me, straightRoute(me, customer)),
};

test("one tile config: OpenStreetMap with attribution and an origin-only referrer policy", () => {
  assert.equal(MAP_TILES.url, "https://tile.openstreetmap.org/{z}/{x}/{y}.png");
  assert.match(MAP_TILES.attribution, /OpenStreetMap/);
  assert.match(MAP_TILES.attribution, /openstreetmap\.org\/copyright/);
  assert.equal(MAP_TILES.referrerPolicy, "strict-origin-when-cross-origin");
});

test("every map page uses the shared head, tile layer and notice (picker, order map, route map, shipper Bản đồ)", () => {
  for (const [name, html] of Object.entries(pages)) {
    assert.ok(html.startsWith(mapPageStart()), `${name}: shared head`);
    assert.ok(html.endsWith(mapPageEnd()), `${name}: shared end`);
    assert.ok(html.includes(tileLayerScript()), `${name}: shared tile layer`);
    assert.equal(html.split(MAP_TILES.url).length - 1, 1, `${name}: one tile layer`);
    assert.match(html, /<meta name="referrer" content="strict-origin-when-cross-origin">/, name);
    assert.ok(html.includes(`<div id="tile-notice" role="status">${TILE_ERROR_TEXT}</div>`), `${name}: notice`);
    assert.ok(html.includes("attribution: '&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a>'"), `${name}: attribution`);
    assert.ok(html.indexOf("var map = L.map(") < html.indexOf("L.tileLayer("), `${name}: map exists before its tile layer`);
  }
});

test("every page's script is valid JavaScript", () => {
  for (const [name, html] of Object.entries(pages)) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    assert.equal(scripts.length, 1, name);
    assert.doesNotThrow(() => new vm.Script(scripts[0]), name);
  }
});

test("tile notice: only when tiles failed and none loaded", () => {
  assert.equal(tileNotice(0, 0), null);
  assert.equal(tileNotice(0, 3), "Không tải được bản đồ nền");
  assert.equal(tileNotice(12, 2), null);
  assert.equal(tileNotice(5, 0), null);
});

test("tile statistics message: parsed, anything else ignored", () => {
  assert.deepEqual(parseTileMessage("tiles:12:3"), { loaded: 12, errors: 3 });
  for (const other of ["pin:3", '{"latitude":1,"longitude":2}', "tiles:x:1", "tiles:1", null, 42]) assert.equal(parseTileMessage(other), null);
});

test("page base URL: the gateway origin (tile Referer), never a path; null for non-http values", () => {
  assert.equal(mapPageBaseUrl("https://demo.ngrok-free.dev"), "https://demo.ngrok-free.dev/");
  assert.equal(mapPageBaseUrl("https://demo.ngrok-free.dev/api/x?y=1"), "https://demo.ngrok-free.dev/");
  assert.equal(mapPageBaseUrl("http://10.0.2.2:4000"), "http://10.0.2.2:4000/");
  assert.equal(mapPageBaseUrl("not a url"), null);
  assert.equal(mapPageBaseUrl("file:///tmp/x"), null);
});

test("in the page: failed tiles show the notice, a loaded tile hides it, counts are posted to the app", () => {
  const handlers: Record<string, () => void> = {};
  const notice = { style: { display: "none" } };
  const posted: string[] = [];
  const timers: Array<() => void> = [];
  const context = {
    map: {},
    L: { tileLayer: () => ({ addTo() { return this; }, on(event: string, handler: () => void) { handlers[event] = handler; } }) },
    document: { getElementById: (id: string) => (id === "tile-notice" ? notice : null) },
    window: { ReactNativeWebView: { postMessage: (text: string) => posted.push(text) } },
    setTimeout: (run: () => void) => { timers.push(run); return timers.length; },
    clearTimeout: () => undefined,
  };
  vm.runInNewContext(tileLayerScript(), context);
  handlers.tileerror();
  handlers.tileerror();
  assert.equal(notice.style.display, "block");
  timers.at(-1)?.();
  assert.deepEqual(posted, ["tiles:0:2"]);
  handlers.tileload();
  assert.equal(notice.style.display, "none");
  timers.at(-1)?.();
  assert.deepEqual(posted, ["tiles:0:2", "tiles:1:2"]);
});
