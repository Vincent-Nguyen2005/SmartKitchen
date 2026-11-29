/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { barFractions, buyerOf, canGoNext, comparisonLine, currentMonth, itemCountText, lineQuantity, monthTitle, PURCHASE_ROW_HEIGHT, PURCHASES_VISIBLE_ROWS, purchasesListHeight, purchaseTime, shiftMonth, shouldLoadMore, showBottomFade, vnd, vndSpoken } from "./spending";

test("months follow Vietnam time; no future months", () => {
  assert.equal(currentMonth(new Date("2026-11-30T16:59:00Z")), "2026-11"); // 23:59 on 30/11 in Vietnam
  assert.equal(currentMonth(new Date("2026-11-30T17:00:00Z")), "2026-12"); // 00:00 on 1/12
  assert.equal(shiftMonth("2026-11", 1), "2026-12");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  const now = new Date("2026-11-26T05:00:00Z");
  assert.equal(canGoNext("2026-11", now), false);
  assert.equal(canGoNext("2026-10", now), true);
  assert.equal(monthTitle("2026-11"), "Tháng 11/2026");
});

test("comparison with the previous month: arrow and tone, hidden without a previous month", () => {
  assert.deepEqual(comparisonLine(12, "2026-10"), { text: "↑ 12% so với tháng 10", tone: "up" });
  assert.deepEqual(comparisonLine(-5, "2026-10"), { text: "↓ 5% so với tháng 10", tone: "down" });
  assert.deepEqual(comparisonLine(0, "2026-10"), { text: "Bằng tháng 10", tone: "same" });
  assert.equal(comparisonLine(null, "2026-10"), null);
});

test("numbers: VND with dots and đ, spoken as đồng; quantities with a decimal comma and unit words", () => {
  assert.equal(vnd(1_250_000), "1.250.000đ");
  assert.equal(vnd(0), "0đ");
  assert.equal(vndSpoken(1_250_000), "1.250.000 đồng");
  assert.equal(lineQuantity({ quantity: 1.5, unit: "KILOGRAM", unitLabel: null }), "1,5 kg");
  assert.equal(lineQuantity({ quantity: 2, unit: "PACK", unitLabel: null }), "2 gói");
  assert.equal(lineQuantity({ quantity: 3, unit: "PIECE", unitLabel: "quả" }), "3 quả");
  assert.equal(itemCountText(4), "4 món");
});

test("purchase time in Vietnam time", () => {
  assert.equal(purchaseTime("2026-11-26T11:05:00.000Z"), "26/11 · 18:05");
  assert.equal(purchaseTime("2026-11-30T17:30:00.000Z"), "01/12 · 00:30");
});

test("bars are relative to the largest group", () => {
  assert.deepEqual(barFractions([{ name: "Thịt", amount: 800, percent: 67 }, { name: "Rau củ", amount: 400, percent: 33 }]), [1, 0.5]);
  assert.deepEqual(barFractions([]), []);
});

test("buyer: the family member, else a neutral label", () => {
  const members = [{ userId: "u1", displayName: "Lan", avatarUrl: "https://x/a.jpg" }, { userId: "u2", displayName: " " }];
  assert.deepEqual(buyerOf(members, "u1"), { name: "Lan", avatarUrl: "https://x/a.jpg" });
  assert.deepEqual(buyerOf(members, "u2"), { name: "Thành viên", avatarUrl: null });
  assert.deepEqual(buyerOf(members, "u9"), { name: "Thành viên cũ", avatarUrl: null });
  assert.deepEqual(buyerOf(members, null), { name: "Không rõ người mua", avatarUrl: null });
});

test("Đơn đã mua card height: as tall as its content up to 5 orders, then fixed at 5 rows", () => {
  assert.equal(PURCHASES_VISIBLE_ROWS, 5);
  for (const count of [0, 1, 4, 5]) assert.equal(purchasesListHeight(count), null, `${count} orders`);
  const fixed = 5 * PURCHASE_ROW_HEIGHT + 4 * 0.5;
  for (const count of [6, 7, 40, 100]) assert.equal(purchasesListHeight(count), fixed, `${count} orders`);
  // Follows the measured row height (larger fonts) and the real divider.
  assert.equal(purchasesListHeight(6, 72, 1), 5 * 72 + 4);
});

test("bottom fade: while more rows are below, gone at the end (and when nothing scrolls)", () => {
  assert.equal(showBottomFade({ offsetY: 0, viewportHeight: 322, contentHeight: 900 }), true);
  assert.equal(showBottomFade({ offsetY: 400, viewportHeight: 322, contentHeight: 900 }), true);
  assert.equal(showBottomFade({ offsetY: 578, viewportHeight: 322, contentHeight: 900 }), false); // at the end
  assert.equal(showBottomFade({ offsetY: 577.5, viewportHeight: 322, contentHeight: 900 }), false); // within 1 px
  assert.equal(showBottomFade({ offsetY: 0, viewportHeight: 200, contentHeight: 200 }), false); // 5 rows or fewer
  assert.equal(showBottomFade({ offsetY: 0, viewportHeight: 0, contentHeight: 500 }), false); // not laid out yet
});

test("more orders of the month load near the end of the card, once at a time", () => {
  assert.equal(shouldLoadMore({ loaded: 100, total: 130, loading: false, distanceFromEnd: 100 }), true);
  assert.equal(shouldLoadMore({ loaded: 100, total: 130, loading: false, distanceFromEnd: 400 }), false);
  assert.equal(shouldLoadMore({ loaded: 100, total: 130, loading: true, distanceFromEnd: 0 }), false);
  assert.equal(shouldLoadMore({ loaded: 130, total: 130, loading: false, distanceFromEnd: 0 }), false);
});
