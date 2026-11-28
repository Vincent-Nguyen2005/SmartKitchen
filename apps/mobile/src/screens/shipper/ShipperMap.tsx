import React, { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Banknote, Crosshair, MapPin, Navigation, X } from "lucide-react-native";
import { AppIcon, colors, IconButton, radius, spacing, textStyles, touchTarget } from "../../theme";
import MapFrame from "../../components/MapFrame";
import LocationOffBanner from "../../components/LocationOffBanner";
import { askToEnableLocation, positionOnce } from "../../services/location";
import { LOCATION_DENIED_TEXT } from "../../services/locationState";
import { ACCEPT_BLOCKED_TEXT, isPinMessage, PIN_COLORS, pinCard, pinIndexFrom, pinsMapHtml, type MapPin as Pin, type Point } from "./shipper";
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
};

/**
 * "Bản đồ" (bottom bar, centre): full-screen OpenStreetMap with my SHIPPING orders (orange), nearby waiting orders
 * (grey) and my position (blue dot, only when location is on). Location follows the calm rules (services/location.ts):
 * device location off → our banner, never a system dialog by itself; one position on open and on "Vị trí của tôi";
 * no tracking. The position is only sent for distances and never stored; admins never see it.
 */
export default function ShipperMap({ visible, accessToken, onClose, onOpenOrder, onAccepted, acceptBlocked = false }: Props): React.JSX.Element {
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [me, setMe] = useState<Point | null>(null);
  const [pins, setPins] = useState<Pin[] | null>(null);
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
      setPins(await api.map(point ?? null));
    } catch (caught) {
      setError(shipperErrorText(caught, "load"));
    } finally {
      setBusy(false);
    }
  }, [api]);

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
      onShow={() => { setPins(null); setNotice(null); void load(); }}>
      <SafeAreaView style={local.screen} edges={["top", "bottom", "left", "right"]}>
        <View style={local.topBar}>
          <IconButton icon={X} accessibilityLabel="Đóng bản đồ" onPress={onClose} />
          <Text style={local.title} accessibilityRole="header">Bản đồ</Text>
          <View style={local.spacer} />
        </View>
        <View style={local.mapArea}>
          {pins ? (
            <MapFrame html={pinsMapHtml(pins, me)} style={local.map} accessibilityLabel={`Bản đồ: ${mine} đơn đang giao, ${pending} đơn chờ gần đây`}
              acceptMessage={isPinMessage} onMessage={(data) => setSelected(pinIndexFrom(data, pins.length))} />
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
          ) : pins ? <Text style={local.note}>Chạm vào một điểm trên bản đồ để xem đơn.</Text> : null}
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void load()} style={[local.locate, busy && local.disabled]}>
            {busy ? <ActivityIndicator color={colors.primary} /> : <AppIcon icon={Crosshair} size="sm" color={colors.primary} />}
            <Text style={local.secondaryText}>Vị trí của tôi</Text>
          </Pressable>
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
  notice: { ...textStyles.bodySmall, backgroundColor: colors.primarySoft, borderRadius: radius.sm, color: colors.primary, padding: spacing.md },
  error: { ...textStyles.bodySmall, color: colors.danger, textAlign: "center" },
  disabled: { opacity: 0.5 },
});
