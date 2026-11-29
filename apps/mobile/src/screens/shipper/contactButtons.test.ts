/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { contactActions, pressContact, SMS_MESSAGE, smsUrl, telUrl } from "./shipper";

const order = { receiverName: "QA Lan", receiverPhone: "090 123 4567" };

test("contact actions: 'Gọi' (tel:) and 'Nhắn tin' (sms: with the prefilled text), labelled with the receiver", () => {
  const [call, sms] = contactActions(order, "android");
  assert.deepEqual([call.kind, call.label, call.accessibilityLabel, call.url], ["call", "Gọi", "Gọi QA Lan", "tel:0901234567"]);
  assert.deepEqual([sms.kind, sms.label, sms.accessibilityLabel], ["sms", "Nhắn tin", "Nhắn tin cho QA Lan"]);
  assert.equal(sms.url, `sms:0901234567?body=${encodeURIComponent(SMS_MESSAGE)}`);
  assert.equal(contactActions(order, "ios")[1].url, `sms:0901234567&body=${encodeURIComponent(SMS_MESSAGE)}`);
  assert.equal(call.url, telUrl(order.receiverPhone));
  assert.equal(sms.url, smsUrl(order.receiverPhone, "android"));
});

test("no phone: no buttons; no name: 'người nhận'", () => {
  assert.deepEqual(contactActions({ receiverName: "QA Lan", receiverPhone: null }, "android"), []);
  assert.deepEqual(contactActions({ receiverName: "QA Lan", receiverPhone: "  " }, "android"), []);
  assert.deepEqual(contactActions({ receiverName: null, receiverPhone: "0901234567" }, "android").map((action) => action.accessibilityLabel), ["Gọi người nhận", "Nhắn tin cho người nhận"]);
});

test("pressing a contact button opens only its link and stops the press (the card never opens the detail)", async () => {
  const [call] = contactActions(order, "android");
  const opened: string[] = [];
  let stopped = 0;
  let cardOpened = 0;
  // The card's own press handler: it would run only if the press reached the card.
  const card = { onPress: () => { cardOpened += 1; } };
  const event = { stopPropagation: () => { stopped += 1; } };
  await pressContact(event, call, async (url) => { opened.push(url); });
  if (stopped === 0) card.onPress();
  assert.deepEqual(opened, ["tel:0901234567"]);
  assert.equal(stopped, 1);
  assert.equal(cardOpened, 0);
  const failures: string[] = [];
  await pressContact(undefined, call, async () => { throw new Error("no app"); }, (message) => failures.push(message));
  assert.deepEqual(failures, ["Không mở được ứng dụng gọi điện."]);
});

const source = (file: string) => {
  const root = [path.join(process.cwd(), "src"), path.join(process.cwd(), "apps", "mobile", "src")].find((dir) => existsSync(dir)) as string;
  return readFileSync(path.join(root, "screens", "shipper", file), "utf8");
};

test("Đang giao cards and the order detail use the same ContactButtons; the old single 'Gọi <tên>' button is gone", () => {
  const home = source("ShipperHome.tsx");
  const detail = source("ShipperOrderDetail.tsx");
  assert.match(home, /order\.status === "SHIPPING" \? <ContactButtons order=\{order\} compact/);
  assert.match(detail, /<ContactButtons order=\{order\}/);
  assert.doesNotMatch(home, /cardCall|Gọi \{order\.receiverName/);
});

test("the shipper map never opens an external map app", () => {
  for (const file of ["ShipperMap.tsx", "ShipperOrderDetail.tsx", "shipper.ts"]) {
    const text = source(file);
    assert.doesNotMatch(text, /Mở bằng ứng dụng bản đồ|directionsUrls|openExternal|geo:|maps:\/\/|google\.com\/maps/, file);
  }
});
