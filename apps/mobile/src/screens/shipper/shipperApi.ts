import { Platform } from "react-native";
import { File } from "expo-file-system";
import { createGatewayClient, GatewayApiError } from "../notifications/gatewayApi";
import { ApiError, gatewayFetch } from "../../services/api";
import { appendPhoto } from "../inventory/photoUpload";
import type { UploadPhoto } from "../inventory/inventoryApi";
import { acceptConflictText, type CashPeriod, type MapPin, type ShipperCash, type ShipperOrder, type ShipperScope, type UnlocatedOrder } from "./shipper";

/** shopping-list-service shipper API (SHIPPER role + active account; the server checks both). */
type Origin = { latitude: number; longitude: number } | null;
const at = (origin: Origin) => (origin ? `lat=${origin.latitude.toFixed(5)}&lng=${origin.longitude.toFixed(5)}` : "");

export const shipperApi = (accessToken: string | null) => {
  const api = createGatewayClient(accessToken);
  return {
    list: async (scope: ShipperScope, origin: Origin): Promise<ShipperOrder[]> =>
      (await api.get<{ data: { items: ShipperOrder[] } }>(`/api/shopping-list/shipper/orders?scope=${scope}${origin ? `&${at(origin)}` : ""}`)).data.items,
    detail: async (id: string, origin: Origin): Promise<ShipperOrder> =>
      (await api.get<{ data: { order: ShipperOrder } }>(`/api/shopping-list/shipper/orders/${encodeURIComponent(id)}${origin ? `?${at(origin)}` : ""}`)).data.order,
    accept: async (id: string) => (await api.post<{ data: { order: ShipperOrder } }>(`/api/shopping-list/shipper/orders/${encodeURIComponent(id)}/accept`)).data.order,
    deliver: async (id: string) => (await api.post<{ data: { order: ShipperOrder } }>(`/api/shopping-list/shipper/orders/${encodeURIComponent(id)}/deliver`)).data.order,
    fail: async (id: string, reason: string) => (await api.post<{ data: { order: ShipperOrder } }>(`/api/shopping-list/shipper/orders/${encodeURIComponent(id)}/fail`, { reason })).data.order,
    /**
     * "Bản đồ": my active delivery and nearby waiting orders as pins, plus my active delivery when it has no position
     * (the position is used for distances, never stored).
     */
    map: async (origin: Origin): Promise<{ pins: MapPin[]; unlocatedActive: UnlocatedOrder[] }> => {
      const data = (await api.get<{ data: { pins: MapPin[]; unlocatedActive?: UnlocatedOrder[] } }>(`/api/shopping-list/shipper/map${origin ? `?${at(origin)}` : ""}`)).data;
      return { pins: data.pins, unlocatedActive: data.unlocatedActive ?? [] };
    },
    /** "Tiền thu": my delivered orders' COD in the period (Vietnam days). */
    cash: async (period: CashPeriod, offset: number): Promise<ShipperCash> => (await api.get<{ data: ShipperCash }>(`/api/shopping-list/shipper/cash?period=${period}&offset=${offset}`)).data,
    /** Hồ sơ: my phone and delivered count. */
    profile: async (): Promise<{ delivered: number; phone: string | null }> => (await api.get<{ data: { delivered: number; phone: string | null } }>("/api/shopping-list/shipper/profile")).data,
    /** Proof-of-delivery photo for one of my orders, SHIPPING or DELIVERED (replaces an earlier one, no time limit). */
    uploadDeliveryPhoto: async (id: string, photo: UploadPhoto): Promise<{ hasDeliveryPhoto: boolean; deliveryPhoto: { url: string; takenAt: string | null } | null }> => {
      const form = new FormData();
      await appendPhoto(form, photo, { isWeb: Platform.OS === "web", readBytes: (uri) => new File(uri).bytes() });
      const response = await gatewayFetch(`/api/shopping-list/shipper/orders/${encodeURIComponent(id)}/delivery-photo`, { method: "POST", body: form, accessToken, timeoutMs: 60_000 });
      const payload = await response.json().catch(() => ({})) as { data?: { hasDeliveryPhoto: boolean; deliveryPhoto: { url: string; takenAt: string | null } | null }; code?: string; message?: string };
      if (!response.ok || !payload.data) throw new ApiError(payload.message || `Yêu cầu thất bại (${response.status})`, response.status, undefined, payload.code);
      return payload.data;
    },
  };
};

/** Vietnamese message for a shipper action error. */
export const shipperErrorText = (error: unknown, action: "accept" | "deliver" | "fail" | "load"): string => {
  if (error instanceof GatewayApiError) {
    if (error.status === 409 && action === "accept") return acceptConflictText(error.code);
    if (error.status === 409) return "Đơn đã thay đổi trạng thái. Kéo xuống để tải lại.";
    if (error.status === 403) return "Tài khoản người giao hàng đã bị khóa hoặc không có quyền.";
    if (error.status === 404) return "Không tìm thấy đơn hàng.";
    if (error.status === 0) return "Không kết nối được máy chủ. Kiểm tra mạng.";
    if (error.status >= 500) return "Máy chủ đang gặp sự cố. Thử lại sau.";
    return error.message;
  }
  return "Đã xảy ra lỗi. Thử lại.";
};
