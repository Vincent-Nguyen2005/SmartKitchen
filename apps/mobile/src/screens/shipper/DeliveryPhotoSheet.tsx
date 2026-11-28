import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Camera, ImagePlus, Lock, MapPin } from "lucide-react-native";
import { AppIcon, colors, radius, spacing, textStyles, touchTarget } from "../../theme";
import { CAMERA_PERMISSION_TEXT, pickDeliveryPhoto } from "../inventory/inventoryPhoto";
import { deliveryPhotoErrorText, photoButtonText, shortAddress, type ShipperOrder } from "./shipper";
import { shipperApi } from "./shipperApi";

type Props = {
  /** The SHIPPING order the photo is for; closed while null. */
  order: ShipperOrder | null;
  accessToken: string | null;
  onClose: () => void;
  /** The photo is stored (the order now has one). */
  onSaved: (orderId: string) => void;
};

/**
 * "Chụp ảnh giao hàng" (optional proof of delivery): camera or library, resized on the phone (≤ 1024 px JPEG), stored
 * with the order. Only admins can see it; a new photo replaces the old one while the order is being delivered.
 */
export default function DeliveryPhotoSheet({ order, accessToken, onClose, onSaved }: Props): React.JSX.Element {
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setError(null); setBusy(false); }, [order?.id]);

  const take = async (source: "camera" | "library") => {
    if (!order || busy) return;
    setError(null);
    const result = await pickDeliveryPhoto(source);
    if (result.status === "cancelled") return;
    if (result.status === "denied") { setError(source === "camera" ? `${CAMERA_PERMISSION_TEXT} (bật trong Cài đặt của máy).` : "Cần quyền truy cập ảnh (bật trong Cài đặt của máy)."); return; }
    if (result.status === "error") { setError(result.message); return; }
    setBusy(true);
    try {
      await api.uploadDeliveryPhoto(order.id, result.photo);
      onSaved(order.id);
    } catch (caught) {
      setError(deliveryPhotoErrorText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal transparent animationType="fade" visible={order !== null} onRequestClose={() => { if (!busy) onClose(); }}>
      <View style={local.backdrop}>
        <Pressable accessibilityRole="button" accessibilityLabel="Đóng" onPress={() => { if (!busy) onClose(); }} style={StyleSheet.absoluteFill} />
        {order ? (
          <View style={local.sheet} accessibilityViewIsModal>
            <Text style={local.title} accessibilityRole="header">{photoButtonText(order)}</Text>
            <View style={local.row}>
              <AppIcon icon={MapPin} size="sm" color={colors.primary} />
              <Text style={local.address} numberOfLines={2}>{shortAddress(order.deliveryAddress)}</Text>
            </View>
            <View style={local.hint}>
              <AppIcon icon={Lock} size="sm" color={colors.muted} />
              <Text style={local.hintText}>Chỉ quản trị viên xem được ảnh này. Không bắt buộc: vẫn có thể bấm “Đã giao” khi không có ảnh.</Text>
            </View>
            {busy ? (
              <View style={local.busy}><ActivityIndicator color={colors.primary} /><Text style={local.hintText}>Đang tải ảnh lên…</Text></View>
            ) : (
              <View style={local.actions}>
                <Pressable accessibilityRole="button" onPress={() => void take("camera")} style={local.primary}>
                  <AppIcon icon={Camera} size="sm" color={colors.primaryText} />
                  <Text style={local.primaryText}>Chụp ảnh</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => void take("library")} style={local.secondary}>
                  <AppIcon icon={ImagePlus} size="sm" color={colors.primary} />
                  <Text style={local.secondaryText}>Chọn ảnh</Text>
                </Pressable>
              </View>
            )}
            {error ? <Text style={local.error} accessibilityRole="alert">{error}</Text> : null}
            <Pressable accessibilityRole="button" disabled={busy} onPress={onClose} style={local.cancel}><Text style={local.cancelText}>Đóng</Text></Pressable>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const local = StyleSheet.create({
  backdrop: { backgroundColor: colors.overlay, flex: 1, justifyContent: "flex-end" },
  sheet: { alignSelf: "center", backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, gap: spacing.md, maxWidth: 720, padding: spacing.lg, width: "100%" },
  title: { ...textStyles.subheading },
  row: { alignItems: "center", flexDirection: "row", gap: spacing.sm },
  address: { ...textStyles.label, flex: 1 },
  hint: { alignItems: "flex-start", backgroundColor: colors.background, borderRadius: radius.sm, flexDirection: "row", gap: spacing.sm, padding: spacing.md },
  hintText: { ...textStyles.caption, flex: 1 },
  busy: { alignItems: "center", flexDirection: "row", gap: spacing.md, justifyContent: "center", minHeight: 48 },
  actions: { flexDirection: "row", gap: spacing.sm },
  primary: { alignItems: "center", backgroundColor: colors.primary, borderRadius: radius.sm, flex: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: 48 },
  primaryText: { ...textStyles.label, color: colors.primaryText },
  secondary: { alignItems: "center", borderColor: colors.primary, borderRadius: radius.sm, borderWidth: 1, flex: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: 48 },
  secondaryText: { ...textStyles.label, color: colors.primary },
  error: { ...textStyles.bodySmall, backgroundColor: colors.dangerSoft, borderRadius: radius.sm, color: colors.danger, padding: spacing.md },
  cancel: { alignItems: "center", justifyContent: "center", minHeight: touchTarget },
  cancelText: { ...textStyles.labelSmall, color: colors.muted },
});
