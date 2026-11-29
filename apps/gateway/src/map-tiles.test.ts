import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app";
import { createMapTileRouter, createTileStore, MIN_TILE_TTL_MS, parseTileKey, tileConfigFromEnv, tileTtlMs, type TileFetcher, type UpstreamAnswer } from "./map-tiles";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const ok = (extra: Partial<UpstreamAnswer> = {}): UpstreamAnswer => ({ status: 200, body: PNG, contentType: "image/png", cacheControl: "max-age=3600", expires: null, ...extra });
const dirs: string[] = [];
const tempDir = () => { const dir = mkdtempSync(path.join(tmpdir(), "tiles-")); dirs.push(dir); return dir; };
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

describe("tile key validation", () => {
  it("accepts z 0-19 with x, y inside the grid", () => {
    expect(parseTileKey("0", "0", "0")).toEqual({ z: 0, x: 0, y: 0 });
    expect(parseTileKey("16", "52261", "30853")).toEqual({ z: 16, x: 52261, y: 30853 });
    expect(parseTileKey("19", String(2 ** 19 - 1), "0")).toEqual({ z: 19, x: 2 ** 19 - 1, y: 0 });
  });
  it("rejects zoom above 19, x / y outside 0..2^z-1, and anything not plain digits", () => {
    for (const [z, x, y] of [["20", "0", "0"], ["2", "4", "0"], ["2", "0", "4"], ["-1", "0", "0"], ["1.5", "0", "0"], ["1", "0x1", "0"], ["1", " 1", "0"], ["1", "1e0", "0"], ["99999999", "0", "0"], [undefined, "0", "0"]]) {
      expect(parseTileKey(z, x, y)).toBeNull();
    }
  });
});

describe("cache lifetime", () => {
  it("at least 7 days; longer when OSM's max-age or Expires says so", () => {
    const now = Date.parse("2026-11-29T00:00:00Z");
    expect(tileTtlMs("max-age=3600", null, now)).toBe(MIN_TILE_TTL_MS);
    expect(tileTtlMs(null, null, now)).toBe(MIN_TILE_TTL_MS);
    expect(tileTtlMs("public, max-age=1209600", null, now)).toBe(14 * 86_400_000);
    expect(tileTtlMs(null, "Mon, 28 Dec 2026 00:00:00 GMT", now)).toBe(29 * 86_400_000);
  });
  it("identifies the app to OSM (User-Agent with contact, Referer) from config", () => {
    const config = tileConfigFromEnv({ MAP_TILE_CONTACT: "https://example.test/contact" });
    expect(config.userAgent).toMatch(/^SmartKitchen\/1\.0 .*\+https:\/\/example\.test\/contact\)$/);
    expect(config.referer).toBe("https://example.test/contact");
    expect(tileConfigFromEnv({ MAP_TILE_USER_AGENT: "Custom/2" }).userAgent).toBe("Custom/2");
  });
});

describe("tile store", () => {
  it("miss → fetched once; then a memory hit; expired → fetched again", async () => {
    let clock = 1_000;
    const fetcher = vi.fn<TileFetcher>(async () => ok());
    const store = createTileStore({ fetcher, now: () => clock });
    expect((await store.get({ z: 1, x: 0, y: 1 })).source).toBe("MISS");
    expect((await store.get({ z: 1, x: 0, y: 1 })).source).toBe("HIT");
    expect(fetcher).toHaveBeenCalledTimes(1);
    clock += MIN_TILE_TTL_MS + 1;
    expect((await store.get({ z: 1, x: 0, y: 1 })).source).toBe("MISS");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent requests for one tile into one upstream call", async () => {
    let release: (answer: UpstreamAnswer) => void = () => undefined;
    const fetcher = vi.fn<TileFetcher>(() => new Promise((resolve) => { release = resolve; }));
    const store = createTileStore({ fetcher });
    const all = Promise.all(Array.from({ length: 5 }, () => store.get({ z: 3, x: 1, y: 2 })));
    await new Promise((resolve) => setImmediate(resolve));
    release(ok());
    const results = await all;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result.tile.body.equals(PNG))).toBe(true);
    expect(store.stats.coalesced).toBe(4);
  });

  it("upstream errors are thrown (→ 502) and never cached; an expired copy is served instead when there is one", async () => {
    let clock = 0;
    const fetcher = vi.fn<TileFetcher>(async () => ({ ...ok(), status: 403, contentType: "text/html" }));
    const store = createTileStore({ fetcher, now: () => clock });
    await expect(store.get({ z: 0, x: 0, y: 0 })).rejects.toThrow(/403/);
    await expect(store.get({ z: 0, x: 0, y: 0 })).rejects.toThrow(/403/);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockRejectedValueOnce(new Error("ECONNRESET"));
    await expect(store.get({ z: 0, x: 0, y: 0 })).rejects.toThrow(/ECONNRESET/);

    fetcher.mockResolvedValueOnce(ok());
    await store.get({ z: 0, x: 0, y: 0 });
    clock += MIN_TILE_TTL_MS + 1;
    const stale = await store.get({ z: 0, x: 0, y: 0 });
    expect(stale.source).toBe("STALE");
  });

  it("disk cache survives a restart and is capped (oldest used removed first)", async () => {
    const dir = tempDir();
    const fetcher = vi.fn<TileFetcher>(async () => ok({ body: Buffer.alloc(1000, 1) }));
    const first = createTileStore({ fetcher, dir, maxDiskBytes: 10_000_000 });
    await first.get({ z: 2, x: 1, y: 1 });
    const restarted = createTileStore({ fetcher, dir });
    expect((await restarted.get({ z: 2, x: 1, y: 1 })).source).toBe("HIT");
    expect(fetcher).toHaveBeenCalledTimes(1);

    let clock = 0;
    const capped = createTileStore({ fetcher, dir: tempDir(), maxDiskBytes: 2500, now: () => ++clock });
    for (let x = 0; x < 4; x += 1) await capped.get({ z: 2, x, y: 0 });
    expect(capped.diskBytes()).toBeLessThanOrEqual(2500);
  });

  it("the disk folder holds tiles and their metadata only", async () => {
    const dir = tempDir();
    await createTileStore({ fetcher: async () => ok(), dir }).get({ z: 1, x: 1, y: 1 });
    expect(readdirSync(dir).sort()).toEqual(["1-1-1.json", "1-1-1.png"]);
  });
});

describe("GET /api/map-tiles/:z/:x/:y.png", () => {
  const appWith = (fetcher: TileFetcher, rateLimitMax?: number) =>
    express().use("/api/map-tiles", createMapTileRouter(createTileStore({ fetcher }), { rateLimitMax }));

  it("serves the tile as image/png with Cache-Control, no auth needed", async () => {
    const app = appWith(async () => ok());
    const response = await request(app).get("/api/map-tiles/16/52261/30853.png");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["cache-control"]).toMatch(/^public, max-age=\d+$/);
    expect(Number(/max-age=(\d+)/.exec(response.headers["cache-control"])?.[1])).toBeGreaterThanOrEqual(7 * 86_400 - 5);
    expect(response.headers["x-cache"]).toBe("MISS");
    expect((await request(app).get("/api/map-tiles/16/52261/30853.png")).headers["x-cache"]).toBe("HIT");
  });

  it("400 for invalid coordinates or paths, 502 for upstream failures, 429 above the per-IP limit", async () => {
    const app = appWith(async () => ok());
    for (const bad of ["/20/0/0.png", "/2/4/0.png", "/1/0/0.jpg", "/a/b/c.png", "/1/0", "/1/0/0/0.png"]) {
      expect((await request(app).get(`/api/map-tiles${bad}`)).status, bad).toBe(400);
    }
    const failing = appWith(async () => { throw new Error("down"); });
    const failed = await request(failing).get("/api/map-tiles/1/0/0.png");
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe("TILE_UPSTREAM");
    const limited = appWith(async () => ok(), 2);
    await request(limited).get("/api/map-tiles/1/0/0.png");
    await request(limited).get("/api/map-tiles/1/0/0.png");
    expect((await request(limited).get("/api/map-tiles/1/0/0.png")).status).toBe(429);
  });

  it("in the gateway: public (no token), not counted in the anonymous API limit", async () => {
    const saved = process.env.RATE_LIMIT_MAX;
    process.env.RATE_LIMIT_MAX = "3";
    try {
      const fetcher = vi.fn<TileFetcher>(async () => ok());
      const app = createApp({ jwtSecret: "test-secret", mapTiles: createTileStore({ fetcher }) });
      for (let i = 0; i < 6; i += 1) expect((await request(app).get("/api/map-tiles/2/1/1.png")).status).toBe(200);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      if (saved === undefined) delete process.env.RATE_LIMIT_MAX; else process.env.RATE_LIMIT_MAX = saved;
    }
  });
});
