/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  canGoNext, CASH_PERIODS, cashRangeText, cashTitle, deliveredCountText, deliveryPhotoErrorText, isPinMessage, NO_SHIPPING_ORDER_TEXT, photoButtonText,
  photoTarget, PIN_COLORS, pinCard, pinIndexFrom, pinsMapHtml, SHIPPER_BAR, SMS_MESSAGE, smsUrl, telUrl, type MapPin, type ShipperOrder,
  SHIPPER_TOP_TABS, topTabPress, normalizeVnPhone, phoneProblem, phoneSaveErrorText, acceptBlocked, activeOrder, ACCEPT_BLOCKED_TEXT,
} from "./shipper";
import { acceptConflictText, canChangePhoto, photoActionLabels } from "./shipper";
import { PHOTO_TOO_LARGE_MESSAGE } from "../inventory/photoUpload";

const order = (id: string, status: ShipperOrder["status"], extra: Partial<ShipperOrder> = {}): ShipperOrder => ({
  id, status, orderedAt: "2026-11-29T01:00:00.000Z", shippingAt: null, deliveredAt: null, failedAt: null, failReason: null,
  deliveryAddress: "12 Lê Lợi, Bến Nghé, Quận 1", latitude: 10.77, longitude: 106.7, distanceKm: null, receiverName: "Lan", receiverPhone: "0901 234 567",
  note: null, paymentMethod: "COD", codAmount: 186000, itemCount: 2, items: [], ...extra,
});

test("bottom bar: Chụp ảnh · Bản đồ (centre, prominent) · Tiền thu, like the user capture bar", () => {
  assert.deepEqual(SHIPPER_BAR.map((action) => action.label), ["Chụp ảnh", "Bản đồ", "Tiền thu"]);
  assert.deepEqual(SHIPPER_BAR.map((action) => Boolean(action.primary)), [false, true, false]);
  assert.deepEqual(SHIPPER_BAR.map((action) => action.key), ["photo", "map", "cash"]);
});

test("Chụp ảnh in the bar: straight to the active order's photo sheet (no picker); none → the message", () => {
  assert.deepEqual(photoTarget([order("a", "PENDING"), order("b", "DELIVERED")]), { kind: "none" });
  assert.match(NO_SHIPPING_ORDER_TEXT, /chưa có đơn đang giao/);
  const one = photoTarget([order("a", "SHIPPING"), order("b", "PENDING")]);
  assert.equal(one.kind === "one" && one.order.id, "a");
  // Older data with two active orders: the oldest one (the list is oldest first), never a picker.
  assert.deepEqual(photoTarget([order("a", "SHIPPING"), order("b", "SHIPPING")]), { kind: "one", order: order("a", "SHIPPING") });
  assert.equal(photoButtonText({ hasDeliveryPhoto: false }), "Chụp ảnh giao hàng");
  assert.equal(photoButtonText({ hasDeliveryPhoto: true }), "Chụp lại ảnh giao hàng");
});

test("photo upload errors: not my order / no longer being delivered / size, in Vietnamese", () => {
  assert.equal(deliveryPhotoErrorText({ status: 404 }), "Không tìm thấy đơn hàng của bạn.");
  assert.equal(deliveryPhotoErrorText({ status: 409 }), "Đơn không còn ở trạng thái đang giao.");
  assert.equal(deliveryPhotoErrorText({ status: 413 }), PHOTO_TOO_LARGE_MESSAGE);
});

test("calling: tel: keeps the digits; Nhắn tin opens sms: with the prefilled text (iOS & / Android ?)", () => {
  assert.equal(telUrl("0901 234 567"), "tel:0901234567");
  assert.equal(SMS_MESSAGE, "Shipper SmartKitchen đang giao đơn hàng của bạn.");
  assert.equal(smsUrl("0901 234 567", "android"), `sms:0901234567?body=${encodeURIComponent(SMS_MESSAGE)}`);
  assert.equal(smsUrl("+84 901.234.567", "ios"), `sms:+84901234567&body=${encodeURIComponent(SMS_MESSAGE)}`);
});

test("Bản đồ: pin card (address, COD, distance; Nhận đơn only for waiting orders) and tap messages", () => {
  const mine: MapPin = { id: "m", kind: "mine", deliveryAddress: "12 Lê Lợi", latitude: 10.77, longitude: 106.7, codAmount: 186000, distanceKm: 1.24 };
  const waiting: MapPin = { ...mine, id: "p", kind: "pending", deliveryAddress: null, distanceKm: null };
  assert.deepEqual(pinCard(mine), { title: "12 Lê Lợi", cod: "Thu 186.000đ", distance: "1,2 km", canAccept: false, badge: "Đang giao" });
  assert.deepEqual(pinCard(waiting), { title: "Chưa có địa chỉ", cod: "Thu 186.000đ", distance: null, canAccept: true, badge: "Đơn chờ" });
  assert.equal(pinIndexFrom("pin:1", 2), 1);
  assert.equal(pinIndexFrom("pin:2", 2), null);
  assert.equal(pinIndexFrom("10.77,106.7", 2), null);
  assert.equal(isPinMessage("pin:0"), true);
  assert.equal(isPinMessage("<script>"), false);
});

test("Bản đồ page: orange mine, grey waiting, blue me only with a position; numbers only (no addresses in the page)", () => {
  const pins: MapPin[] = [
    { id: "m", kind: "mine", deliveryAddress: "12 Lê Lợi <b>", latitude: 10.77, longitude: 106.7, codAmount: 1, distanceKm: null },
    { id: "p", kind: "pending", deliveryAddress: "5 Hai Bà Trưng", latitude: 10.78, longitude: 106.71, codAmount: 1, distanceKm: null },
  ];
  const withMe = pinsMapHtml(pins, { latitude: 10.76, longitude: 106.69 });
  assert.match(withMe, new RegExp(PIN_COLORS.mine));
  assert.match(withMe, new RegExp(PIN_COLORS.pending));
  assert.match(withMe, new RegExp(PIN_COLORS.me));
  assert.equal(withMe.includes("Lê Lợi"), false);
  assert.equal(withMe.includes("Hai Bà Trưng"), false);
  assert.match(withMe, /send\('pin:' \+ m\[2\]\)/);
  assert.equal(pinsMapHtml(pins, null).includes(PIN_COLORS.me), false);
});

test("Tiền thu: periods, titles (cash collected, never income) and ‹ ›", () => {
  assert.deepEqual(CASH_PERIODS.map((period) => period.label), ["Hôm nay", "7 ngày", "Tháng này"]);
  const today = { kind: "today" as const, offset: 0, firstDay: "2026-11-29", lastDay: "2026-11-29" };
  assert.equal(cashTitle(today), "Tiền đã thu hôm nay");
  assert.equal(cashRangeText(today), "29/11/2026");
  assert.equal(cashTitle({ ...today, offset: -1, firstDay: "2026-11-28", lastDay: "2026-11-28" }), "Tiền đã thu ngày 28/11");
  const week = { kind: "7d" as const, offset: 0, firstDay: "2026-11-23", lastDay: "2026-11-29" };
  assert.equal(cashRangeText(week), "23/11 – 29/11/2026");
  assert.equal(cashTitle({ kind: "month", offset: -1, firstDay: "2026-10-01", lastDay: "2026-10-31" }), "Tiền đã thu tháng 10/2026");
  for (const period of [today, week, { kind: "month" as const, offset: 0, firstDay: "2026-11-01", lastDay: "2026-11-30" }]) {
    assert.equal(/thu nhập|income/i.test(cashTitle(period)), false);
  }
  assert.equal(canGoNext(0), false);
  assert.equal(canGoNext(-1), true);
  assert.equal(deliveredCountText(12), "12 đơn đã giao");
  assert.equal(deliveredCountText(null), "—");
});

test("top bar: Đơn chờ · Đang giao · Lịch sử · Hồ sơ; Hồ sơ opens the sheet and keeps the list tab", () => {
  assert.deepEqual(SHIPPER_TOP_TABS.map((tab) => tab.label), ["Đơn chờ", "Đang giao", "Lịch sử", "Hồ sơ"]);
  assert.deepEqual(SHIPPER_TOP_TABS.map((tab) => tab.key), ["available", "mine", "history", "profile"]);
  assert.deepEqual(topTabPress("mine", "profile"), { scope: "mine", openProfile: true });
  assert.deepEqual(topTabPress("mine", "history"), { scope: "history", openProfile: false });
  assert.deepEqual(topTabPress("history", "available"), { scope: "available", openProfile: false });
});

test("Hồ sơ phone: Vietnamese mobile numbers normalized to 0xxxxxxxxx; inline problems; server answers", () => {
  assert.equal(normalizeVnPhone("0901 234 567"), "0901234567");
  assert.equal(normalizeVnPhone("+84 901.234.567"), "0901234567");
  assert.equal(normalizeVnPhone("84901234567"), "0901234567");
  assert.equal(normalizeVnPhone("0123456789"), null);
  assert.equal(normalizeVnPhone("12345"), null);
  assert.equal(phoneProblem(""), "Nhập số điện thoại.");
  assert.match(phoneProblem("123") ?? "", /không hợp lệ/);
  assert.equal(phoneProblem("0901 234 567"), null);
  assert.equal(phoneSaveErrorText({ status: 409, code: "PHONE_TAKEN" }), "Số điện thoại đã được sử dụng");
  assert.match(phoneSaveErrorText({ status: 400, code: "INVALID_PHONE" }), /không hợp lệ/);
  assert.match(phoneSaveErrorText({ status: 0 }), /Chưa lưu được/);
});

test("one active delivery: Nhận đơn disabled (with the short line) while an order is being delivered", () => {
  assert.equal(acceptBlocked(undefined), false);
  assert.equal(acceptBlocked([]), false);
  assert.equal(acceptBlocked([order("a", "DELIVERED")]), false);
  assert.equal(acceptBlocked([order("a", "SHIPPING")]), true);
  assert.equal(activeOrder([order("a", "SHIPPING"), order("b", "SHIPPING")])?.id, "a");
  assert.equal(ACCEPT_BLOCKED_TEXT, "Giao xong đơn hiện tại để nhận đơn mới");
  // The server's refusal reads the same way; someone else taking the order keeps its own text.
  assert.equal(acceptConflictText("SHIPPER_BUSY"), "Bạn đang giao một đơn khác");
  assert.equal(acceptConflictText("ORDER_NOT_AVAILABLE"), "Đơn đã có người nhận.");
});

test("delivery photo: changeable while SHIPPING and any time after DELIVERED, never CANCELLED / FAILED; buttons once a photo exists", () => {
  assert.deepEqual((["PENDING", "SHIPPING", "DELIVERED", "CANCELLED", "FAILED"] as const).map(canChangePhoto), [false, true, true, false, false]);
  assert.deepEqual(photoActionLabels(false), { camera: "Chụp ảnh", library: "Chọn ảnh" });
  assert.deepEqual(photoActionLabels(true), { camera: "Chụp lại", library: "Chọn ảnh khác" });
  // The bar's photo button still targets my active order.
  assert.deepEqual(photoTarget([order("d", "DELIVERED"), order("s", "SHIPPING")]), { kind: "one", order: order("s", "SHIPPING") });
});
