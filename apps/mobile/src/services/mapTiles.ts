/**
 * One tile configuration and page skeleton for every Leaflet map in the app (MapFrame pages: the checkout map picker,
 * the small map in a shipper order, the shipper route map and the shipper "Bản đồ"). Pure (no React Native), so the
 * page builders stay testable under node.
 *
 * Tiles: OpenStreetMap's standard tile server. Its usage policy (operations.osmfoundation.org/policies/tiles) asks
 * every app to identify itself: browser-based maps through a valid HTTP Referer, plus visible attribution. A tile
 * request without a Referer is answered with an "Access blocked / 403" tile (checked 2026-11: the same tile request
 * from an Android WebView user agent returned the blocked image without a Referer and the real tile with one). The
 * phone WebView used to load these pages from an HTML string with no base URL, so no Referer was sent: blank / blocked
 * tiles while the route line and pins (drawn locally) still showed. MapFrame now gives the page the app's gateway
 * origin as base URL (mapPageBaseUrl), and every page sends only that origin (strict-origin-when-cross-origin), never
 * a path. On web the iframe's srcdoc page already sends the app's origin.
 * CARTO's free basemaps were considered and rejected: their tiles now answer "API key required" without a key.
 */
export const MAP_TILES = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  maxZoom: 19,
  /** Shown on every map (Leaflet's attribution control), as the OSM licence requires. */
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  /** Only the origin goes to the tile server, never a path. */
  referrerPolicy: "strict-origin-when-cross-origin",
} as const;

export const TILE_ERROR_TEXT = "Không tải được bản đồ nền";
/** Prefix of the page's tile statistics message ("tiles:<loaded>:<errors>"), never handed to the screens. */
export const TILE_MESSAGE_PREFIX = "tiles:";

/**
 * The notice over the map: shown when tiles failed and none loaded (offline, blocked), so the user sees why the
 * background is grey; the route and pins keep working. Partial failures (a few tiles) show nothing.
 */
export const tileNotice = (loaded: number, errors: number): string | null => (errors > 0 && loaded === 0 ? TILE_ERROR_TEXT : null);

/** "tiles:12:0" → { loaded: 12, errors: 0 }; null for any other message (pins, coordinates). */
export const parseTileMessage = (data: unknown): { loaded: number; errors: number } | null => {
  if (typeof data !== "string") return null;
  const match = /^tiles:(\d{1,6}):(\d{1,6})$/.exec(data);
  return match ? { loaded: Number(match[1]), errors: Number(match[2]) } : null;
};

/**
 * Base URL the phone WebView loads a map page with, so tile requests carry a Referer naming this app: the gateway's
 * origin (the ngrok / tunnel domain, or the local gateway in development). Null when it is not an http(s) URL.
 */
export const mapPageBaseUrl = (gatewayBaseUrl: string): string | null => {
  try {
    const url = new URL(gatewayBaseUrl);
    return url.protocol === "https:" || url.protocol === "http:" ? `${url.origin}/` : null;
  } catch {
    return null;
  }
};

/**
 * Start of a map page: head (viewport, referrer policy, Leaflet), the map and the hidden tile notice, then an open
 * <script> with `map` NOT yet created. The caller writes its own script and ends with mapPageEnd().
 */
export const mapPageStart = (): string => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="referrer" content="${MAP_TILES.referrerPolicy}">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{height:100%;margin:0}
#tile-notice{display:none;position:absolute;z-index:1000;top:8px;left:50%;transform:translateX(-50%);max-width:80%;padding:6px 10px;border-radius:8px;background:rgba(23,33,31,.82);color:#fff;font:13px/1.3 sans-serif;text-align:center;pointer-events:none}</style></head>
<body><div id="map"></div><div id="tile-notice" role="status">${TILE_ERROR_TEXT}</div><script>
`;

/**
 * Adds the shared tile layer to `map` and watches it: the notice follows tileNotice (errors and no loaded tile), and
 * "tiles:<loaded>:<errors>" is posted to the app 1.5 s after the last change (phones: ReactNativeWebView; web: the
 * parent window), so tile failures are visible in the app's logs instead of a silent grey map.
 */
export const tileLayerScript = (): string => `var tileStats = { loaded: 0, errors: 0 }, tileTimer = null;
var tiles = L.tileLayer('${MAP_TILES.url}', { maxZoom: ${MAP_TILES.maxZoom}, attribution: '${MAP_TILES.attribution}', referrerPolicy: '${MAP_TILES.referrerPolicy}' }).addTo(map);
function tilePost(text) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text); else if (window.parent && window.parent !== window) window.parent.postMessage(text, '*'); }
function tileChanged() {
  document.getElementById('tile-notice').style.display = tileStats.errors > 0 && tileStats.loaded === 0 ? 'block' : 'none';
  if (tileTimer) clearTimeout(tileTimer);
  tileTimer = setTimeout(function () { tilePost('${TILE_MESSAGE_PREFIX}' + tileStats.loaded + ':' + tileStats.errors); }, 1500);
}
tiles.on('tileload', function () { tileStats.loaded++; tileChanged(); });
tiles.on('tileerror', function () { tileStats.errors++; tileChanged(); });
`;

export const mapPageEnd = (): string => `</script></body></html>`;
