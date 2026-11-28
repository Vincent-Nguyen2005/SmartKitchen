/**
 * Server-side geocoding for delivery addresses typed without a map pin (checkout, and the backfill data fix):
 * OpenStreetMap Nominatim, Vietnam only (countrycodes=vn, Vietnamese names), one request at a time with at least
 * NOMINATIM_MIN_INTERVAL_MS between requests (Nominatim's usage policy: max 1 request per second, an identifying
 * User-Agent, no bulk use). A generic client name is sent, never user or contact data. Failure is not an error for
 * the caller: it just gets null and the order keeps no coordinates (the shipper map then says so).
 */
export const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
export const GEOCODER_USER_AGENT = "SmartKitchen/1.0 (shopping-list-service delivery geocoding)";
export const NOMINATIM_MIN_INTERVAL_MS = 1100;
const TIMEOUT_MS = 6000;

export type GeoPoint = { latitude: number; longitude: number };

/** Roughly Vietnam (mainland and islands): a result outside it is not used. */
export const insideVietnam = (point: GeoPoint): boolean => point.latitude >= 8 && point.latitude <= 23.5 && point.longitude >= 102 && point.longitude <= 117.5;

/** The search URL for an address (pure). */
export const nominatimSearchUrl = (address: string): string =>
  `${NOMINATIM_SEARCH_URL}?format=jsonv2&limit=1&countrycodes=vn&accept-language=vi&q=${encodeURIComponent(address.trim().slice(0, 300))}`;

/** The first result as a point inside Vietnam (pure); null when there is none. */
export function parseNominatim(body: unknown): GeoPoint | null {
  const first = Array.isArray(body) ? (body[0] as { lat?: unknown; lon?: unknown } | undefined) : undefined;
  const latitude = Number(first?.lat);
  const longitude = Number(first?.lon);
  if (!first || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const point = { latitude: Math.round(latitude * 1e6) / 1e6, longitude: Math.round(longitude * 1e6) / 1e6 };
  return insideVietnam(point) ? point : null;
}

/** Serializes requests with the minimum interval (shared by checkout and the data fix in one process). */
let queue: Promise<unknown> = Promise.resolve();
let lastAt = 0;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function geocodeAddress(address: string, fetcher: typeof fetch = fetch, minIntervalMs = NOMINATIM_MIN_INTERVAL_MS): Promise<GeoPoint | null> {
  const run = async (): Promise<GeoPoint | null> => {
    if (!address.trim()) return null;
    const delay = lastAt + minIntervalMs - Date.now();
    if (delay > 0) await wait(delay);
    lastAt = Date.now();
    try {
      const response = await fetcher(nominatimSearchUrl(address), { headers: { "User-Agent": GEOCODER_USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) return null;
      return parseNominatim(await response.json());
    } catch {
      return null;
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
