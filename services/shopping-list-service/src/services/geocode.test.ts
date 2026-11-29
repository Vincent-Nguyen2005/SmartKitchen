import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ prisma: { purchase: { findMany: vi.fn() } } }));
vi.mock("../lib/prisma", () => ({ prisma: mocks.prisma }));

import { addressFallbacks, GEOCODER_USER_AGENT, geocodeAddress, geocodeAddressDetailed, insideVietnam, nominatimSearchUrl, parseNominatim } from "./geocode.service";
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

describe("geocoding fallback: shorter forms down to district level (QA 2026-11)", () => {
  // The QA examples: a public landmark (no personal address); the full form found nothing, the short one worked.
  const qaFull = "Chợ Bến Thành, Lê Lợi, Phường Bến Thành, Quận 1, TP. Hồ Chí Minh";
  const qaShort = "Chợ Bến Thành, Quận 1, TP. Hồ Chí Minh";

  it("drops house number / alley, then the ward, then keeps place + district + city, then district + city", () => {
    expect(addressFallbacks(qaFull)).toEqual([
      qaFull,
      "Chợ Bến Thành, Lê Lợi, Quận 1, TP. Hồ Chí Minh",
      qaShort,
      "Quận 1, TP. Hồ Chí Minh",
    ]);
    expect(addressFallbacks("12/3 Hẻm 45 Đường Mẫu, P. 7, Q.5, TP.HCM")).toEqual([
      "12/3 Hẻm 45 Đường Mẫu, P. 7, Q.5, TP.HCM",
      "Đường Mẫu, P. 7, Q.5, TP.HCM",
      "Đường Mẫu, Q.5, TP.HCM",
      "Q.5, TP.HCM",
    ]);
    expect(addressFallbacks("Số 8 Ngõ 3 Phố Mẫu, Phường Mẫu, Quận Mẫu, Hà Nội")).toEqual([
      "Số 8 Ngõ 3 Phố Mẫu, Phường Mẫu, Quận Mẫu, Hà Nội",
      "Phố Mẫu, Phường Mẫu, Quận Mẫu, Hà Nội",
      "Phố Mẫu, Quận Mẫu, Hà Nội",
      "Quận Mẫu, Hà Nội",
    ]);
    // A house-number-only part disappears; the city (last part) is never touched.
    expect(addressFallbacks("25, Đường Mẫu, Huyện Mẫu, Tỉnh Mẫu")[1]).toBe("Đường Mẫu, Huyện Mẫu, Tỉnh Mẫu");
  });

  it("stops at district level: never a city-only search; without a district it stops before dropping the street", () => {
    for (const forms of [addressFallbacks(qaFull), addressFallbacks("5 Đường Mẫu, Phường Mẫu, Đà Nẵng")]) {
      expect(forms.some((form) => form.split(",").length === 1 && /Hồ Chí Minh|Đà Nẵng/.test(form))).toBe(false);
    }
    expect(addressFallbacks("5 Đường Mẫu, Phường Mẫu, Đà Nẵng")).toEqual(["5 Đường Mẫu, Phường Mẫu, Đà Nẵng", "Đường Mẫu, Phường Mẫu, Đà Nẵng", "Đường Mẫu, Đà Nẵng"]);
    expect(addressFallbacks("Quận 1, TP. Hồ Chí Minh")).toEqual(["Quận 1, TP. Hồ Chí Minh"]);
    expect(addressFallbacks("  ")).toEqual([]);
  });

  it("the QA example: full form empty → retried shorter, the first (most specific) hit is used; each try rate-limited and Vietnam-only", async () => {
    const queries: string[] = [];
    const times: number[] = [];
    const fetcher = vi.fn(async (url: string) => {
      const query = new URL(url).searchParams;
      expect(query.get("countrycodes")).toBe("vn");
      queries.push(query.get("q") ?? "");
      times.push(Date.now());
      return json(query.get("q") === qaShort ? [{ lat: "10.772", lon: "106.698" }] : []);
    });
    const found = await geocodeAddressDetailed(qaFull, fetcher as unknown as typeof fetch, 60);
    expect(found).toEqual({ point: { latitude: 10.772, longitude: 106.698 }, form: 2 });
    expect(queries).toEqual(addressFallbacks(qaFull).slice(0, 3)); // stopped at the first hit, no district-only search
    for (let index = 1; index < times.length; index++) expect(times[index] - times[index - 1]).toBeGreaterThanOrEqual(55);
  });

  it("a result outside Vietnam counts as none (next form); an HTTP error stops the chain; nothing anywhere → null", async () => {
    const outside = vi.fn(async (url: string) => json(new URL(url).searchParams.get("q") === qaFull ? [{ lat: "48.85", lon: "2.35" }] : [{ lat: "10.77", lon: "106.70" }]));
    expect((await geocodeAddressDetailed(qaFull, outside as unknown as typeof fetch, 0))?.form).toBe(1);
    const failing = vi.fn(async () => json({}, 503));
    expect(await geocodeAddress(qaFull, failing as unknown as typeof fetch, 0)).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    const empty = vi.fn(async () => json([]));
    expect(await geocodeAddress(qaFull, empty as unknown as typeof fetch, 0)).toBeNull();
    expect(empty).toHaveBeenCalledTimes(addressFallbacks(qaFull).length);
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
