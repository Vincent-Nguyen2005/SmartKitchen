/**
 * Server-side geocoding for delivery addresses typed without a map pin (checkout, and the backfill data fix):
 * OpenStreetMap Nominatim, Vietnam only (countrycodes=vn, Vietnamese names), one request at a time with at least
 * NOMINATIM_MIN_INTERVAL_MS between requests (Nominatim's usage policy: max 1 request per second, an identifying
 * User-Agent, no bulk use). A generic client name is sent, never user or contact data. Failure is not an error for
 * the caller: it just gets null and the order keeps no coordinates (the shipper map then says so).
 *
 * Fallback (QA 2026-11): a full address Nominatim does not know (house number, alley, small street, ward) is retried
 * with progressively shorter forms (addressFallbacks): without house number / alley, then without the ward, then the
 * place name with district and city, then district and city. It stops at district level (never city only) and at the
 * first form that finds a point: the most specific hit is the one stored. Every try goes through the same rate-limited
 * queue; an HTTP / network error stops the chain (no hammering a failing service).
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

type SearchOutcome = { point: GeoPoint } | "none" | "error";

function searchOnce(query: string, fetcher: typeof fetch, minIntervalMs: number): Promise<SearchOutcome> {
  const run = async (): Promise<SearchOutcome> => {
    const delay = lastAt + minIntervalMs - Date.now();
    if (delay > 0) await wait(delay);
    lastAt = Date.now();
    try {
      const response = await fetcher(nominatimSearchUrl(query), { headers: { "User-Agent": GEOCODER_USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) return "error";
      const point = parseNominatim(await response.json());
      return point ? { point } : "none";
    } catch {
      return "error";
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

const WARD = /^(phường|phuong|p\.|p\s*\d|xã|thị trấn|thi tran|tt\.)/i;
const DISTRICT = /^(quận|quan\s|q\.|q\s*\d|huyện|huyen\s|h\.|thị xã|thi xa|tx\.|thành phố thủ đức|tp\.?\s*thủ đức)/i;
/** Leading house number ("12", "12/3A", "Số 5", "K12/4") or alley ("Hẻm 45", "Ngõ 3", "Ngách 2", "Kiệt 7"). */
const HOUSE_OR_ALLEY = /^((số|so)\s*\d[\w/.-]*|k?\d[\w/.-]*|(hẻm|hem|hxh|ngõ|ngo|ngách|ngach|kiệt|kiet)\s*\d*[\w/.-]*)\s*[,.-]?\s*/i;

const stripHouse = (part: string): string => {
  let current = part.trim();
  for (let guard = 0; guard < 4; guard += 1) {
    const next = current.replace(HOUSE_OR_ALLEY, "").trim();
    if (next === current) break;
    current = next;
  }
  return current;
};

/**
 * The forms to try for an address, most specific first (pure; duplicates removed), e.g.
 * "Chợ X, Đường Y, Phường Z, Quận 1, TP. HCM" → itself, "Chợ X, Đường Y, Quận 1, TP. HCM", "Chợ X, Quận 1, TP. HCM",
 * "Quận 1, TP. HCM". Without a recognisable district the chain ends before dropping the street (no city-only search).
 */
export function addressFallbacks(address: string): string[] {
  const parts = address.split(",").map((part) => part.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (parts.length === 0) return [];
  const forms: string[][] = [parts];
  const noHouse = parts.map((part, index) => (index < parts.length - 1 ? stripHouse(part) : part)).filter(Boolean);
  forms.push(noHouse);
  const noWard = noHouse.filter((part, index) => index === noHouse.length - 1 || !WARD.test(part));
  forms.push(noWard);
  const districtIndex = noWard.findIndex((part, index) => index < noWard.length - 1 && DISTRICT.test(part));
  if (districtIndex > 0) {
    const area = noWard.slice(districtIndex);
    forms.push([noWard[0], ...area]);
    forms.push(area);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const form of forms) {
    if (form.length === 0) continue;
    const text = form.join(", ");
    if (seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    result.push(text);
  }
  return result;
}

/** The best point for an address and the form that found it (index into addressFallbacks), or null. */
export async function geocodeAddressDetailed(address: string, fetcher: typeof fetch = fetch, minIntervalMs = NOMINATIM_MIN_INTERVAL_MS): Promise<{ point: GeoPoint; form: number } | null> {
  const forms = addressFallbacks(address);
  for (let form = 0; form < forms.length; form += 1) {
    const outcome = await searchOnce(forms[form], fetcher, minIntervalMs);
    if (outcome === "error") return null;
    if (outcome !== "none") return { point: outcome.point, form };
  }
  return null;
}

export async function geocodeAddress(address: string, fetcher: typeof fetch = fetch, minIntervalMs = NOMINATIM_MIN_INTERVAL_MS): Promise<GeoPoint | null> {
  return (await geocodeAddressDetailed(address, fetcher, minIntervalMs))?.point ?? null;
}
