import assert from "node:assert/strict";
import { test } from "node:test";
import { notifyFamilyChanged } from "./menu-notify";

test("membership change → menu-service family-changed: family + user, internal key; never throws; off without config", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 202 }); }) as unknown as typeof fetch;
  await notifyFamilyChanged({ familyId: "f-1", userIds: ["u-1"] }, fetcher);
  assert.equal(calls.length, 0); // no MENU_SERVICE_URL

  process.env.MENU_SERVICE_URL = "http://menu-service:4007";
  process.env.INTERNAL_API_KEY = "k".repeat(40);
  try {
    await notifyFamilyChanged({ familyId: "f-1", userIds: ["u-1"] }, fetcher);
    assert.equal(calls[0].url, "http://menu-service:4007/internal/family-changed");
    assert.equal((calls[0].init.headers as Record<string, string>)["x-api-key"], "k".repeat(40));
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { familyId: "f-1", userIds: ["u-1"] });
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await notifyFamilyChanged({ familyId: "f-1" }, (async () => { throw new Error("down"); }) as unknown as typeof fetch);
    } finally {
      console.warn = warn;
    }
  } finally {
    delete process.env.MENU_SERVICE_URL;
    delete process.env.INTERNAL_API_KEY;
  }
});
