/**
 * Đi chợ delivery orders: pure helpers (no React Native), covered by orders.test.ts.
 * Status chips, phone check, Vietnamese address from reverse geocoding, times in Vietnam, and the Leaflet page used by
 * the map picker (OpenStreetMap tiles in a WebView, no API key).
 */
import type { OrderStatus } from "./shoppingApi";
import { mapPageEnd, mapPageStart, tileLayerScript } from "../../services/mapTiles";

export type StatusTone = "warning" | "primary" | "success" | "muted" | "danger";
export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: StatusTone }> = {
  PENDING: { label: "Đã đặt", tone: "warning" },
  SHIPPING: { label: "Đang giao", tone: "primary" },
  DELIVERED: { label: "Đã giao", tone: "success" },
  CANCELLED: { label: "Đã hủy", tone: "muted" },
  FAILED: { label: "Không giao được", tone: "danger" },
};

/** Only an order still waiting for a shipper can be cancelled by the family. */
export const canCancel = (status: OrderStatus): boolean => status === "PENDING";

/** Same rule as the server: 0xxxxxxxxx or +84xxxxxxxxx (spaces, dots, dashes ignored). */
export const normalizePhone = (value: string): string => value.replace(/[\s.-]/g, "");
export const isValidVnPhone = (value: string): boolean => /^(?:\+84|84|0)(?:3|5|7|8|9|2\d)\d{8}$/.test(normalizePhone(value));

/** What the checkout form needs before "Đặt hàng"; null when everything is fine. */
export const deliveryProblem = (input: { address: string; receiverName: string; receiverPhone: string }): string | null => {
  if (input.address.trim().length < 5) return "Nhập địa chỉ giao hàng";
  if (!input.receiverName.trim()) return "Nhập tên người nhận";
  if (!isValidVnPhone(input.receiverPhone)) return "Số điện thoại không hợp lệ";
  return null;
};

/** expo-location's reverseGeocodeAsync result (the fields used here). */
export type GeocodedAddress = {
  name?: string | null; streetNumber?: string | null; street?: string | null; district?: string | null;
  subregion?: string | null; city?: string | null; region?: string | null; formattedAddress?: string | null;
};
/**
 * "12 Lê Lợi, Bến Nghé, Quận 1, Hồ Chí Minh": the device's own formatted address when it has one (Android), else the
 * parts joined without repeats.
 */
export const addressText = (place: GeocodedAddress | null | undefined): string => {
  if (!place) return "";
  if (place.formattedAddress?.trim()) return place.formattedAddress.trim().replace(/,\s*(Việt Nam|Vietnam)$/i, "");
  const street = [place.streetNumber, place.street].filter(Boolean).join(" ").trim();
  const parts = [street || place.name, place.district, place.subregion, place.city, place.region]
    .map((part) => part?.trim()).filter((part): part is string => Boolean(part));
  return parts.filter((part, index) => parts.indexOf(part) === index).join(", ");
};

const VN_OFFSET_MS = 7 * 3_600_000;
const pad = (value: number): string => String(value).padStart(2, "0");
/** "26/11 · 18:05" (Vietnam time). */
export const orderTime = (iso: string): string => {
  const shifted = new Date(new Date(iso).getTime() + VN_OFFSET_MS);
  return `${pad(shifted.getUTCDate())}/${pad(shifted.getUTCMonth() + 1)} · ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
};

/** Hồ Chí Minh City centre: the map's start when there is no location yet. */
export const DEFAULT_CENTER = { latitude: 10.7769, longitude: 106.7009 };

/**
 * The map picker's page: Leaflet + OpenStreetMap tiles, a draggable pin; tapping the map moves the pin. It posts
 * {"latitude","longitude"} to the app after every move (phones: window.ReactNativeWebView; web: the parent window of
 * the iframe) and accepts the same JSON to move the pin ("Dùng vị trí hiện tại"). Coordinates are numbers only (no
 * text is injected).
 */
export const mapPickerHtml = (center: { latitude: number; longitude: number }): string => {
  const lat = Number(center.latitude).toFixed(6);
  const lng = Number(center.longitude).toFixed(6);
  return `${mapPageStart()}var map = L.map('map', { zoomControl: true }).setView([${lat}, ${lng}], 17);
${tileLayerScript()}var pin = L.marker([${lat}, ${lng}], { draggable: true }).addTo(map);
function post(text) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text); else if (window.parent && window.parent !== window) window.parent.postMessage(text, '*'); }
function send() { var p = pin.getLatLng(); post(JSON.stringify({ latitude: p.lat, longitude: p.lng })); }
pin.on('dragend', send);
map.on('click', function (e) { pin.setLatLng(e.latlng); send(); });
function moveTo(lat, lng) { pin.setLatLng([lat, lng]); map.setView([lat, lng], 17); send(); }
document.addEventListener('message', function (e) { try { var d = JSON.parse(e.data); moveTo(d.latitude, d.longitude); } catch (x) {} });
window.addEventListener('message', function (e) { try { var d = JSON.parse(e.data); moveTo(d.latitude, d.longitude); } catch (x) {} });
${mapPageEnd()}`;
};

/** Parses a message from the map page; null for anything that is not a coordinate pair. */
export const parsePinMessage = (data: string): { latitude: number; longitude: number } | null => {
  try {
    const value = JSON.parse(data) as { latitude?: unknown; longitude?: unknown };
    const latitude = Number(value.latitude);
    const longitude = Number(value.longitude);
    return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
  } catch {
    return null;
  }
};

/**
 * Web: a message event from the picker iframe → the pin, only when it comes from that iframe (event.source) and is a
 * coordinate pair; anything else (other frames, extensions, bad data) is ignored.
 */
export const pinFromFrameEvent = (event: { source: unknown; data: unknown }, frameWindow: unknown): { latitude: number; longitude: number } | null =>
  frameWindow && event.source === frameWindow && typeof event.data === "string" ? parsePinMessage(event.data) : null;

/**
 * Web reverse geocoding (expo-location's reverseGeocodeAsync is not available in browsers): OpenStreetMap Nominatim,
 * Vietnamese names. Called only after the pin stops moving (at most about once a second, per Nominatim's policy).
 */
export const nominatimUrl = (point: { latitude: number; longitude: number }): string =>
  `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${point.latitude.toFixed(6)}&lon=${point.longitude.toFixed(6)}&accept-language=vi&zoom=18&addressdetails=1`;

/** Nominatim answer → "12 Lê Lợi, Bến Nghé, Quận 1, Hồ Chí Minh" (house number + road, ward, district, city). */
export const addressFromNominatim = (body: unknown): string => {
  const value = body as { address?: Record<string, unknown>; display_name?: unknown } | null;
  const address = value?.address ?? {};
  const text = (key: string) => (typeof address[key] === "string" ? (address[key] as string).trim() : "");
  const street = [text("house_number"), text("road")].filter(Boolean).join(" ");
  const parts = [street || text("amenity") || text("building"), text("quarter") || text("suburb") || text("neighbourhood"), text("city_district") || text("county"), text("city") || text("town") || text("state")]
    .filter(Boolean);
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  if (unique.length > 0) return unique.join(", ");
  return typeof value?.display_name === "string" ? value.display_name.replace(/,\s*(Việt Nam|Vietnam)$/i, "").trim() : "";
};

/**
 * Checkout pin vs typed address (pure). A pin (map picker, "Dùng vị trí hiện tại", or the last delivery) belongs to
 * the address it came with. Editing the address text afterwards clears the pin and shows ADDRESS_CHANGED_HINT, so a
 * new address is never sent with an old position; "Đặt hàng" without a pin lets the server look the address up.
 * Picking a pin again fills both.
 */
export type CheckoutPin = { point: { latitude: number; longitude: number } | null; pinnedAddress: string | null; addressChanged: boolean };
export const NO_PIN: CheckoutPin = { point: null, pinnedAddress: null, addressChanged: false };
export const ADDRESS_CHANGED_HINT = "Địa chỉ đã đổi — chọn lại trên bản đồ hoặc để hệ thống tự tìm vị trí";
/** A new pin with the address it goes with. */
export const pinWithAddress = (point: { latitude: number; longitude: number }, address: string): CheckoutPin => ({ point, pinnedAddress: address, addressChanged: false });
/** The address text changed: a pin for another text is dropped (with the hint); without a pin nothing changes. */
export const pinAfterTyping = (pin: CheckoutPin, text: string): CheckoutPin =>
  pin.point && text.trim() !== (pin.pinnedAddress ?? "").trim() ? { point: null, pinnedAddress: null, addressChanged: true } : pin;

// Đơn hàng list ----------------------------------------------------------------------------------------------------
// The server (shopping-list-service order-list.ts) already orders the list and leaves out finished orders 7 Vietnam
// days after their final status and those this user hid; the same order is applied here so a local change (a cancel,
// a hide) never reshuffles the list differently.

/** Finished orders: the only ones that can be selected and hidden ("Ẩn"). */
export const FINISHED_ORDER_STATUSES: readonly OrderStatus[] = ["DELIVERED", "CANCELLED", "FAILED"];
export const canHideOrder = (status: OrderStatus): boolean => FINISHED_ORDER_STATUSES.includes(status);
/** Days a finished order stays in the list (same constant as the server). */
export const ORDER_LIST_VISIBLE_DAYS = 7;
export const ORDERS_FOOTER_TEXT = `Đơn cũ hơn ${ORDER_LIST_VISIBLE_DAYS} ngày xem trong Chi tiêu`;
export const hideConfirmTitle = (count: number): string => `Ẩn ${count} đơn khỏi danh sách?`;

const orderGroup = (status: OrderStatus): number => (status === "PENDING" ? 0 : status === "SHIPPING" ? 1 : 2);
/** "Đã đặt" first, then "Đang giao", then finished; newest first within each group. */
export const sortOrders = <T extends { status: OrderStatus; purchasedAt: string }>(orders: readonly T[]): T[] =>
  [...orders].sort((left, right) => orderGroup(left.status) - orderGroup(right.status) || Date.parse(right.purchasedAt) - Date.parse(left.purchasedAt));

/** The selected ids that may really be hidden (finished orders still in the list). */
export const hideableSelection = (ids: readonly string[], orders: ReadonlyArray<{ id: string; status: OrderStatus }>): string[] =>
  ids.filter((id) => orders.some((order) => order.id === id && canHideOrder(order.status)));
