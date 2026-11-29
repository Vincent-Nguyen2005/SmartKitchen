import https from "node:https";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { LRUCache } from "lru-cache";

/**
 * Map tile proxy (GET /api/map-tiles/:z/:x/:y.png): every map in the app loads its OpenStreetMap tiles through the
 * gateway instead of from tile.openstreetmap.org directly. Phone WebViews could not get OSM tiles themselves (no
 * acceptable Referer / User-Agent from an HTML-string page: blocked or failed tiles); the gateway asks OSM the way its
 * tile usage policy wants (operations.osmfoundation.org/policies/tiles):
 * - an identifying User-Agent (app name + contact, MAP_TILE_USER_AGENT / MAP_TILE_CONTACT) and a Referer
 *   (MAP_TILE_REFERER), one keep-alive connection pool;
 * - caching: tiles are kept at least 7 days (longer when OSM's Cache-Control / Expires says so), in memory (LRU) and
 *   on disk (MAP_TILE_CACHE_DIR, a gateway volume, capped at MAP_TILE_CACHE_MAX_MB, oldest-used files removed first),
 *   and served with Cache-Control so phones cache them too; concurrent requests for one tile share one upstream call;
 * - an upstream failure answers 502 and is never cached (an expired copy, if any, is served instead: better a slightly
 *   old map than none).
 * No authentication (map images load without the user's token), its own generous per-IP limit (MAP_TILE_RATE_LIMIT_MAX,
 * default 600 / min) instead of the API's anonymous limit. Nothing about the client is logged here (the access log
 * policy is unchanged).
 */

export const MAX_TILE_ZOOM = 19;
export const MIN_TILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TILE_BYTES = 1024 * 1024;

export type TileKey = { z: number; x: number; y: number };
export type Tile = { body: Buffer; contentType: string; expiresAt: number };
export type UpstreamAnswer = { status: number; body: Buffer; contentType: string | null; cacheControl: string | null; expires: string | null };
export type TileFetcher = (key: TileKey) => Promise<UpstreamAnswer>;

export class TileUpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TileUpstreamError";
  }
}

/** z 0–19, x and y 0 .. 2^z - 1, plain decimal digits only; null for anything else. */
export const parseTileKey = (z: unknown, x: unknown, y: unknown): TileKey | null => {
  const values = [z, x, y];
  if (!values.every((value) => typeof value === "string" && /^\d{1,7}$/.test(value))) return null;
  const [zoom, column, row] = values.map(Number);
  if (zoom > MAX_TILE_ZOOM) return null;
  const size = 2 ** zoom;
  return column < size && row < size ? { z: zoom, x: column, y: row } : null;
};

/** How long OSM lets the tile be cached, never less than MIN_TILE_TTL_MS. */
export const tileTtlMs = (cacheControl: string | null, expires: string | null, now: number): number => {
  const maxAge = cacheControl ? /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl)?.[1] : undefined;
  const fromMaxAge = maxAge !== undefined ? Number(maxAge) * 1000 : 0;
  const expiresAt = expires ? Date.parse(expires) : Number.NaN;
  const fromExpires = Number.isFinite(expiresAt) ? expiresAt - now : 0;
  return Math.max(MIN_TILE_TTL_MS, fromMaxAge, fromExpires);
};

export type TileConfig = { userAgent: string; referer: string; timeoutMs: number };

const DEFAULT_CONTACT = "https://github.com/Vincent-Nguyen2005/SmartKitchen";
export const tileConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): TileConfig => {
  const contact = env.MAP_TILE_CONTACT?.trim() || DEFAULT_CONTACT;
  return {
    userAgent: env.MAP_TILE_USER_AGENT?.trim() || `SmartKitchen/1.0 (family meal-planning app; +${contact})`,
    referer: env.MAP_TILE_REFERER?.trim() || contact,
    timeoutMs: 10_000,
  };
};

/** One keep-alive pool for every tile request to OSM. */
const tileAgent = new https.Agent({ keepAlive: true, maxSockets: 8, timeout: 15_000 });

/** GET https://tile.openstreetmap.org/{z}/{x}/{y}.png with the identifying headers. */
export const osmTileFetcher = (config: TileConfig = tileConfigFromEnv()): TileFetcher => ({ z, x, y }) => new Promise((resolve, reject) => {
  const request = https.get({
    host: "tile.openstreetmap.org",
    path: `/${z}/${x}/${y}.png`,
    agent: tileAgent,
    headers: { "User-Agent": config.userAgent, Referer: config.referer, Accept: "image/png" },
    timeout: config.timeoutMs,
  }, (response) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_TILE_BYTES) { request.destroy(new TileUpstreamError("tile too large")); return; }
      chunks.push(chunk);
    });
    response.on("end", () => resolve({
      status: response.statusCode ?? 0,
      body: Buffer.concat(chunks),
      contentType: response.headers["content-type"] ?? null,
      cacheControl: response.headers["cache-control"] ?? null,
      expires: (response.headers.expires as string | undefined) ?? null,
    }));
    response.on("error", reject);
  });
  request.on("timeout", () => request.destroy(new TileUpstreamError("tile request timed out")));
  request.on("error", reject);
});

type DiskEntry = { size: number; usedAt: number };

/** In-memory LRU + optional disk cache + request coalescing in front of a TileFetcher. */
export const createTileStore = (options: {
  fetcher: TileFetcher;
  dir?: string | null;
  memoryItems?: number;
  maxDiskBytes?: number;
  now?: () => number;
}) => {
  const now = options.now ?? Date.now;
  const memory = new LRUCache<string, Tile>({ max: options.memoryItems ?? 2000 });
  const inflight = new Map<string, Promise<{ tile: Tile; source: "MISS" | "STALE" }>>();
  const dir = options.dir ?? null;
  const maxDiskBytes = options.maxDiskBytes ?? 512 * 1024 * 1024;
  const disk = new Map<string, DiskEntry>();
  let diskBytes = 0;
  let diskReady: Promise<void> | null = null;
  const stats = { memoryHits: 0, diskHits: 0, misses: 0, coalesced: 0, upstreamErrors: 0, stale: 0 };

  const keyOf = ({ z, x, y }: TileKey) => `${z}-${x}-${y}`;
  const fileOf = (key: string) => path.join(dir as string, `${key}.png`);
  const metaOf = (key: string) => path.join(dir as string, `${key}.json`);

  /** Disk index (sizes and last use) from the files already there, once. */
  const prepareDisk = () => {
    if (!dir) return Promise.resolve();
    diskReady ??= (async () => {
      await mkdir(dir, { recursive: true });
      for (const name of await readdir(dir)) {
        if (!name.endsWith(".png")) continue;
        const info = await stat(path.join(dir, name)).catch(() => null);
        if (!info) continue;
        disk.set(name.slice(0, -4), { size: info.size, usedAt: info.mtimeMs });
        diskBytes += info.size;
      }
    })().catch(() => undefined);
    return diskReady;
  };

  const readDisk = async (key: string): Promise<Tile | null> => {
    if (!dir || !disk.has(key)) return null;
    try {
      const [body, meta] = await Promise.all([readFile(fileOf(key)), readFile(metaOf(key), "utf8")]);
      const parsed = JSON.parse(meta) as { contentType?: unknown; expiresAt?: unknown };
      if (typeof parsed.expiresAt !== "number" || typeof parsed.contentType !== "string") return null;
      disk.set(key, { size: body.length, usedAt: now() });
      return { body, contentType: parsed.contentType, expiresAt: parsed.expiresAt };
    } catch {
      return null;
    }
  };

  const evict = async () => {
    if (diskBytes <= maxDiskBytes) return;
    const target = maxDiskBytes * 0.9;
    for (const [key, entry] of [...disk.entries()].sort((left, right) => left[1].usedAt - right[1].usedAt)) {
      if (diskBytes <= target) break;
      disk.delete(key);
      diskBytes -= entry.size;
      await Promise.all([unlink(fileOf(key)).catch(() => undefined), unlink(metaOf(key)).catch(() => undefined)]);
    }
  };

  const writeDisk = async (key: string, tile: Tile) => {
    if (!dir) return;
    try {
      // Write to temporary names, then rename: a reader never sees half a tile.
      const temp = `${fileOf(key)}.${process.pid}.tmp`;
      await writeFile(temp, tile.body);
      await writeFile(metaOf(key), JSON.stringify({ contentType: tile.contentType, expiresAt: tile.expiresAt }));
      await rename(temp, fileOf(key));
      const previous = disk.get(key);
      diskBytes += tile.body.length - (previous?.size ?? 0);
      disk.set(key, { size: tile.body.length, usedAt: now() });
      await evict();
    } catch {
      // The disk cache is an optimisation: a full or read-only disk never fails the request.
    }
  };

  const fetchFresh = async (key: string, tileKey: TileKey, stale: Tile | null): Promise<{ tile: Tile; source: "MISS" | "STALE" }> => {
    try {
      const answer = await options.fetcher(tileKey);
      if (answer.status !== 200 || !answer.contentType?.startsWith("image/") || answer.body.length === 0) {
        throw new TileUpstreamError(`upstream answered ${answer.status} ${answer.contentType ?? ""}`.trim());
      }
      const tile = { body: answer.body, contentType: answer.contentType, expiresAt: now() + tileTtlMs(answer.cacheControl, answer.expires, now()) };
      memory.set(key, tile);
      await writeDisk(key, tile);
      return { tile, source: "MISS" };
    } catch (error) {
      stats.upstreamErrors += 1;
      if (stale) { stats.stale += 1; return { tile: stale, source: "STALE" }; }
      throw error instanceof TileUpstreamError ? error : new TileUpstreamError(error instanceof Error ? error.message : String(error));
    }
  };

  /** The tile and where it came from: HIT (memory / disk, fresh), MISS (fetched), STALE (expired copy, upstream down). */
  const get = async (tileKey: TileKey): Promise<{ tile: Tile; source: "HIT" | "MISS" | "STALE" }> => {
    const key = keyOf(tileKey);
    const cached = memory.get(key);
    if (cached && cached.expiresAt > now()) { stats.memoryHits += 1; return { tile: cached, source: "HIT" }; }
    const running = inflight.get(key);
    if (running) { stats.coalesced += 1; return running; }
    const work = (async () => {
      await prepareDisk();
      const fromDisk = await readDisk(key);
      if (fromDisk && fromDisk.expiresAt > now()) {
        stats.diskHits += 1;
        memory.set(key, fromDisk);
        return { tile: fromDisk, source: "HIT" as const };
      }
      stats.misses += 1;
      return fetchFresh(key, tileKey, cached ?? fromDisk);
    })() as Promise<{ tile: Tile; source: "MISS" | "STALE" }>;
    inflight.set(key, work);
    try {
      return await work;
    } finally {
      inflight.delete(key);
    }
  };

  return { get, stats, diskBytes: () => diskBytes };
};
export type TileStore = ReturnType<typeof createTileStore>;

/** The process-wide store from the environment (created on first use). */
let defaultStore: TileStore | null = null;
export const defaultTileStore = (env: NodeJS.ProcessEnv = process.env): TileStore => {
  defaultStore ??= createTileStore({
    fetcher: osmTileFetcher(tileConfigFromEnv(env)),
    dir: env.MAP_TILE_CACHE_DIR?.trim() || null,
    maxDiskBytes: Math.max(16, Number(env.MAP_TILE_CACHE_MAX_MB) || 512) * 1024 * 1024,
  });
  return defaultStore;
};

/** GET /:z/:x/:y.png, mounted at /api/map-tiles before the API's rate limit and authentication. */
export const createMapTileRouter = (store: TileStore, options: { rateLimitMax?: number; windowMs?: number; now?: () => number } = {}) => {
  const now = options.now ?? Date.now;
  const router = Router();
  router.use(rateLimit({
    windowMs: options.windowMs ?? 60_000,
    limit: options.rateLimitMax ?? 600,
    keyGenerator: (request: Request) => `tiles:${request.ip ?? "unknown"}`,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (_request: Request, response: Response) => { response.status(429).json({ error: "RATE_LIMITED" }); },
  }));
  router.get("/:z/:x/:y.png", async (request: Request, response: Response) => {
    const key = parseTileKey(request.params.z, request.params.x, request.params.y);
    if (!key) { response.status(400).json({ error: "INVALID_TILE", message: "z must be 0-19 and x, y within 0..2^z-1" }); return; }
    try {
      const { tile, source } = await store.get(key);
      const maxAge = Math.max(60, Math.floor((tile.expiresAt - now()) / 1000));
      response.setHeader("Content-Type", tile.contentType);
      response.setHeader("Cache-Control", `public, max-age=${source === "STALE" ? 300 : maxAge}`);
      response.setHeader("X-Cache", source);
      // Public images: any page may draw them (the web app's map runs in a sandboxed iframe).
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.end(tile.body);
    } catch {
      response.status(502).json({ error: "TILE_UPSTREAM", message: "Map tile server unavailable" });
    }
  });
  router.use((_request: Request, response: Response) => { response.status(400).json({ error: "INVALID_TILE", message: "Use /api/map-tiles/{z}/{x}/{y}.png" }); });
  return router;
};
