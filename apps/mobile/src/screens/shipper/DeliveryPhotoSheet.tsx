import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Camera, ImageOff, ImagePlus, MapPin, X } from "lucide-react-native";
import { AppIcon, colors, IconButton, radius, spacing, textStyles, touchTarget } from "../../theme";
import AuthImage from "../../components/AuthImage";
import { CAMERA_PERMISSION_TEXT, pickDeliveryPhoto } from "../inventory/inventoryPhoto";
import { deliveryPhotoErrorText, orderNameText, photoActionLabels, PHOTO_SHEET_TITLE, placedText, shortAddress, type ShipperOrder } from "./shipper";
import { shipperApi } from "./shipperApi";

type Props = {
  /** The SHIPPING order the photo is for; closed while null. */
  order: ShipperOrder | null;
  accessToken: string | null;
  onClose: () => void;
  /** The photo is stored (the order now has it). */
  onSaved: (orderId: string, photo: { url: string; takenAt: string | null } | null) => void;
};

/**
 * "Chụp ảnh giao hàng" (optional proof of delivery): camera or library, resized on the phone (≤ 1024 px JPEG), stored
 * with the order. With a photo already: shown (tap to enlarge) with "Chụp lại" / "Chọn ảnh khác". It can be changed
 * while the order is being delivered and any time after delivery. Seen by admins and by me; never by the customer.
 */
export default function DeliveryPhotoSheet({ order, accessToken, onClose, onSaved }: Props): React.JSX.Element {
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  useEffect(() => { setError(null); setBusy(false); setLarge(false); }, [order?.id]);
  const photo = order?.deliveryPhoto ?? null;
  const labels = photoActionLabels(photo !== null);

  const take = async (source: "camera" | "library") => {
    if (!order || busy) return;
    setError(null);
    const result = await pickDeliveryPhoto(source);
    if (result.status === "cancelled") return;
    if (result.status === "denied") { setError(source === "camera" ? `${CAMERA_PERMISSION_TEXT} (bật trong Cài đặt của máy).` : "Cần quyền truy cập ảnh (bật trong Cài đặt của máy)."); return; }
    if (result.status === "error") { setError(result.message); return; }
    setBusy(true);
    try {
      const saved = await api.uploadDeliveryPhoto(order.id, result.photo);
      onSaved(order.id, saved.deliveryPhoto);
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
            {/* ✕ top-left; tapping outside and Android back close it too. */}
            <View style={local.header}>
              <IconButton icon={X} accessibilityLabel="Đóng" disabled={busy} onPress={onClose} />
              <Text style={local.title} accessibilityRole="header">{PHOTO_SHEET_TITLE}</Text>
            </View>
            <Text style={local.orderName} numberOfLines={1}>{orderNameText(order)}</Text>
            <View style={local.row}>
              <AppIcon icon={MapPin} size="sm" color={colors.primary} />
              <Text style={local.address} numberOfLines={2}>{shortAddress(order.deliveryAddress)}</Text>
            </View>
            {photo ? (
              <View style={local.photoRow}>
                <Pressable accessibilityRole="imagebutton" accessibilityLabel="Ảnh giao hàng, chạm để phóng to" onPress={() => setLarge(true)} style={local.thumb}>
                  <AuthImage url={photo.url} accessToken={accessToken} accessibilityLabel="Ảnh giao hàng" style={local.thumbImage} fallback={<View style={local.thumbFallback}><AppIcon icon={ImageOff} size="md" color={colors.muted} /></View>} />
                </Pressable>
                <Text style={local.takenAt}>{photo.takenAt ? `Chụp lúc ${placedText(photo.takenAt)}` : "Ảnh hiện tại"}</Text>
              </View>
            ) : null}
            {busy ? (
              <View style={local.busy}><ActivityIndicator color={colors.primary} /><Text style={local.hintText}>Đang tải ảnh lên…</Text></View>
            ) : (
              <View style={local.actions}>
                <Pressable accessibilityRole="button" onPress={() => void take("camera")} style={local.primary}>
                  <AppIcon icon={Camera} size="sm" color={colors.primaryText} />
                  <Text style={local.primaryText}>{labels.camera}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => void take("library")} style={local.secondary}>
                  <AppIcon icon={ImagePlus} size="sm" color={colors.primary} />
                  <Text style={local.secondaryText}>{labels.library}</Text>
                </Pressable>
              </View>
            )}
            {error ? <Text style={local.error} accessibilityRole="alert">{error}</Text> : null}
          </View>
        ) : null}
      </View>
      {photo ? (
        <Modal animationType="fade" transparent visible={large} onRequestClose={() => setLarge(false)}>
          <View style={local.viewer}>
            <AuthImage url={photo.url} accessToken={accessToken} accessibilityLabel="Ảnh giao hàng phóng to" style={local.large} resizeMode="contain" fallback={<ActivityIndicator color={colors.surface} />} />
            <View style={local.viewerClose}><IconButton icon={X} accessibilityLabel="Đóng ảnh" color={colors.surface} onPress={() => setLarge(false)} /></View>
          </View>
        </Modal>
      ) : null}
    </Modal>
  );
}

const local = StyleSheet.create({
  backdrop: { backgroundColor: colors.overlay, flex: 1, justifyContent: "flex-end" },
  sheet: { alignSelf: "center", backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, gap: spacing.md, maxWidth: 720, padding: spacing.lg, width: "100%" },
  header: { alignItems: "center", flexDirection: "row", gap: spacing.xs, marginLeft: -spacing.sm, marginTop: -spacing.sm },
  title: { ...textStyles.subheading, flex: 1 },
  orderName: { ...textStyles.label },
  row: { alignItems: "center", flexDirection: "row", gap: spacing.sm },
  address: { ...textStyles.label, flex: 1 },
  hintText: { ...textStyles.caption, flex: 1 },
  photoRow: { alignItems: "center", flexDirection: "row", gap: spacing.md },
  thumb: { borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, height: 96, overflow: "hidden", width: 96 },
  thumbImage: { height: "100%", width: "100%" },
  thumbFallback: { alignItems: "center", backgroundColor: colors.background, flex: 1, justifyContent: "center" },
  takenAt: { ...textStyles.caption, flex: 1 },
  viewer: { alignItems: "center", backgroundColor: "rgba(0,0,0,0.92)", flex: 1, justifyContent: "center" },
  large: { height: "80%", width: "100%" },
  viewerClose: { position: "absolute", right: spacing.md, top: spacing.xl },
  busy: { alignItems: "center", flexDirection: "row", gap: spacing.md, justifyContent: "center", minHeight: 48 },
  actions: { flexDirection: "row", gap: spacing.sm },
  primary: { alignItems: "center", backgroundColor: colors.primary, borderRadius: radius.sm, flex: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: 48 },
  primaryText: { ...textStyles.label, color: colors.primaryText },
  secondary: { alignItems: "center", borderColor: colors.primary, borderRadius: radius.sm, borderWidth: 1, flex: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: 48 },
  secondaryText: { ...textStyles.label, color: colors.primary },
  error: { ...textStyles.bodySmall, backgroundColor: colors.dangerSoft, borderRadius: radius.sm, color: colors.danger, padding: spacing.md },
});
