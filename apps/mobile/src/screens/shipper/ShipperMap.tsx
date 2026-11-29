import React, { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Banknote, Crosshair, MapPin, MapPinOff, Navigation, Phone, Route as RouteIcon, X } from "lucide-react-native";
import { AppIcon, colors, IconButton, radius, spacing, textStyles, touchTarget } from "../../theme";
import MapFrame from "../../components/MapFrame";
import LocationOffBanner from "../../components/LocationOffBanner";
import { askToEnableLocation, positionOnce } from "../../services/location";
import { LOCATION_DENIED_TEXT } from "../../services/locationState";
import {
  ACCEPT_BLOCKED_TEXT, activePin, directionsUrls, focusPlan, focusRouteText, isPinMessage, loadRoute, PIN_COLORS, pinCard, pinIndexFrom, pinsMapHtml, shortAddress, telUrl,
  UNLOCATED_ACTIVE_TEXT, type FocusPlan, type MapFocus, type MapPin as Pin, type Point, type Route, type UnlocatedOrder,
} from "./shipper";
import { shipperApi, shipperErrorText } from "./shipperApi";

type Props = {
  visible: boolean;
  accessToken: string | null;
  onClose: () => void;
  /** "Mở đơn": the order detail (with its actions). */
  onOpenOrder: (orderId: string) => void;
  /** After "Nhận đơn" here: the lists refresh. */
  onAccepted: () => void;
  /** The shipper is delivering an order: waiting pins still show, "Nhận đơn" is disabled. */
  acceptBlocked?: boolean;
  /**
   * Open the map on this order (order detail: the tapped order; bottom bar: my active delivery). Null / absent: the
   * overview. See focusPlan for what each kind of order shows.
   */
  focus?: MapFocus | null;
};

/**
 * "Bản đồ": the shipper's only full-screen map (bottom bar, centre; and from an order's small map). OpenStreetMap
 * (tiles through the gateway proxy) with my active delivery (larger pin in the theme colour, tap → the order), nearby
 * waiting orders (grey, tap → card) and my position (blue dot, only when location is on).
 * Opened on an order (`focus`): its pin is ringed and fitted with me; my active delivery gets the route with distance
 * and ETA, a waiting order its card ("Nhận đơn") and the route distance; "Mở bằng ứng dụng bản đồ" opens the device's
 * map app, only when tapped. Without focus it fits me and my active delivery and draws the route between us (OSRM,
 * straight-line fallback) with distance and ETA. An active delivery without a position is a notice with the address and "Gọi". Location follows the calm rules (services/location.ts):
 * device location off → our banner, never a system dialog by itself; one position on open and on "Vị trí của tôi";
 * no tracking. The position is only sent for distances and never stored; admins never see it.
 */
export default function ShipperMap({ visible, accessToken, onClose, onOpenOrder, onAccepted, acceptBlocked = false, focus = null }: Props): React.JSX.Element {
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [me, setMe] = useState<Point | null>(null);
  const [pins, setPins] = useState<Pin[] | null>(null);
  const [unlocated, setUnlocated] = useState<UnlocatedOrder[]>([]);
  const [route, setRoute] = useState<Route | null>(null);
  const [plan, setPlan] = useState<Pick<FocusPlan, "focusIndex" | "mode" | "fit"> | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [locationOff, setLocationOff] = useState(false);
  const [denied, setDenied] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    setSelected(null);
    const { status, point } = await positionOnce();
    setLocationOff(status === "services-off");
    setDenied(status === "denied");
    setMe(point ?? null);
    try {
      const data = await api.map(point ?? null);
      const next = focusPlan(focus, data.pins, point ?? null);
      setPins(next.pins);
      setPlan({ focusIndex: next.focusIndex, mode: next.mode, fit: next.fit });
      // The focused order's card is open from the start.
      setSelected(next.focusIndex);
      setUnlocated(data.unlocatedActive);
      // Route from me to the focused order (or, in the overview, my active delivery): road route, else a straight line.
      setRoute(point && next.routeTo ? await loadRoute(point, next.routeTo) : null);
    } catch (caught) {
      setError(shipperErrorText(caught, "load"));
    } finally {
      setBusy(false);
    }
  }, [api, focus]);

  /** "Mở bằng ứng dụng bản đồ" (focused order): the device's map app, only when tapped. */
  const openExternal = async () => {
    if (!focus) return;
    for (const url of directionsUrls(focus, Platform.OS)) {
      try { await Linking.openURL(url); return; } catch { /* next */ }
    }
    setNotice("Không mở được ứng dụng bản đồ.");
  };

  const accept = async (pin: Pin) => {
    setAccepting(true);
    setNotice(null);
    try {
      await api.accept(pin.id);
      setNotice("Đã nhận đơn. Đơn đã chuyển sang Đang giao.");
      onAccepted();
      await load();
    } catch (caught) {
      setNotice(shipperErrorText(caught, "accept"));
      await load();
    } finally {
      setAccepting(false);
    }
  };

  const pin = selected !== null && pins ? pins[selected] ?? null : null;
  const card = pin ? pinCard(pin) : null;
  const mine = pins?.filter((entry) => entry.kind === "mine").length ?? 0;
  const pending = pins ? pins.length - mine : 0;

  return (
    <Modal animationType="slide" visible={visible} onRequestClose={onClose}
      onShow={() => { setPins(null); setPlan(null); setUnlocated([]); setRoute(null); setNotice(null); void load(); }}>
      <SafeAreaView style={local.screen} edges={["top", "bottom", "left", "right"]}>
        <View style={local.topBar}>
          <IconButton icon={X} accessibilityLabel="Đóng bản đồ" onPress={onClose} />
          <Text style={local.title} accessibilityRole="header">Bản đồ</Text>
          <View style={local.spacer} />
        </View>
        <View style={local.mapArea}>
          {pins ? (
            <MapFrame html={pinsMapHtml(pins, me, route, plan && plan.mode !== "overview" ? { index: plan.focusIndex, fit: plan.fit } : null)} style={local.map} accessibilityLabel={`Bản đồ: ${mine} đơn đang giao, ${pending} đơn chờ gần đây`}
              acceptMessage={isPinMessage} onMessage={(data) => {
                const index = pinIndexFrom(data, pins.length);
                // My active delivery: straight to its detail; waiting orders: the small card.
                if (index !== null && pins[index].kind === "mine") onOpenOrder(pins[index].id);
                else setSelected(index);
              }} />
          ) : (
            <View style={local.center}>{error ? <Text style={local.error}>{error}</Text> : <ActivityIndicator color={colors.primary} />}</View>
          )}
          <View style={local.legend} pointerEvents="none">
            <Legend color={PIN_COLORS.mine} text={`Đang giao (${mine})`} />
            <Legend color={PIN_COLORS.pending} text={`Đơn chờ (${pending})`} />
            {me ? <Legend color={PIN_COLORS.me} text="Bạn" /> : null}
          </View>
        </View>
        <View style={local.footer}>
          {locationOff ? <LocationOffBanner busy={busy} onEnable={() => void askToEnableLocation().then((on) => { if (on) void load(); })} /> : null}
          {denied ? <Text style={local.note}>{LOCATION_DENIED_TEXT}</Text> : null}
          {notice ? <Text style={local.notice} accessibilityRole="alert">{notice}</Text> : null}
          {unlocated.map((order) => (
            // Never silently missing: an active delivery the map cannot place.
            <View key={order.id} style={local.unlocated} accessibilityRole="alert">
              <View style={local.inline}><AppIcon icon={MapPinOff} size="sm" color={colors.warning} /><Text style={local.unlocatedTitle}>{UNLOCATED_ACTIVE_TEXT}</Text></View>
              <Text style={local.address} numberOfLines={2}>{shortAddress(order.deliveryAddress)}</Text>
              <View style={local.actions}>
                <Pressable accessibilityRole="button" onPress={() => onOpenOrder(order.id)} style={local.secondary}><Text style={local.secondaryText}>Mở đơn</Text></Pressable>
                {order.receiverPhone ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Gọi ${order.receiverName ?? "người nhận"}`} onPress={() => void Linking.openURL(telUrl(order.receiverPhone as string))} style={local.call}>
                    <AppIcon icon={Phone} size="sm" color={colors.primaryText} /><Text style={local.primaryText}>Gọi</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ))}
          {route ? <View style={local.inline}><AppIcon icon={RouteIcon} size="sm" color={colors.primary} /><Text style={local.route}>{focusRouteText(plan?.mode ?? "overview", route)}</Text></View> : null}
          {pin && card ? (
            <View style={local.card} accessible={false}>
              <View style={local.cardTop}>
                <View style={[local.badge, { backgroundColor: pin.kind === "mine" ? colors.warningSoft : colors.background }]}>
                  <Text style={[local.badgeText, { color: pin.kind === "mine" ? colors.warning : colors.muted }]}>{card.badge}</Text>
                </View>
                {card.distance ? <View style={local.inline}><AppIcon icon={Navigation} size="sm" color={colors.primary} /><Text style={local.distance}>{card.distance}</Text></View> : null}
              </View>
              <View style={local.inline}><AppIcon icon={MapPin} size="sm" color={colors.primary} /><Text style={local.address} numberOfLines={2}>{card.title}</Text></View>
              <View style={local.inline}><AppIcon icon={Banknote} size="sm" color={colors.text} /><Text style={local.cod}>{card.cod}</Text></View>
              {card.canAccept && acceptBlocked ? <Text style={local.note}>{ACCEPT_BLOCKED_TEXT}</Text> : null}
              <View style={local.actions}>
                <Pressable accessibilityRole="button" onPress={() => onOpenOrder(pin.id)} style={local.secondary}><Text style={local.secondaryText}>Mở đơn</Text></Pressable>
                {card.canAccept ? (
                  <Pressable accessibilityRole="button" accessibilityState={{ disabled: accepting || acceptBlocked }} disabled={accepting || acceptBlocked} onPress={() => void accept(pin)} style={[local.primary, (accepting || acceptBlocked) && local.disabled]}>
                    {accepting ? <ActivityIndicator color={colors.primaryText} /> : <Text style={local.primaryText}>Nhận đơn</Text>}
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : pins && pins.length === 0 ? (
            <Text style={local.note}>Không có đơn đang giao hay đơn chờ gần đây.</Text>
          ) : pins ? <Text style={local.note}>{activePin(pins) ? "Chạm vào điểm xanh để mở đơn đang giao, điểm xám để xem đơn chờ." : "Chạm vào một điểm trên bản đồ để xem đơn."}</Text> : null}
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void load()} style={[local.locate, busy && local.disabled]}>
            {busy ? <ActivityIndicator color={colors.primary} /> : <AppIcon icon={Crosshair} size="sm" color={colors.primary} />}
            <Text style={local.secondaryText}>Vị trí của tôi</Text>
          </Pressable>
          {focus ? (
            <Pressable accessibilityRole="link" onPress={() => void openExternal()} style={local.link}>
              <Text style={local.linkText}>Mở bằng ứng dụng bản đồ</Text>
            </Pressable>
          ) : null}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function Legend({ color, text }: { color: string; text: string }): React.JSX.Element {
  return <View style={local.legendItem}><View style={[local.dot, { backgroundColor: color }]} /><Text style={local.legendText}>{text}</Text></View>;
}

const local = StyleSheet.create({
  screen: { backgroundColor: colors.background, flex: 1 },
  topBar: { alignItems: "center", backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: 1, flexDirection: "row", paddingHorizontal: spacing.xs, paddingVertical: spacing.xs },
  title: { ...textStyles.subheading, flex: 1, textAlign: "center" },
  spacer: { width: touchTarget },
  mapArea: { flex: 1 },
  map: { flex: 1 },
  center: { alignItems: "center", flex: 1, justifyContent: "center", padding: spacing.xl },
  legend: { backgroundColor: colors.surface, borderRadius: radius.md, gap: 4, left: spacing.sm, padding: spacing.sm, position: "absolute", top: spacing.sm },
  legendItem: { alignItems: "center", flexDirection: "row", gap: spacing.xs },
  dot: { borderColor: colors.surface, borderRadius: 7, borderWidth: 2, height: 14, width: 14 },
  legendText: { ...textStyles.caption, color: colors.text },
  footer: { alignSelf: "center", backgroundColor: colors.surface, borderTopColor: colors.border, borderTopWidth: 1, gap: spacing.sm, maxWidth: 720, padding: spacing.lg, width: "100%" },
  card: { borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, gap: spacing.sm, padding: spacing.md },
  cardTop: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  badge: { borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  badgeText: { ...textStyles.caption, fontWeight: "700" },
  inline: { alignItems: "center", flexDirection: "row", gap: spacing.xs },
  distance: { ...textStyles.caption, color: colors.primary, fontWeight: "700" },
  address: { ...textStyles.label, flex: 1 },
  cod: { ...textStyles.subheading },
  actions: { flexDirection: "row", gap: spacing.sm },
  primary: { alignItems: "center", backgroundColor: colors.primary, borderRadius: radius.sm, flex: 1, justifyContent: "center", minHeight: touchTarget },
  primaryText: { ...textStyles.label, color: colors.primaryText },
  secondary: { alignItems: "center", borderColor: colors.primary, borderRadius: radius.sm, borderWidth: 1, flex: 1, justifyContent: "center", minHeight: touchTarget },
  secondaryText: { ...textStyles.labelSmall, color: colors.primary },
  locate: { alignItems: "center", borderColor: colors.border, borderRadius: radius.sm, borderWidth: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: touchTarget },
  note: { ...textStyles.caption, textAlign: "center" },
  unlocated: { backgroundColor: colors.warningSoft, borderRadius: radius.md, gap: spacing.sm, padding: spacing.md },
  unlocatedTitle: { ...textStyles.label, color: colors.warning, flex: 1 },
  call: { alignItems: "center", backgroundColor: colors.success, borderRadius: radius.sm, flex: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: touchTarget },
  route: { ...textStyles.label, color: colors.primary },
  notice: { ...textStyles.bodySmall, backgroundColor: colors.primarySoft, borderRadius: radius.sm, color: colors.primary, padding: spacing.md },
  error: { ...textStyles.bodySmall, color: colors.danger, textAlign: "center" },
  link: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: touchTarget, paddingHorizontal: spacing.md },
  linkText: { ...textStyles.caption, color: colors.muted, textDecorationLine: "underline" },
  disabled: { opacity: 0.5 },
});
