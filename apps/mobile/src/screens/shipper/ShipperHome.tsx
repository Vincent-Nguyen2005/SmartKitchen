import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, AppState, FlatList, Linking, Modal, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Archive, Banknote, Camera, CircleUserRound, Clock3, Map as MapIcon, MapPin, Navigation, PackageCheck, Phone, RefreshCw, Truck, Wallet } from "lucide-react-native";
import { AppIcon, colors, radius, spacing, textStyles, touchTarget, type LucideIcon } from "../../theme";
import { SegmentTabs } from "../../components/SegmentTabs";
import { CaptureBar, type CaptureBarAction } from "../../components/CaptureBar";
import { useSession } from "../../services/session";
import ShipperOrderDetail from "./ShipperOrderDetail";
import ShipperMap from "./ShipperMap";
import ShipperCash from "./ShipperCash";
import ShipperProfileSheet from "./ShipperProfileSheet";
import DeliveryPhotoSheet from "./DeliveryPhotoSheet";
import {
  codText, distanceText, itemCountText, NO_SHIPPING_ORDER_TEXT, PHOTO_SAVED_TEXT, photoTarget, placedText, SHIPPER_BAR, SHIPPER_TABS, shortAddress, telUrl,
  type ShipperBarKey, type ShipperOrder, type ShipperScope,
} from "./shipper";
import { shipperApi, shipperErrorText } from "./shipperApi";
import { positionOnce } from "../../services/location";

type Props = { onSignOut: () => void };
const BAR_ICONS = { photo: Camera, map: MapIcon, cash: Wallet } as const;
const BAR_ACTIONS: ReadonlyArray<CaptureBarAction<ShipperBarKey>> = SHIPPER_BAR.map((action) => ({ ...action, icon: BAR_ICONS[action.key] }));
type Origin = { latitude: number; longitude: number } | null;
const AUTO_REFRESH_MS = 30_000;

/**
 * The shipper shell (role SHIPPER): only orders. "Đơn chờ" (waiting, nearest first when the phone's location is
 * known, else oldest first; refreshed every 30 s while shown), "Đang giao" (mine), "Lịch sử" (mine, delivered or
 * failed, last 30 days). A card opens the order detail with the actions. Top bar: "Hồ sơ" (avatar, name, phone,
 * email, delivered count, Đăng xuất). Bottom bar (shared CaptureBar): Chụp ảnh (proof of delivery for a SHIPPING
 * order) · Bản đồ · Tiền thu.
 */
export default function ShipperHome({ onSignOut }: Props): React.JSX.Element {
  const { user, accessToken } = useSession();
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [scope, setScope] = useState<ShipperScope>("available");
  const [lists, setLists] = useState<Partial<Record<ShipperScope, ShipperOrder[]>>>({});
  const [errors, setErrors] = useState<Partial<Record<ShipperScope, string>>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [origin, setOrigin] = useState<Origin>(null);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [cashOpen, setCashOpen] = useState(false);
  const [photoOrder, setPhotoOrder] = useState<ShipperOrder | null>(null);
  const [pickOrders, setPickOrders] = useState<ShipperOrder[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const listRef = useRef<FlatList<ShipperOrder>>(null);
  const requestId = useRef(0);

  // The phone's position for distances (asked once; without it the list is oldest first).
  useEffect(() => {
    let active = true;
    // One Balanced position; with device location off nothing is asked (oldest first, no distances).
    void positionOnce().then(({ point }) => { if (active && point) setOrigin(point); });
    return () => { active = false; };
  }, []);

  const load = useCallback(async (which: ShipperScope, mode: "load" | "refresh" | "silent" = "load") => {
    const id = ++requestId.current;
    if (mode === "refresh") setRefreshing(true);
    try {
      const items = await api.list(which, origin);
      setLists((current) => ({ ...current, [which]: items }));
      setErrors((current) => ({ ...current, [which]: undefined }));
    } catch (error) {
      if (mode !== "silent") setErrors((current) => ({ ...current, [which]: shipperErrorText(error, "load") }));
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, [api, origin]);

  useEffect(() => { void load(scope); listRef.current?.scrollToOffset({ offset: 0, animated: false }); }, [scope, load]);

  // "Đơn chờ": every 30 s while shown and the app is in the foreground.
  useEffect(() => {
    if (scope !== "available" || openedId) return undefined;
    const timer = setInterval(() => { if (AppState.currentState === "active") void load("available", "silent"); }, AUTO_REFRESH_MS);
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") void load("available", "silent"); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [scope, openedId, load]);

  /** Bottom bar. Chụp ảnh: for my only SHIPPING order, or pick one when there are several. */
  const onBar = async (key: ShipperBarKey) => {
    setNotice(null);
    if (key === "map") { setMapOpen(true); return; }
    if (key === "cash") { setCashOpen(true); return; }
    let mine = lists.mine;
    try {
      mine = await api.list("mine", origin);
      setLists((current) => ({ ...current, mine }));
    } catch (caught) {
      if (!mine) { setNotice(shipperErrorText(caught, "load")); return; }
    }
    const target = photoTarget(mine ?? []);
    if (target.kind === "none") setNotice(NO_SHIPPING_ORDER_TEXT);
    else if (target.kind === "one") setPhotoOrder(target.order);
    else setPickOrders(target.orders);
  };

  const orders = lists[scope];
  const error = errors[scope];
  const open = useCallback((order: ShipperOrder) => setOpenedId(order.id), []);
  const empty = SCOPE_EMPTY[scope];

  return (
    // Bottom edge too: the bottom bar sits above the home indicator, and the list ends above the bar.
    <SafeAreaView style={local.screen} edges={["top", "bottom", "left", "right"]}>
      <View style={local.header}>
        <View style={local.headerIcon}><AppIcon icon={Truck} color={colors.primary} /></View>
        <View style={local.headerText}>
          <Text style={local.headerTitle} numberOfLines={1}>{user?.fullName?.trim() || "Người giao hàng"}</Text>
          <Text style={local.headerSub}>Người giao hàng</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Hồ sơ" accessibilityState={{ expanded: profileOpen }} onPress={() => setProfileOpen(true)} style={local.profileItem}>
          <AppIcon icon={CircleUserRound} size="md" color={colors.muted} />
          <Text style={local.profileText}>Hồ sơ</Text>
        </Pressable>
      </View>
      <View style={local.tabs}>
        <SegmentTabs<ShipperScope> options={SHIPPER_TABS} value={scope} onChange={setScope} />
      </View>
      <FlatList
        ref={listRef}
        data={orders ?? []}
        keyExtractor={(order) => order.id}
        renderItem={({ item }) => <OrderCard order={item} scope={scope} onOpen={open} />}
        contentContainerStyle={local.content}
        ItemSeparatorComponent={Gap}
        ListHeaderComponent={error && orders ? <Text style={local.inlineError} accessibilityRole="alert">{error}</Text> : notice ? <Text style={local.notice} accessibilityRole="alert">{notice}</Text> : undefined}
        ListEmptyComponent={orders === undefined && !error ? <Skeleton /> : error && !orders
          ? <StateView icon={RefreshCw} text={error} action="Thử lại" onAction={() => void load(scope)} />
          : <StateView icon={empty.icon} text={empty.text} />}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(scope, "refresh")} tintColor={colors.primary} colors={[colors.primary]} />}
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
      />
      <CaptureBar actions={BAR_ACTIONS} onPress={(key) => void onBar(key)} />
      <ShipperOrderDetail
        orderId={openedId}
        origin={origin}
        accessToken={accessToken}
        onClose={() => setOpenedId(null)}
        onChanged={(next) => {
          // The order moved between tabs: refresh what the shipper sees now and where it went.
          void load(scope, "silent");
          if (next) setScope(next);
        }}
      />
      <ShipperProfileSheet visible={profileOpen} onClose={() => setProfileOpen(false)} onSignOut={onSignOut} />
      <ShipperMap
        visible={mapOpen}
        accessToken={accessToken}
        onClose={() => setMapOpen(false)}
        // Close the map first: one full-screen modal at a time.
        onOpenOrder={(id) => { setMapOpen(false); setTimeout(() => setOpenedId(id), 350); }}
        onAccepted={() => { void load("available", "silent"); void load("mine", "silent"); }}
      />
      <ShipperCash visible={cashOpen} accessToken={accessToken} onClose={() => setCashOpen(false)} />
      <PickOrderSheet orders={pickOrders} onClose={() => setPickOrders(null)} onPick={(order) => { setPickOrders(null); setTimeout(() => setPhotoOrder(order), 250); }} />
      <DeliveryPhotoSheet
        order={photoOrder}
        accessToken={accessToken}
        onClose={() => setPhotoOrder(null)}
        onSaved={() => { setPhotoOrder(null); setNotice(PHOTO_SAVED_TEXT); void load("mine", "silent"); }}
      />
    </SafeAreaView>
  );
}

const SCOPE_EMPTY: Record<ShipperScope, { icon: LucideIcon; text: string }> = {
  available: { icon: Clock3, text: "Chưa có đơn chờ giao" },
  mine: { icon: Truck, text: "Bạn chưa nhận đơn nào" },
  history: { icon: Archive, text: "Chưa có đơn trong 30 ngày qua" },
};

const OrderCard = memo(function OrderCard({ order, scope, onOpen }: { order: ShipperOrder; scope: ShipperScope; onOpen: (order: ShipperOrder) => void }): React.JSX.Element {
  const distance = distanceText(order.distanceKm);
  const finished = order.status === "DELIVERED" || order.status === "FAILED";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${shortAddress(order.deliveryAddress)}${distance ? `, cách ${distance}` : ""}, ${itemCountText(order.itemCount)}, ${codText(order.codAmount)}, đặt lúc ${placedText(order.orderedAt)}. Xem chi tiết`}
      onPress={() => onOpen(order)}
      style={({ pressed }) => [local.card, pressed && local.pressed]}
    >
      <View style={local.cardTop}>
        <View style={local.addressRow}>
          <AppIcon icon={MapPin} size="sm" color={colors.primary} />
          <Text style={local.address} numberOfLines={2}>{shortAddress(order.deliveryAddress)}</Text>
        </View>
        {distance ? <View style={local.distance}><AppIcon icon={Navigation} size="sm" color={colors.primary} /><Text style={local.distanceText}>{distance}</Text></View> : null}
      </View>
      <View style={local.cardBottom}>
        <Text style={local.meta}>{itemCountText(order.itemCount)} · {placedText(order.orderedAt)}</Text>
        {finished && scope === "history" ? (
          <View style={[local.chip, order.status === "DELIVERED" ? local.chipSuccess : local.chipDanger]}>
            <AppIcon icon={order.status === "DELIVERED" ? PackageCheck : RefreshCw} size="sm" color={order.status === "DELIVERED" ? colors.success : colors.danger} />
            <Text style={[local.chipText, { color: order.status === "DELIVERED" ? colors.success : colors.danger }]}>{order.status === "DELIVERED" ? "Đã giao" : "Không giao được"}</Text>
          </View>
        ) : (
          <View style={local.cod}><AppIcon icon={Banknote} size="sm" color={colors.text} /><Text style={local.codText}>{codText(order.codAmount)}</Text></View>
        )}
      </View>
      {order.status === "SHIPPING" && order.receiverPhone ? (
        // One tap: a normal phone call (tel:), no in-app calling.
        <Pressable accessibilityRole="button" accessibilityLabel={`Gọi ${order.receiverName ?? "người nhận"}`} onPress={() => void Linking.openURL(telUrl(order.receiverPhone as string))}
          style={({ pressed }) => [local.cardCall, pressed && local.pressed]}>
          <AppIcon icon={Phone} size="sm" color={colors.primaryText} />
          <Text style={local.cardCallText}>Gọi {order.receiverName ?? "người nhận"}</Text>
        </Pressable>
      ) : null}
    </Pressable>
  );
});

const Gap = (): React.JSX.Element => <View style={{ height: spacing.md }} />;

/** "Chụp ảnh" with several SHIPPING orders: which one the photo is for. */
function PickOrderSheet({ orders, onClose, onPick }: { orders: ShipperOrder[] | null; onClose: () => void; onPick: (order: ShipperOrder) => void }): React.JSX.Element {
  return (
    <Modal transparent animationType="fade" visible={orders !== null} onRequestClose={onClose}>
      <View style={local.sheetBackdrop}>
        <Pressable accessibilityRole="button" accessibilityLabel="Đóng" onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={local.sheet} accessibilityViewIsModal>
          <Text style={local.sheetTitle} accessibilityRole="header">Chụp ảnh giao hàng cho đơn nào?</Text>
          {(orders ?? []).map((order) => (
            <Pressable key={order.id} accessibilityRole="button" accessibilityLabel={`${shortAddress(order.deliveryAddress)}, ${codText(order.codAmount)}`} onPress={() => onPick(order)} style={({ pressed }) => [local.pickRow, pressed && local.pressed]}>
              <AppIcon icon={MapPin} size="sm" color={colors.primary} />
              <View style={local.headerText}>
                <Text style={local.address} numberOfLines={2}>{shortAddress(order.deliveryAddress)}</Text>
                <Text style={local.meta}>{order.receiverName ?? "Người nhận"} · {codText(order.codAmount)}{order.hasDeliveryPhoto ? " · đã có ảnh" : ""}</Text>
              </View>
            </Pressable>
          ))}
          <Pressable accessibilityRole="button" onPress={onClose} style={local.sheetCancel}><Text style={local.sheetCancelText}>Hủy</Text></Pressable>
        </View>
      </View>
    </Modal>
  );
}

function StateView({ icon, text, action, onAction }: { icon: LucideIcon; text: string; action?: string; onAction?: () => void }): React.JSX.Element {
  return (
    <View style={local.state}>
      <View style={local.stateIcon}><AppIcon icon={icon} size="lg" color={colors.primary} /></View>
      <Text style={local.stateText}>{text}</Text>
      {action && onAction ? <Pressable accessibilityRole="button" onPress={onAction} style={local.stateButton}><Text style={local.stateButtonText}>{action}</Text></Pressable> : null}
    </View>
  );
}

function Skeleton(): React.JSX.Element {
  const pulse = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.55, duration: 600, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <View style={{ gap: spacing.md }} accessible accessibilityLabel="Đang tải đơn hàng">
      {[0, 1, 2].map((index) => (
        <View key={index} style={local.card}>
          <Animated.View style={[local.block, { width: "70%", height: 16, opacity: pulse }]} />
          <Animated.View style={[local.block, { width: "45%", height: 12, opacity: pulse, marginTop: spacing.sm }]} />
          <View style={[local.cardBottom, { marginTop: spacing.md }]}>
            <Animated.View style={[local.block, { width: 90, height: 12, opacity: pulse }]} />
            <Animated.View style={[local.block, { width: 110, height: 18, opacity: pulse }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

const local = StyleSheet.create({
  screen: { backgroundColor: colors.background, flex: 1 },
  header: { alignItems: "center", backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: 1, flexDirection: "row", gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  headerIcon: { alignItems: "center", backgroundColor: colors.primarySoft, borderRadius: radius.pill, height: 40, justifyContent: "center", width: 40 },
  headerText: { flex: 1, minWidth: 0 },
  headerTitle: { ...textStyles.label },
  headerSub: { ...textStyles.caption },
  tabs: { backgroundColor: colors.surface, paddingBottom: spacing.sm, paddingHorizontal: spacing.lg },
  content: { alignSelf: "center", maxWidth: 720, padding: spacing.lg, width: "100%" },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, padding: spacing.lg },
  pressed: { opacity: 0.75 },
  cardTop: { alignItems: "flex-start", flexDirection: "row", gap: spacing.sm, justifyContent: "space-between" },
  addressRow: { alignItems: "flex-start", flex: 1, flexDirection: "row", gap: spacing.xs, minWidth: 0 },
  address: { ...textStyles.label, flex: 1 },
  distance: { alignItems: "center", backgroundColor: colors.primarySoft, borderRadius: radius.pill, flexDirection: "row", gap: 4, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  distanceText: { ...textStyles.caption, color: colors.primary, fontWeight: "700" },
  cardBottom: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginTop: spacing.sm },
  meta: { ...textStyles.bodySmall, color: colors.muted },
  cod: { alignItems: "center", flexDirection: "row", gap: spacing.xs },
  codText: { ...textStyles.subheading },
  chip: { alignItems: "center", borderRadius: radius.pill, flexDirection: "row", gap: 4, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  chipSuccess: { backgroundColor: colors.successSoft },
  chipDanger: { backgroundColor: colors.dangerSoft },
  chipText: { ...textStyles.caption, fontWeight: "700" },
  profileItem: { alignItems: "center", gap: 2, justifyContent: "center", minHeight: touchTarget, minWidth: touchTarget + 8 },
  profileText: { ...textStyles.labelSmall, color: colors.muted, fontSize: 12, lineHeight: 15 },
  cardCall: { alignItems: "center", alignSelf: "flex-start", backgroundColor: colors.success, borderRadius: radius.pill, flexDirection: "row", gap: spacing.xs, marginTop: spacing.md, minHeight: touchTarget, paddingHorizontal: spacing.lg },
  cardCallText: { ...textStyles.labelSmall, color: colors.primaryText },
  notice: { ...textStyles.bodySmall, backgroundColor: colors.primarySoft, borderRadius: radius.sm, color: colors.primary, marginBottom: spacing.md, padding: spacing.md },
  sheetBackdrop: { backgroundColor: colors.overlay, flex: 1, justifyContent: "flex-end" },
  sheet: { alignSelf: "center", backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, gap: spacing.sm, maxWidth: 720, padding: spacing.lg, width: "100%" },
  sheetTitle: { ...textStyles.subheading, marginBottom: spacing.xs },
  pickRow: { alignItems: "center", borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, flexDirection: "row", gap: spacing.sm, minHeight: 56, padding: spacing.md },
  sheetCancel: { alignItems: "center", justifyContent: "center", minHeight: touchTarget },
  sheetCancelText: { ...textStyles.labelSmall, color: colors.muted },
  inlineError: { ...textStyles.bodySmall, backgroundColor: colors.dangerSoft, borderRadius: radius.sm, color: colors.danger, marginBottom: spacing.md, padding: spacing.md },
  state: { alignItems: "center", gap: spacing.md, paddingVertical: spacing.xl * 2 },
  stateIcon: { alignItems: "center", backgroundColor: colors.primarySoft, borderRadius: radius.pill, height: 56, justifyContent: "center", width: 56 },
  stateText: { ...textStyles.body, color: colors.muted, textAlign: "center" },
  stateButton: { alignItems: "center", backgroundColor: colors.primary, borderRadius: radius.sm, justifyContent: "center", minHeight: touchTarget, paddingHorizontal: spacing.xl },
  stateButtonText: { ...textStyles.label, color: colors.primaryText },
  block: { backgroundColor: colors.border, borderRadius: radius.sm },
});
