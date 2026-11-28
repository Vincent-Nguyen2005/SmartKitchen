import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ prisma: { purchase: { findMany: vi.fn() } } }));
vi.mock("../lib/prisma", () => ({ prisma: mocks.prisma }));

import { GEOCODER_USER_AGENT, geocodeAddress, insideVietnam, nominatimSearchUrl, parseNominatim } from "./geocode.service";
import { mapPins, OrdersService, unlocatedActive } from "./orders.service";

const shipper = "44444444-4444-4444-8444-444444444444";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("server geocoding (Nominatim, Vietnam)", () => {
  it("Vietnam-only search with Vietnamese names, one result; the address is URL-encoded", () => {
    const url = new URL(nominatimSearchUrl("12 Lê Lợi, Quận 1"));
    expect(url.origin + url.pathname).toBe("https://nominatim.openstreetmap.org/search");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ format: "jsonv2", limit: "1", countrycodes: "vn", "accept-language": "vi", q: "12 Lê Lợi, Quận 1" });
  });

  it("parses the first result; nothing, garbage or a point outside Vietnam is null", () => {
    expect(parseNominatim([{ lat: "10.7769123", lon: "106.7009456" }])).toEqual({ latitude: 10.776912, longitude: 106.700946 });
    expect(parseNominatim([])).toBeNull();
    expect(parseNominatim({ error: "x" })).toBeNull();
    expect(parseNominatim([{ lat: "abc", lon: "1" }])).toBeNull();
    expect(parseNominatim([{ lat: "48.85", lon: "2.35" }])).toBeNull();
    expect(insideVietnam({ latitude: 21.03, longitude: 105.85 })).toBe(true);
  });

  it("sends a generic identifying User-Agent (no user data), one request at a time with a minimum gap", async () => {
    const times: number[] = [];
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      times.push(Date.now());
      expect((init?.headers as Record<string, string>)["User-Agent"]).toBe(GEOCODER_USER_AGENT);
      return json([{ lat: "10.77", lon: "106.70" }]);
    });
    const [first, second] = await Promise.all([
      geocodeAddress("A", fetcher as unknown as typeof fetch, 120),
      geocodeAddress("B", fetcher as unknown as typeof fetch, 120),
    ]);
    expect(first).toEqual({ latitude: 10.77, longitude: 106.7 });
    expect(second).toEqual({ latitude: 10.77, longitude: 106.7 });
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(110);
    expect(GEOCODER_USER_AGENT).not.toMatch(/@/);
  });

  it("failures are not errors: HTTP error, network error or no result give null", async () => {
    expect(await geocodeAddress("A", (async () => json({}, 503)) as unknown as typeof fetch, 0)).toBeNull();
    expect(await geocodeAddress("A", (async () => { throw new Error("down"); }) as unknown as typeof fetch, 0)).toBeNull();
    expect(await geocodeAddress("A", (async () => json([])) as unknown as typeof fetch, 0)).toBeNull();
    expect(await geocodeAddress("   ", vi.fn() as unknown as typeof fetch, 0)).toBeNull();
  });
});

describe("Bản đồ data: the active delivery is always there", () => {
  const row = (id: string, status: string, shipperId: string | null, latitude: number | null = 10.77, longitude: number | null = 106.7) =>
    ({ id, status, shipperId, deliveryAddress: `Địa chỉ ${id}`, latitude, longitude, codAmount: 100000, purchasedAt: new Date("2026-11-29T01:00:00Z"), receiverName: "Lan", receiverPhone: "0900000000" });

  it("my SHIPPING order is read on its own: 300+ older waiting orders never push it out", async () => {
    const pending = Array.from({ length: 300 }, (_, index) => row(`p${index}`, "PENDING", null));
    mocks.prisma.purchase.findMany.mockImplementation(async ({ where }: { where: { status: string } }) => (where.status === "SHIPPING" ? [row("mine", "SHIPPING", shipper)] : pending));
    const { pins, unlocatedActive: notice } = await OrdersService.shipperMap(shipper, null);
    expect(pins[0]).toMatchObject({ id: "mine", kind: "mine" });
    expect(pins.filter((pin) => pin.kind === "pending")).toHaveLength(50);
    expect(notice).toEqual([]);
    const [mineQuery, pendingQuery] = mocks.prisma.purchase.findMany.mock.calls.map((call) => call[0].where);
    expect(mineQuery).toMatchObject({ status: "SHIPPING", shipperId: shipper });
    expect(mineQuery).not.toHaveProperty("latitude");
    expect(pendingQuery).toMatchObject({ status: "PENDING", latitude: { not: null }, longitude: { not: null } });
  });

  it("an active order without a position (geocoding failed) comes back as a notice with address, receiver and phone; no pin", () => {
    const rows = [row("lost", "SHIPPING", shipper, null, null), row("theirs", "SHIPPING", "55555555-5555-4555-8555-555555555555", null, null)];
    expect(unlocatedActive(rows, shipper)).toEqual([{ id: "lost", deliveryAddress: "Địa chỉ lost", receiverName: "Lan", receiverPhone: "0900000000", codAmount: 100000 }]);
    expect(mapPins(rows, shipper)).toEqual([]);
  });
});
