/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  barMapFocus, focusFromOrder, focusPlan, focusRouteText, pinsMapHtml, PIN_COLORS, straightRoute, type MapFocus, type MapPin, type ShipperOrder,
} from "./shipper";

const me = { latitude: 10.76, longitude: 106.69 };
const activePinRow: MapPin = { id: "a1", kind: "mine", deliveryAddress: null, latitude: 10.78, longitude: 106.7, codAmount: 50_000, distanceKm: 2.1 };
const waitingNear: MapPin = { id: "w1", kind: "pending", deliveryAddress: null, latitude: 10.77, longitude: 106.71, codAmount: 30_000, distanceKm: 1.2 };
const focusOf = (extra: Partial<MapFocus>): MapFocus => ({ id: "x", status: "PENDING", latitude: 10.8, longitude: 106.72, deliveryAddress: null, codAmount: 10_000, distanceKm: 4, ...extra });

test("focus on my active delivery: its pin highlighted, route from me, fitted to it and me", () => {
  const plan = focusPlan(focusOf({ id: "a1", status: "SHIPPING", latitude: 10.78, longitude: 106.7 }), [waitingNear, activePinRow], me);
  assert.equal(plan.mode, "active");
  assert.equal(plan.pins.length, 2, "nothing added: the server list has it");
  assert.equal(plan.pins[plan.focusIndex as number].id, "a1");
  assert.deepEqual(plan.routeTo, { latitude: 10.78, longitude: 106.7 });
  assert.deepEqual(plan.fit, [{ latitude: 10.78, longitude: 106.7 }, me]);
  assert.match(focusRouteText(plan.mode, straightRoute(me, plan.routeTo as never)), /^Đến đơn đang giao: Đường thẳng/);
});

test("focus on a waiting order outside 'nearby': its pin is added as pending, card open, route distance", () => {
  const plan = focusPlan(focusOf({ id: "far", status: "PENDING" }), [activePinRow], me);
  assert.equal(plan.mode, "pending");
  assert.equal(plan.pins.length, 2);
  const pin = plan.pins[plan.focusIndex as number];
  assert.deepEqual([pin.id, pin.kind], ["far", "pending"]);
  assert.deepEqual(plan.routeTo, { latitude: 10.8, longitude: 106.72 });
  assert.match(focusRouteText(plan.mode, straightRoute(me, plan.routeTo as never)), /^Đến đơn này: Đường thẳng/);
  // Without my position: still the pin and its card, fitted to it alone.
  assert.deepEqual(focusPlan(focusOf({ id: "far" }), [], null).fit, [{ latitude: 10.8, longitude: 106.72 }]);
});

test("an order I just accepted from a focused map becomes 'active' (the server list's kind wins)", () => {
  const plan = focusPlan(focusOf({ id: "w1", status: "PENDING", latitude: 10.77, longitude: 106.71 }), [{ ...waitingNear, kind: "mine" }], me);
  assert.equal(plan.mode, "active");
});

test("no focus (or an order without a position): the overview, route to my active delivery", () => {
  for (const focus of [null, focusOf({ latitude: null, longitude: null, status: "SHIPPING" })]) {
    const plan = focusPlan(focus, [waitingNear, activePinRow], me);
    assert.equal(plan.mode, "overview");
    assert.equal(plan.focusIndex, null);
    assert.deepEqual(plan.routeTo, { latitude: 10.78, longitude: 106.7 });
  }
  assert.equal(focusPlan(null, [waitingNear], me).routeTo, null, "no active delivery: no route");
});

test("a finished order (history) shows its position only: no pin card, no route", () => {
  const plan = focusPlan(focusOf({ id: "d1", status: "DELIVERED" }), [waitingNear], me);
  assert.equal(plan.mode, "other");
  assert.equal(plan.focusIndex, null);
  assert.equal(plan.routeTo, null);
  assert.equal(plan.pins.length, 1);
});

test("bottom bar: opened on my active delivery when there is one, else the overview", () => {
  const order = { id: "a1", status: "SHIPPING", latitude: 10.78, longitude: 106.7, deliveryAddress: "QA", codAmount: 1, distanceKm: null } as ShipperOrder;
  assert.deepEqual(barMapFocus([order]), focusFromOrder(order));
  assert.equal(barMapFocus([]), null);
  assert.equal(barMapFocus(undefined), null);
  assert.equal(barMapFocus([{ ...order, status: "DELIVERED" }]), null);
});

test("the focused pin gets a ring and the map fits the focus", () => {
  const plan = focusPlan(focusOf({ id: "far" }), [activePinRow], me);
  const html = pinsMapHtml(plan.pins, me, null, { index: plan.focusIndex, fit: plan.fit });
  assert.ok(html.includes(`radius: 21, color: '${PIN_COLORS.focus}'`));
  assert.ok(html.includes("var fit = [[10.800000,106.720000],[10.760000,106.690000]]"));
  assert.ok(!pinsMapHtml(plan.pins, me).includes(`color: '${PIN_COLORS.focus}'`), "no ring without a focus");
});

test("ShipperRouteMap is gone: the shipper map is the only full-screen map", () => {
  const root = [path.join(process.cwd(), "src"), path.join(process.cwd(), "apps", "mobile", "src")].find((dir) => existsSync(dir)) as string;
  assert.ok(root, "mobile src folder found");
  assert.equal(existsSync(path.join(root, "screens", "shipper", "ShipperRouteMap.tsx")), false);
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && !name.endsWith("shipperFocus.test.ts") && /ShipperRouteMap|routeMapHtml/.test(readFileSync(full, "utf8"))) offenders.push(path.relative(root, full));
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});
