/**
 * Shipper app: API types and pure helpers (no React Native), covered by shipper.test.ts.
 */
import { formatVnd } from "../../services/format";
import { amountText } from "../shopping-cart/unitDisplay";
import { photoUploadErrorMessage } from "../inventory/photoUpload";
import { mapPageEnd, mapPageStart, tileLayerScript } from "../../services/mapTiles";

export type ShipperScope = "available" | "mine" | "history";
export type ShipperOrderLine = { name: string; quantity: number; unit: string; unitLabel: string | null; unitPrice: number | null; originalUnitPrice: number | null; lineTotal: number | null };
export type ShipperOrder = {
  id: string;
  status: "PENDING" | "SHIPPING" | "DELIVERED" | "CANCELLED" | "FAILED";
  orderedAt: string;
  shippingAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
  failReason: string | null;
  deliveryAddress: string | null;
  latitude: number | null;
  longitude: number | null;
  distanceKm: number | null;
  receiverName: string | null;
  receiverPhone: string | null;
  note: string | null;
  paymentMethod: "COD";
  /** What to collect: subtotal − discountAmount. */
  codAmount: number;
  /** Before the automatic checkout promotion; with promotionName / discountAmount for the "Khuyến mãi" row. */
  subtotal?: number;
  promotionName?: string | null;
  discountAmount?: number;
  itemCount: number;
  items: ShipperOrderLine[];
  /** I took the proof-of-delivery photo for this order (my own orders only). */
  hasDeliveryPhoto?: boolean;
  /** My photo (shipper route, AuthImage); null / absent when I have none. Customers never get photos. */
  deliveryPhoto?: { url: string; takenAt: string | null } | null;
};

export const SHIPPER_TABS: Array<{ value: ShipperScope; label: string }> = [
  { value: "available", label: "Đơn chờ" },
  { value: "mine", label: "Đang giao" },
  { value: "history", label: "Lịch sử" },
];

/** Top bar (shared TopTab look): the three lists, then "Hồ sơ" (opens the profile sheet, not a list). */
export type ShipperTopTab = ShipperScope | "profile";
export const SHIPPER_TOP_TABS: Array<{ key: ShipperTopTab; label: string }> = [...SHIPPER_TABS.map((tab) => ({ key: tab.value as ShipperTopTab, label: tab.label })), { key: "profile", label: "Hồ sơ" }];
/** A tap on the top bar: a list tab switches the list; "Hồ sơ" opens the sheet and keeps the list where it was. */
export const topTabPress = (current: ShipperScope, key: ShipperTopTab): { scope: ShipperScope; openProfile: boolean } =>
  key === "profile" ? { scope: current, openProfile: true } : { scope: key, openProfile: false };

/** Hồ sơ phone field (same rule as auth-service): "+84 901.234.567" → "0901234567"; null when not a VN mobile number. */
export const normalizeVnPhone = (value: string): string | null => {
  const compact = value.trim().replace(/[\s.-]/g, "");
  const local = compact.startsWith("+84") ? `0${compact.slice(3)}` : /^84\d{9}$/.test(compact) ? `0${compact.slice(2)}` : compact;
  return /^0(?:3|5|7|8|9|2\d)\d{8}$/.test(local) ? local : null;
};
/** Inline problem for the phone field; null when it can be saved. */
export const phoneProblem = (value: string): string | null => {
  if (!value.trim()) return "Nhập số điện thoại.";
  return normalizeVnPhone(value) ? null : "Số điện thoại không hợp lệ (ví dụ 0901 234 567).";
};
/** Server answer for a phone save → the inline message. */
export const phoneSaveErrorText = (error: unknown): string => {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  if (status === 409 || code === "PHONE_TAKEN") return "Số điện thoại đã được sử dụng";
  if (status === 400 || code === "INVALID_PHONE") return "Số điện thoại không hợp lệ (ví dụ 0901 234 567).";
  if (status === 403) return "Tài khoản này không đổi được số điện thoại.";
  return "Chưa lưu được số điện thoại. Thử lại nhé.";
};

/** "Không giao được" reasons; "Khác" needs a typed reason. */
export const FAIL_REASONS = ["Không liên lạc được", "Sai địa chỉ", "Khách từ chối nhận", "Khác"] as const;
export type FailReason = (typeof FAIL_REASONS)[number];
/** The reason sent to the server; null while "Khác" has no text. */
export const failReasonText = (reason: FailReason | null, other: string): string | null => {
  if (!reason) return null;
  if (reason !== "Khác") return reason;
  const text = other.trim();
  return text ? text.slice(0, 300) : null;
};

/** "Thu 675.000đ". */
export const codText = (amount: number): string => `Thu ${formatVnd(amount)}`;
/** "Xác nhận đã giao và thu 675.000đ?" */
export const deliverConfirmTitle = (amount: number): string => `Xác nhận đã giao và thu ${formatVnd(amount)}?`;
/** "850 m", "2,4 km"; null without a distance. */
export const distanceText = (km: number | null): string | null => {
  if (km === null || !Number.isFinite(km)) return null;
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return `${(Math.round(km * 10) / 10).toString().replace(".", ",")} km`;
};
/** The first part of the address for cards ("12 Lê Lợi, Bến Nghé"): at most two comma parts. */
export const shortAddress = (address: string | null): string => {
  if (!address?.trim()) return "Chưa có địa chỉ";
  return address.split(",").map((part) => part.trim()).filter(Boolean).slice(0, 2).join(", ");
};
/** "3 món". */
export const itemCountText = (count: number): string => `${count} món`;
/** "1,5 kg", "2 gói", "3 quả". */
export const lineQuantity = (line: Pick<ShipperOrderLine, "quantity" | "unit" | "unitLabel">): string => amountText(line.quantity, line.unit, line.unitLabel);

const VN_OFFSET_MS = 7 * 3_600_000;
const pad = (value: number): string => String(value).padStart(2, "0");
/** "18:05" today, else "26/11 · 18:05" (Vietnam time). */
export const placedText = (iso: string, now: Date = new Date()): string => {
  const at = new Date(new Date(iso).getTime() + VN_OFFSET_MS);
  const today = new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  const time = `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;
  return at.toISOString().slice(0, 10) === today ? time : `${pad(at.getUTCDate())}/${pad(at.getUTCMonth() + 1)} · ${time}`;
};

/** tel: link with the digits only. */
export const telUrl = (phone: string): string => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** "Nhắn tin": the prefilled SMS text. */
export const SMS_MESSAGE = "Shipper SmartKitchen đang giao đơn hàng của bạn.";
/** sms: link with the digits only and the prefilled text (iOS reads "&body=", Android "?body="). */
export const smsUrl = (phone: string, platform: string): string =>
  `sms:${phone.replace(/[^\d+]/g, "")}${platform === "ios" ? "&" : "?"}body=${encodeURIComponent(SMS_MESSAGE)}`;

/** One contact button: "Gọi" (tel:) or "Nhắn tin" (sms: with SMS_MESSAGE). */
export type ContactAction = { kind: "call" | "sms"; label: "Gọi" | "Nhắn tin"; accessibilityLabel: string; url: string; failure: string };
/**
 * The two contact buttons, the same in the order detail and on Đang giao cards (ContactButtons.tsx): "Gọi <tên>" and
 * "Nhắn tin cho <tên>" as accessibility labels. None without a phone number.
 */
export const contactActions = (order: Pick<ShipperOrder, "receiverName" | "receiverPhone">, platform: string): ContactAction[] => {
  const phone = order.receiverPhone?.trim();
  if (!phone) return [];
  const name = order.receiverName?.trim() || "người nhận";
  return [
    { kind: "call", label: "Gọi", accessibilityLabel: `Gọi ${name}`, url: telUrl(phone), failure: "Không mở được ứng dụng gọi điện." },
    { kind: "sms", label: "Nhắn tin", accessibilityLabel: `Nhắn tin cho ${name}`, url: smsUrl(phone, platform), failure: "Không mở được ứng dụng tin nhắn." },
  ];
};
/**
 * A contact button press: opens the link only. Inside a tappable card the press stops here (web: the click does not
 * reach the card), so the order detail never opens; a failure goes to onFailed.
 */
export const pressContact = async (
  event: { stopPropagation?: () => void } | undefined,
  action: Pick<ContactAction, "url" | "failure">,
  open: (url: string) => Promise<unknown>,
  onFailed?: (message: string) => void,
): Promise<void> => {
  event?.stopPropagation?.();
  try { await open(action.url); } catch { onFailed?.(action.failure); }
};


/** Small read-only map with one pin (Leaflet + shared OpenStreetMap tiles, services/mapTiles.ts; numbers only are put into the page). */
export const mapViewHtml = (latitude: number, longitude: number): string => {
  const lat = Number(latitude).toFixed(6);
  const lng = Number(longitude).toFixed(6);
  return `${mapPageStart()}var map = L.map('map', { zoomControl: false, attributionControl: true }).setView([${lat}, ${lng}], 16);
${tileLayerScript()}L.marker([${lat}, ${lng}]).addTo(map);
${mapPageEnd()}`;
};

// ---------------------------------------------------------------------------------------------------------------
// Routes for the shipper map (ShipperMap): the road route from the public OSRM demo server (router.project-osrm.org,
// driving profile; for development / demo use only), or a straight line when routing fails.

export type Point = { latitude: number; longitude: number };
export type Route = { coordinates: Array<[number, number]>; distanceM: number; durationS: number | null; straight: boolean };

/** OSRM demo route request (lng,lat order), full geometry as GeoJSON. */
export const osrmUrl = (from: Point, to: Point): string =>
  `https://router.project-osrm.org/route/v1/driving/${from.longitude.toFixed(6)},${from.latitude.toFixed(6)};${to.longitude.toFixed(6)},${to.latitude.toFixed(6)}?overview=full&geometries=geojson`;

/** The first route of an OSRM answer as [lat, lng] points; null when there is none. */
export const parseOsrm = (body: unknown): Route | null => {
  const route = (body as { code?: unknown; routes?: Array<{ distance?: unknown; duration?: unknown; geometry?: { coordinates?: unknown } }> } | null);
  const first = route?.code === "Ok" ? route.routes?.[0] : undefined;
  const coordinates = Array.isArray(first?.geometry?.coordinates) ? (first?.geometry?.coordinates as unknown[]) : null;
  if (!first || !coordinates || coordinates.length < 2 || typeof first.distance !== "number") return null;
  const points = coordinates.flatMap((pair): Array<[number, number]> => (Array.isArray(pair) && typeof pair[0] === "number" && typeof pair[1] === "number" ? [[pair[1], pair[0]]] : []));
  return points.length >= 2 ? { coordinates: points, distanceM: first.distance, durationS: typeof first.duration === "number" ? first.duration : null, straight: false } : null;
};

/** Great-circle distance in metres. */
export const straightDistanceM = (from: Point, to: Point): number => {
  const rad = (value: number) => (value * Math.PI) / 180;
  const dLat = rad(to.latitude - from.latitude);
  const dLng = rad(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};
/** Fallback when routing fails: a straight line and its distance (no ETA). */
export const straightRoute = (from: Point, to: Point): Route => ({
  coordinates: [[from.latitude, from.longitude], [to.latitude, to.longitude]], distanceM: straightDistanceM(from, to), durationS: null, straight: true,
});

/** Road route from OSRM, else the straight line. `fetcher` is injectable for tests. */
export const loadRoute = async (from: Point, to: Point, fetcher: typeof fetch = fetch): Promise<Route> => {
  try {
    const response = await fetcher(osrmUrl(from, to));
    if (!response.ok) return straightRoute(from, to);
    return parseOsrm(await response.json()) ?? straightRoute(from, to);
  } catch {
    return straightRoute(from, to);
  }
};

/** "3,2 km · 12 phút", or "Đường thẳng 2,4 km" for the fallback. */
export const routeSummary = (route: Route): string => {
  const km = route.distanceM < 1000 ? `${Math.round(route.distanceM / 10) * 10} m` : `${(Math.round(route.distanceM / 100) / 10).toString().replace(".", ",")} km`;
  if (route.straight || route.durationS === null) return `Đường thẳng ${km}`;
  return `${km} · ${Math.max(1, Math.round(route.durationS / 60))} phút`;
};

// ---------------------------------------------------------------------------------------------------------------
// Bottom bar, Hồ sơ, proof-of-delivery photo, Bản đồ, Tiền thu.

export type ShipperBarKey = "photo" | "map" | "cash";
/** Bottom bar (shared CaptureBar): Chụp ảnh · Bản đồ (centre, prominent) · Tiền thu. */
export const SHIPPER_BAR: ReadonlyArray<{ key: ShipperBarKey; label: string; primary?: boolean }> = [
  { key: "photo", label: "Chụp ảnh" },
  { key: "map", label: "Bản đồ", primary: true },
  { key: "cash", label: "Tiền thu" },
];

/** The shipper's active delivery (one at a time; the oldest when older data still has several). */
export const activeOrder = (mine: readonly ShipperOrder[] | undefined): ShipperOrder | null =>
  mine?.find((order) => order.status === "SHIPPING") ?? null;
/** "Nhận đơn" is disabled while an order is being delivered (the server refuses it too: 409 SHIPPER_BUSY). */
export const acceptBlocked = (mine: readonly ShipperOrder[] | undefined): boolean => activeOrder(mine) !== null;
export const ACCEPT_BLOCKED_TEXT = "Giao xong đơn hiện tại để nhận đơn mới";
/** 409 on "Nhận đơn": I am already delivering one (SHIPPER_BUSY), or someone else was faster. */
export const acceptConflictText = (code: string | undefined): string => (code === "SHIPPER_BUSY" ? "Bạn đang giao một đơn khác" : "Đơn đã có người nhận.");

/** "Chụp ảnh" in the bar: straight to the active order's photo sheet; none → a message. */
export type PhotoTarget = { kind: "none" } | { kind: "one"; order: ShipperOrder };
export const photoTarget = (orders: readonly ShipperOrder[]): PhotoTarget => {
  const order = activeOrder(orders);
  return order ? { kind: "one", order } : { kind: "none" };
};
export const NO_SHIPPING_ORDER_TEXT = "Bạn chưa có đơn đang giao để chụp ảnh giao hàng.";
/** "Chụp ảnh giao hàng" / "Chụp lại ảnh giao hàng" once a photo was taken. */
export const photoButtonText = (order: Pick<ShipperOrder, "hasDeliveryPhoto">): string => (order.hasDeliveryPhoto ? "Chụp lại ảnh giao hàng" : "Chụp ảnh giao hàng");
export const PHOTO_SAVED_TEXT = "Đã lưu ảnh giao hàng.";
/** The photo sheet's order line: "Đơn của Lan · 3 món" (no ids). */
export const orderNameText = (order: Pick<ShipperOrder, "receiverName" | "itemCount">): string =>
  `Đơn của ${order.receiverName?.trim() || "người nhận"} · ${itemCountText(order.itemCount)}`;
/**
 * Order detail › "Ảnh giao hàng": hidden for orders whose photo cannot change; "photo" (thumbnail with a small camera
 * button on its corner) or "empty" (only a small camera button next to the title). Same on SHIPPING and DELIVERED.
 */
export type PhotoSection = "hidden" | "photo" | "empty";
export const photoSection = (order: Pick<ShipperOrder, "status" | "deliveryPhoto">): PhotoSection =>
  !canChangePhoto(order.status) ? "hidden" : order.deliveryPhoto ? "photo" : "empty";
export const PHOTO_SHEET_TITLE = "Chụp ảnh giao hàng";

/** The photo can be taken or changed while being delivered and any time after delivery (not cancelled / failed). */
export const canChangePhoto = (status: ShipperOrder["status"]): boolean => status === "SHIPPING" || status === "DELIVERED";
/** Photo sheet buttons: "Chụp ảnh" / "Chọn ảnh", or "Chụp lại" / "Chọn ảnh khác" once there is a photo. */
export const photoActionLabels = (hasPhoto: boolean): { camera: string; library: string } =>
  hasPhoto ? { camera: "Chụp lại", library: "Chọn ảnh khác" } : { camera: "Chụp ảnh", library: "Chọn ảnh" };
/** Upload failures: the order is no longer mine / being delivered, else the shared photo messages (size, type...). */
export const deliveryPhotoErrorText = (error: unknown): string => {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 404) return "Không tìm thấy đơn hàng của bạn.";
  if (status === 409) return "Đơn không còn ở trạng thái đang giao.";
  if (status === 403) return "Tài khoản người giao hàng đã bị khóa hoặc không có quyền.";
  return photoUploadErrorMessage(error);
};

/** "12 đơn đã giao". */
export const deliveredCountText = (count: number | null): string => (count === null ? "—" : `${count} đơn đã giao`);

// Bản đồ ---------------------------------------------------------------------------------------------------------
export type MapPin = { id: string; kind: "mine" | "pending"; deliveryAddress: string | null; latitude: number; longitude: number; codAmount: number; distanceKm: number | null };
/** Pin colours: my active delivery in the theme colour (larger, highlighted), waiting orders grey; my position blue. */
export const PIN_COLORS = { mine: "#2F6B5F", pending: "#8A8F98", me: "#2F80ED", focus: "#17211F" } as const;
/** My SHIPPING order that has no position: shown as a notice with the address and "Gọi" (never silently missing). */
export type UnlocatedOrder = { id: string; deliveryAddress: string | null; receiverName: string | null; receiverPhone: string | null; codAmount: number };
export const UNLOCATED_ACTIVE_TEXT = "Đơn đang giao chưa có vị trí trên bản đồ";
/** My active delivery's pin (one at a time; the oldest when older data has several). */
export const activePin = (pins: readonly MapPin[]): MapPin | null => pins.find((pin) => pin.kind === "mine") ?? null;
/**
 * What the map fits on open: my position (when known) and my active delivery; without an active delivery, every pin
 * and my position. One point: centred on it; none: the default city view.
 */
export const mapFitPoints = (pins: readonly MapPin[], me: Point | null): Point[] => {
  const active = activePin(pins);
  const points: Point[] = active ? [{ latitude: active.latitude, longitude: active.longitude }] : pins.map((pin) => ({ latitude: pin.latitude, longitude: pin.longitude }));
  return me ? [...points, me] : points;
};
/** "Đến đơn đang giao: 3,2 km · 12 phút" (road route) or the straight-line fallback. */
export const activeRouteText = (route: Route): string => `Đến đơn đang giao: ${routeSummary(route)}`;

/**
 * The order the shipper map is opened on: from the order detail (tap on its small map) or, from the bottom bar, my
 * active delivery. ShipperMap is the only full-screen map for shippers.
 */
export type MapFocus = Pick<ShipperOrder, "id" | "status" | "latitude" | "longitude" | "deliveryAddress" | "codAmount" | "distanceKm">;
export const focusFromOrder = (order: MapFocus): MapFocus => ({
  id: order.id, status: order.status, latitude: order.latitude, longitude: order.longitude,
  deliveryAddress: order.deliveryAddress, codAmount: order.codAmount, distanceKm: order.distanceKm,
});

/**
 * What the map shows:
 * - "active": the focused order is my delivery (SHIPPING): highlighted pin, route from me with distance and ETA;
 * - "pending": a waiting order: highlighted pin, its card open ("Nhận đơn", disabled while I deliver another order),
 *   route / straight distance from me;
 * - "other": a finished order (history): its pin only, no route;
 * - "overview": no focus (or a focused order without a position): every pin, the route to my active delivery.
 * The focused order's pin is added when the server's list does not have it (a waiting order outside "nearby"); when
 * the list has it, the list's kind wins (an order I just accepted becomes "mine"). `fit`: the focused order and me;
 * in the overview mapFitPoints.
 */
export type FocusPlan = { pins: MapPin[]; focusIndex: number | null; mode: "active" | "pending" | "other" | "overview"; routeTo: Point | null; fit: Point[] };
export const focusPlan = (focus: MapFocus | null, serverPins: readonly MapPin[], me: Point | null): FocusPlan => {
  const overview = (): FocusPlan => {
    const active = activePin(serverPins);
    return { pins: [...serverPins], focusIndex: null, mode: "overview", routeTo: active ? { latitude: active.latitude, longitude: active.longitude } : null, fit: mapFitPoints(serverPins, me) };
  };
  if (!focus || focus.latitude === null || focus.longitude === null) return overview();
  const point = { latitude: focus.latitude, longitude: focus.longitude };
  let pins = [...serverPins];
  let focusIndex = pins.findIndex((pin) => pin.id === focus.id);
  if (focusIndex < 0 && (focus.status === "SHIPPING" || focus.status === "PENDING")) {
    pins = [...pins, { id: focus.id, kind: focus.status === "SHIPPING" ? "mine" : "pending", deliveryAddress: focus.deliveryAddress, latitude: point.latitude, longitude: point.longitude, codAmount: focus.codAmount, distanceKm: focus.distanceKm }];
    focusIndex = pins.length - 1;
  }
  const fit = me ? [point, me] : [point];
  if (focusIndex < 0) return { pins, focusIndex: null, mode: "other", routeTo: null, fit };
  const mode = pins[focusIndex].kind === "mine" ? "active" : "pending";
  return { pins, focusIndex, mode, routeTo: point, fit };
};
/** Bottom-bar "Bản đồ": opened on my active delivery when there is one, else the overview (null). */
export const barMapFocus = (mine: readonly ShipperOrder[] | undefined): MapFocus | null => {
  const active = activeOrder(mine);
  return active ? focusFromOrder(active) : null;
};
/** The route line's text: to my active delivery (with ETA) or to the waiting order I am looking at. */
export const focusRouteText = (mode: FocusPlan["mode"], route: Route): string =>
  mode === "pending" ? `Đến đơn này: ${routeSummary(route)}` : activeRouteText(route);
/** The small card for a tapped pin: address, COD amount, distance; "Nhận đơn" only for waiting orders. */
export const pinCard = (pin: MapPin): { title: string; cod: string; distance: string | null; canAccept: boolean; badge: string } => ({
  title: pin.deliveryAddress?.trim() || "Chưa có địa chỉ",
  cod: codText(pin.codAmount),
  distance: distanceText(pin.distanceKm),
  canAccept: pin.kind === "pending",
  badge: pin.kind === "mine" ? "Đang giao" : "Đơn chờ",
});
export const isPinMessage = (data: string): boolean => /^pin:\d{1,4}$/.test(data);
/** "pin:3" from the map page → 3; null for anything else or out of range. */
export const pinIndexFrom = (data: string, count: number): number | null => {
  if (!isPinMessage(data)) return null;
  const index = Number(data.slice(4));
  return index < count ? index : null;
};

/**
 * Leaflet page: waiting orders (grey), my active delivery (larger, theme colour, with a halo, drawn on top), my blue
 * dot (only with a position) and the route from me to the active delivery (dashed for the straight-line fallback).
 * With a focus (focusPlan): a dark ring around the focused order's pin, fitted to it and me. Else fitted to mapFitPoints. A tap posts "pin:<index>". Only numbers and fixed colours go into the page (no addresses).
 */
export const pinsMapHtml = (pins: readonly MapPin[], me: Point | null, route: Route | null = null, focus: { index: number | null; fit: Point[] } | null = null): string => {
  const num = (value: number) => Number(value).toFixed(6);
  // Waiting pins first, the active one last so it is drawn on top.
  const order = pins.map((pin, index) => ({ pin, index })).sort((left, right) => Number(left.pin.kind === "mine") - Number(right.pin.kind === "mine"));
  const markers = order.map(({ pin, index }) => `[${num(pin.latitude)},${num(pin.longitude)},${index},${pin.kind === "mine" ? 1 : 0}]`).join(",");
  const fit = (focus ? focus.fit : mapFitPoints(pins, me)).map((point) => `[${num(point.latitude)},${num(point.longitude)}]`).join(",");
  const focused = focus && focus.index !== null ? pins[focus.index] : undefined;
  const line = (route?.coordinates ?? []).map(([lat, lng]) => `[${num(lat)},${num(lng)}]`).join(",");
  const center = me ?? pins[0] ?? { latitude: 10.7769, longitude: 106.7009 };
  return `${mapPageStart()}var map = L.map('map', { zoomControl: true }).setView([${num(center.latitude)}, ${num(center.longitude)}], 14);
${tileLayerScript()}function send(text) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text); else if (window.parent) window.parent.postMessage(text, '*'); }
${line ? `L.polyline([${line}], { color: '${PIN_COLORS.mine}', weight: 5, opacity: 0.85${route?.straight ? ", dashArray: '8 8'" : ""} }).addTo(map);` : ""}
[${markers}].forEach(function (m) {
  if (m[3]) L.circleMarker([m[0], m[1]], { radius: 24, stroke: false, fillColor: '${PIN_COLORS.mine}', fillOpacity: 0.18, interactive: false }).addTo(map);
  var marker = L.circleMarker([m[0], m[1]], m[3]
    ? { radius: 15, color: '#ffffff', weight: 4, fillColor: '${PIN_COLORS.mine}', fillOpacity: 1 }
    : { radius: 10, color: '#ffffff', weight: 3, fillColor: '${PIN_COLORS.pending}', fillOpacity: 1 }).addTo(map);
  marker.on('click', function () { send('pin:' + m[2]); });
});
${me ? `L.circleMarker([${num(me.latitude)}, ${num(me.longitude)}], { radius: 8, color: '#ffffff', weight: 3, fillColor: '${PIN_COLORS.me}', fillOpacity: 1 }).addTo(map);` : ""}
${focused ? `L.circleMarker([${num(focused.latitude)}, ${num(focused.longitude)}], { radius: 21, color: '${PIN_COLORS.focus}', weight: 3, fill: false, interactive: false }).addTo(map);` : ""}
var fit = [${fit}];
if (fit.length > 1) map.fitBounds(fit, { padding: [48, 48], maxZoom: 16 }); else if (fit.length === 1) map.setView(fit[0], 16);
${mapPageEnd()}`;
};

// Tiền thu -------------------------------------------------------------------------------------------------------
export type CashPeriod = "today" | "7d" | "month";
export const CASH_PERIODS: Array<{ value: CashPeriod; label: string }> = [
  { value: "today", label: "Hôm nay" },
  { value: "7d", label: "7 ngày" },
  { value: "month", label: "Tháng này" },
];
export type ShipperCash = {
  period: { kind: CashPeriod; offset: number; firstDay: string; lastDay: string };
  total: number;
  orders: number;
  deliveries: Array<{ id: string; deliveredAt: string; receiverName: string | null; amount: number }>;
};
const dayMonth = (day: string): string => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
/**
 * Header of "Tiền thu" (cash collected on delivery and handed over to the company; never called income): "Tiền đã thu
 * hôm nay" etc. for the current period, else the dates.
 */
export const cashTitle = (period: ShipperCash["period"]): string => {
  if (period.offset === 0) return period.kind === "today" ? "Tiền đã thu hôm nay" : period.kind === "7d" ? "Tiền đã thu 7 ngày qua" : "Tiền đã thu tháng này";
  if (period.kind === "today") return `Tiền đã thu ngày ${dayMonth(period.firstDay)}`;
  if (period.kind === "7d") return `Tiền đã thu ${dayMonth(period.firstDay)} – ${dayMonth(period.lastDay)}`;
  return `Tiền đã thu tháng ${Number(period.firstDay.slice(5, 7))}/${period.firstDay.slice(0, 4)}`;
};
/** "29/11/2026" or "24/11 – 30/11/2026" for the ‹ › row. */
export const cashRangeText = (period: ShipperCash["period"]): string =>
  period.firstDay === period.lastDay ? `${dayMonth(period.firstDay)}/${period.firstDay.slice(0, 4)}` : `${dayMonth(period.firstDay)} – ${dayMonth(period.lastDay)}/${period.lastDay.slice(0, 4)}`;
/** › is disabled on the current period (no future periods). */
export const canGoNext = (offset: number): boolean => offset < 0;
