/**
 * One tile configuration and page skeleton for every Leaflet map in the app (MapFrame pages: the checkout map picker,
 * the small map in a shipper order, the shipper route map and the shipper "Bản đồ"). Pure (no React Native), so the
 * page builders stay testable under node.
 *
 * Tiles come through our gateway's tile proxy, GET <API base>/api/map-tiles/{z}/{x}/{y}.png, on phones and on web.
 * Loading tile.openstreetmap.org directly from the phone WebView failed even with a Referer (every map showed
 * "Không tải được bản đồ nền" on a real Android phone): the gateway now asks OSM with an identifying User-Agent and
 * Referer, as OSM's tile usage policy wants, caches tiles (>= 7 days, memory + disk) and serves them with
 * Cache-Control. The OSM attribution stays visible on every map.
 *
 * The page builders emit placeholders (TILE_URL_TOKEN, TILE_DIAG_TOKEN); MapFrame fills them with finalizeMapPage
 * (it knows the API base URL and whether this is a development build).
 */
export const MAP_TILES = {
  /** Tile path on the gateway, appended to the API base URL. */
  proxyPath: "/api/map-tiles/{z}/{x}/{y}.png",
  maxZoom: 19,
  /** Shown on every map (Leaflet's attribution control), as the OSM licence requires. */
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  /** Only the origin goes along with tile requests, never a path. */
  referrerPolicy: "strict-origin-when-cross-origin",
} as const;

export const TILE_ERROR_TEXT = "Không tải được bản đồ nền";
/** Prefix of the page's tile statistics message ("tiles:<loaded>:<errors>"), never handed to the screens. */
export const TILE_MESSAGE_PREFIX = "tiles:";
/** Prefix of the development-only diagnostic messages ("tilediag:…"), logged in Metro, never handed to the screens. */
export const TILE_DIAG_PREFIX = "tilediag:";
export const TILE_URL_TOKEN = "__SK_TILE_URL__";
export const TILE_DIAG_TOKEN = "__SK_TILE_DIAG__";

/** The Leaflet tile URL template on the gateway: "https://host/api/map-tiles/{z}/{x}/{y}.png". */
export const mapTileUrl = (apiBaseUrl: string): string => `${apiBaseUrl.replace(/\/+$/, "")}${MAP_TILES.proxyPath}`;

/**
 * The finished page: the tile URL from the API base, diagnostics on or off. Only these two placeholders are replaced
 * (the template contains no user text). The URL is escaped for the single-quoted JavaScript string it goes into.
 */
export const finalizeMapPage = (html: string, options: { apiBaseUrl: string; diagnostics: boolean }): string => {
  const url = mapTileUrl(options.apiBaseUrl).replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/</g, "\\x3c");
  return html.split(TILE_URL_TOKEN).join(url).split(TILE_DIAG_TOKEN).join(options.diagnostics ? "true" : "false");
};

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
export const isTileDiagnostic = (data: unknown): data is string => typeof data === "string" && data.startsWith(TILE_DIAG_PREFIX);

/**
 * Base URL the phone WebView loads a map page with (the gateway origin), so the page and its tiles share one origin.
 * Null when it is not an http(s) URL.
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
 * The phone WebView's User-Agent: not a browser one, so a free ngrok tunnel answers with the tile instead of its HTML
 * "browser warning" page (an <img> cannot send ngrok's skip header; checked 2026-11: browser UA → warning page, custom
 * UA → passed through).
 */
export const MAP_WEBVIEW_USER_AGENT = "SmartKitchenMap/1.0";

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
 * parent window).
 *
 * Development builds only (TILE_DIAG_TOKEN = true): the first failed tile and the first loaded tile are reported as
 * "tilediag:error|load …" with the tile URL, whether it was an error event or a loaded image (its pixel size), and a
 * re-fetch of that URL (HTTP status, content type, bytes): an OSM "Access blocked" tile is a loaded 256×256 image, a
 * refused or unreachable request is an error event. MapFrame logs these in Metro.
 */
export const tileLayerScript = (): string => `var tileStats = { loaded: 0, errors: 0 }, tileTimer = null, tileDiag = ${TILE_DIAG_TOKEN}, tileDiagSent = {};
var tiles = L.tileLayer('${TILE_URL_TOKEN}', { maxZoom: ${MAP_TILES.maxZoom}, attribution: '${MAP_TILES.attribution}', referrerPolicy: '${MAP_TILES.referrerPolicy}' }).addTo(map);
function tilePost(text) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text); else if (window.parent && window.parent !== window) window.parent.postMessage(text, '*'); }
function tileChanged() {
  document.getElementById('tile-notice').style.display = tileStats.errors > 0 && tileStats.loaded === 0 ? 'block' : 'none';
  if (tileTimer) clearTimeout(tileTimer);
  tileTimer = setTimeout(function () { tilePost('${TILE_MESSAGE_PREFIX}' + tileStats.loaded + ':' + tileStats.errors); }, 1500);
}
function tileDiagnose(kind, img) {
  if (!tileDiag || tileDiagSent[kind] || !img) return;
  tileDiagSent[kind] = true;
  var src = img.src || '', size = (img.naturalWidth || 0) + 'x' + (img.naturalHeight || 0);
  var head = '${TILE_DIAG_PREFIX}' + kind + ' event=' + (kind === 'error' ? 'error' : 'load') + ' image=' + size + ' url=' + src;
  if (!window.fetch) { tilePost(head + ' refetch=unavailable'); return; }
  fetch(src, { cache: 'no-store' }).then(function (r) {
    return r.blob().then(function (b) { tilePost(head + ' refetch=' + r.status + ' type=' + (r.headers.get('content-type') || '?') + ' bytes=' + b.size); });
  }).catch(function (e) { tilePost(head + ' refetch=failed ' + String(e && e.message || e)); });
}
tiles.on('tileload', function (e) { tileStats.loaded++; tileDiagnose('load', e && e.tile); tileChanged(); });
tiles.on('tileerror', function (e) { tileStats.errors++; tileDiagnose('error', e && e.tile); tileChanged(); });
`;

export const mapPageEnd = (): string => `</script></body></html>`;
