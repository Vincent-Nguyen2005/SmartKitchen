/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { ADDRESS_CHANGED_HINT, canHideOrder, hideableSelection, hideConfirmTitle, NO_PIN, ORDERS_FOOTER_TEXT, pinAfterTyping, pinWithAddress, sortOrders } from "./orders";
import { addressFromNominatim, addressText, canCancel, deliveryProblem, isValidVnPhone, mapPickerHtml, nominatimUrl, ORDER_STATUS, orderTime, parsePinMessage, pinFromFrameEvent } from "./orders";

test("status chips and cancel rule", () => {
  assert.deepEqual(Object.values(ORDER_STATUS).map((status) => status.label), ["Đã đặt", "Đang giao", "Đã giao", "Đã hủy", "Không giao được"]);
  assert.equal(canCancel("PENDING"), true);
  for (const status of ["SHIPPING", "DELIVERED", "CANCELLED", "FAILED"] as const) assert.equal(canCancel(status), false, status);
});

test("Vietnamese phone numbers (same rule as the server)", () => {
  for (const phone of ["0901234567", "090 123 4567", "+84912345678", "0389.123.456", "0283 822 1234"]) assert.equal(isValidVnPhone(phone), true, phone);
  for (const phone of ["12345", "0123456789", "09012345678", "abc"]) assert.equal(isValidVnPhone(phone), false, phone);
});

test("checkout form: address, receiver and phone are required", () => {
  const ok = { address: "12 Lê Lợi, Quận 1", receiverName: "Lan", receiverPhone: "0901234567" };
  assert.equal(deliveryProblem(ok), null);
  assert.equal(deliveryProblem({ ...ok, address: " " }), "Nhập địa chỉ giao hàng");
  assert.equal(deliveryProblem({ ...ok, receiverName: "" }), "Nhập tên người nhận");
  assert.equal(deliveryProblem({ ...ok, receiverPhone: "123" }), "Số điện thoại không hợp lệ");
});

test("address from reverse geocoding", () => {
  assert.equal(addressText({ formattedAddress: "12 Lê Lợi, Bến Nghé, Quận 1, Hồ Chí Minh, Việt Nam" }), "12 Lê Lợi, Bến Nghé, Quận 1, Hồ Chí Minh");
  assert.equal(addressText({ streetNumber: "12", street: "Lê Lợi", district: "Bến Nghé", subregion: "Quận 1", city: "Hồ Chí Minh", region: "Hồ Chí Minh" }), "12 Lê Lợi, Bến Nghé, Quận 1, Hồ Chí Minh");
  assert.equal(addressText({ name: "Chợ Bến Thành", city: "Hồ Chí Minh" }), "Chợ Bến Thành, Hồ Chí Minh");
  assert.equal(addressText(null), "");
});

test("order time in Vietnam time", () => {
  assert.equal(orderTime("2026-11-26T11:05:00.000Z"), "26/11 · 18:05");
});

test("map page: only numeric coordinates go in; only coordinate pairs come out", () => {
  const html = mapPickerHtml({ latitude: 10.7769, longitude: 106.7009 });
  assert.match(html, /setView\(\[10\.776900, 106\.700900\], 17\)/);
  assert.ok(html.includes("L.tileLayer('__SK_TILE_URL__'")); // the gateway tile proxy, filled in by MapFrame (services/mapTiles.ts)
  assert.deepEqual(parsePinMessage('{"latitude":10.5,"longitude":106.2}'), { latitude: 10.5, longitude: 106.2 });
  assert.equal(parsePinMessage('{"latitude":"x"}'), null);
  assert.equal(parsePinMessage("not json"), null);
  assert.equal(parsePinMessage('{"latitude":100,"longitude":0}'), null);
});

test("picker page posts to the WebView on phones and to the parent window in an iframe on web", () => {
  const html = mapPickerHtml({ latitude: 10.7769, longitude: 106.7009 });
  assert.match(html, /window\.ReactNativeWebView\.postMessage\(text\)/);
  assert.match(html, /window\.parent\.postMessage\(text, '\*'\)/);
  assert.match(html, /window\.addEventListener\('message'/); // the app can move the pin ("Dùng vị trí hiện tại")
});

test("web picker messages: only from our iframe and only coordinate pairs", () => {
  const frame = {};
  assert.deepEqual(pinFromFrameEvent({ source: frame, data: '{"latitude":10.5,"longitude":106.2}' }, frame), { latitude: 10.5, longitude: 106.2 });
  assert.equal(pinFromFrameEvent({ source: {}, data: '{"latitude":10.5,"longitude":106.2}' }, frame), null); // another frame
  assert.equal(pinFromFrameEvent({ source: frame, data: { latitude: 10.5 } }, frame), null); // not text
  assert.equal(pinFromFrameEvent({ source: frame, data: "hello" }, frame), null);
  assert.equal(pinFromFrameEvent({ source: frame, data: '{"latitude":1,"longitude":2}' }, null), null); // no iframe yet
});

test("web reverse geocoding (Nominatim): URL and Vietnamese address text", () => {
  assert.equal(nominatimUrl({ latitude: 10.7769, longitude: 106.7009 }), "https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=10.776900&lon=106.700900&accept-language=vi&zoom=18&addressdetails=1");
  assert.equal(addressFromNominatim({ address: { house_number: "12", road: "Lê Lợi", quarter: "Bến Nghé", city_district: "Quận 1", city: "Hồ Chí Minh" } }), "12 Lê Lợi, Bến Nghé, Quận 1, Hồ Chí Minh");
  assert.equal(addressFromNominatim({ address: { amenity: "Chợ Bến Thành", suburb: "Bến Thành", city: "Hồ Chí Minh" } }), "Chợ Bến Thành, Bến Thành, Hồ Chí Minh");
  assert.equal(addressFromNominatim({ display_name: "Đường X, Huyện Y, Việt Nam" }), "Đường X, Huyện Y");
  assert.equal(addressFromNominatim(null), "");
});

test("checkout: editing the address after setting a pin clears the pin and shows the hint; a new pin fills both again", () => {
  const point = { latitude: 10.7769, longitude: 106.7009 };
  const pinned = pinWithAddress(point, "12 Lê Lợi, Quận 1");
  // The same text (or only spaces around it): the pin stays.
  assert.deepEqual(pinAfterTyping(pinned, "  12 Lê Lợi, Quận 1 "), pinned);
  // Another address: the pin is dropped (the server looks the typed address up on "Đặt hàng") and the hint shows.
  const edited = pinAfterTyping(pinned, "12 Lê Lợi, Quận 3");
  assert.deepEqual(edited, { point: null, pinnedAddress: null, addressChanged: true });
  // Typing more without a pin changes nothing (the hint stays until a new pin).
  assert.deepEqual(pinAfterTyping(edited, "12 Lê Lợi, Quận 3, TP.HCM"), edited);
  assert.deepEqual(pinAfterTyping(NO_PIN, "abc"), NO_PIN);
  // Map picker / "Dùng vị trí hiện tại": point and address together, hint gone.
  const again = pinWithAddress({ latitude: 10.78, longitude: 106.69 }, "5 Hai Bà Trưng, Quận 1");
  assert.deepEqual(again, { point: { latitude: 10.78, longitude: 106.69 }, pinnedAddress: "5 Hai Bà Trưng, Quận 1", addressChanged: false });
  assert.equal(ADDRESS_CHANGED_HINT, "Địa chỉ đã đổi — chọn lại trên bản đồ hoặc để hệ thống tự tìm vị trí");
});

test("Đơn hàng list: Đã đặt, then Đang giao, then finished; newest first in each group", () => {
  const order = (id: string, status: "PENDING" | "SHIPPING" | "DELIVERED" | "CANCELLED" | "FAILED", purchasedAt: string) => ({ id, status, purchasedAt });
  const sorted = sortOrders([
    order("d-old", "DELIVERED", "2026-12-01T00:00:00Z"),
    order("s-new", "SHIPPING", "2026-12-09T00:00:00Z"),
    order("p-old", "PENDING", "2026-12-05T00:00:00Z"),
    order("f-new", "FAILED", "2026-12-09T05:00:00Z"),
    order("p-new", "PENDING", "2026-12-09T10:00:00Z"),
    order("c-mid", "CANCELLED", "2026-12-04T00:00:00Z"),
  ]);
  assert.deepEqual(sorted.map((entry) => entry.id), ["p-new", "p-old", "s-new", "f-new", "c-mid", "d-old"]);
});

test("only finished orders can be selected and hidden; texts", () => {
  assert.deepEqual((["PENDING", "SHIPPING", "DELIVERED", "CANCELLED", "FAILED"] as const).map(canHideOrder), [false, false, true, true, true]);
  const orders = [{ id: "a", status: "DELIVERED" as const }, { id: "b", status: "SHIPPING" as const }, { id: "c", status: "CANCELLED" as const }];
  assert.deepEqual(hideableSelection(["a", "b", "c", "gone"], orders), ["a", "c"]);
  assert.equal(hideConfirmTitle(3), "Ẩn 3 đơn khỏi danh sách?");
  assert.equal(ORDERS_FOOTER_TEXT, "Đơn cũ hơn 7 ngày xem trong Chi tiêu");
});
