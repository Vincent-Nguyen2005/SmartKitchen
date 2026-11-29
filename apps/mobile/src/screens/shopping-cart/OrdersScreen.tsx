import React, { memo, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Linking, Modal, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CheckCircle2, EyeOff, MapPin, Package, Phone, RefreshCw, Truck, X } from "lucide-react-native";
import { AppIcon, colors, IconButton, radius, spacing, textStyles, touchTarget, type LucideIcon } from "../../theme";
import { useConfirm } from "../../components/ConfirmDialog";
import { formatVnd } from "../../services/format";
import { amountText } from "./unitDisplay";
import { discountText } from "./checkoutSummary";
import { canCancel, canHideOrder, hideableSelection, hideConfirmTitle, ORDER_STATUS, ORDERS_FOOTER_TEXT, orderTime, sortOrders, type StatusTone } from "./orders";
import { NO_SELECTION, selectionReducer } from "./selection";
import { SelectionBar } from "../../components/SelectionBar";
import { shoppingApi, type Order } from "./shoppingApi";

/** focusOrderId: opened from an order notice; that order is scrolled to and highlighted. */
type Props = { visible: boolean; familyId: string; accessToken: string; onClose: () => void; onChanged?: () => void; focusOrderId?: string | null };

const TONES: Record<StatusTone, { background: string; text: string }> = {
  warning: { background: colors.warningSoft, text: colors.warning },
  primary: { background: colors.primarySoft, text: colors.primary },
  success: { background: colors.successSoft, text: colors.success },
  muted: { background: colors.background, text: colors.muted },
  danger: { background: colors.dangerSoft, text: colors.danger },
};

/**
 * "Đơn hàng" (Giỏ hàng header): the family's delivery orders with status, address, items and total (cash on delivery).
 * "Đã đặt" first, then "Đang giao", then finished orders, newest first in each; finished orders leave the list 7 days
 * after their final status (they stay in Chi tiêu, footer line). "Hủy đơn" while the order still waits for a shipper.
 * Long press a finished order: selection mode (like Thông báo; only finished orders can be selected) with "Ẩn" →
 * "Ẩn N đơn khỏi danh sách?" hides them from this user's own list (server-side, per user; nothing is deleted).
 */
export default function OrdersScreen({ visible, familyId, accessToken, onClose, onChanged, focusOrderId = null }: Props): React.JSX.Element {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const [selection, dispatch] = useReducer(selectionReducer, NO_SELECTION);
  const [hiding, setHiding] = useState(false);
  const list = useRef<FlatList<Order>>(null);
  const focusIndex = focusOrderId && orders ? orders.findIndex((order) => order.id === focusOrderId) : -1;
  // Once per opening: scroll the notice's order into view after the list rendered.
  useEffect(() => {
    if (!visible || focusIndex < 0) return undefined;
    const timer = setTimeout(() => list.current?.scrollToIndex({ index: focusIndex, animated: true, viewPosition: 0.1 }), 150);
    return () => clearTimeout(timer);
  }, [visible, focusIndex]);

  const load = useCallback(async (refresh = false) => {
    if (refresh) setRefreshing(true);
    setError(null);
    try {
      setOrders(sortOrders((await shoppingApi.orders(accessToken, familyId)).items));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không tải được đơn hàng.");
    } finally {
      setRefreshing(false);
    }
  }, [accessToken, familyId]);
  useEffect(() => { if (visible) { setOrders(null); dispatch({ type: "exit" }); void load(); } }, [visible, load]);

  // Only finished orders take part in selection; a long press on another order does nothing.
  const longPress = useCallback((order: Order) => { if (canHideOrder(order.status)) dispatch({ type: "longPress", id: order.id }); }, []);
  const tap = useCallback((order: Order) => { if (canHideOrder(order.status)) dispatch({ type: "tap", id: order.id }); }, []);
  const selectedIds = hideableSelection(selection.ids, orders ?? []);

  const hide = async () => {
    if (selectedIds.length === 0 || hiding) return;
    if (!(await confirm({ title: hideConfirmTitle(selectedIds.length), message: "Đơn vẫn có trong Chi tiêu; chỉ ẩn khỏi danh sách của bạn.", confirmLabel: "Ẩn", cancelLabel: "Hủy" }))) return;
    setHiding(true);
    try {
      const { hidden } = await shoppingApi.hideOrders(accessToken, familyId, selectedIds);
      setOrders((current) => current?.filter((order) => !hidden.includes(order.id)) ?? current);
      dispatch({ type: "exit" });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Chưa ẩn được đơn.");
    } finally {
      setHiding(false);
    }
  };

  const cancel = useCallback(async (order: Order) => {
    const ok = await confirm({ title: "Hủy đơn hàng?", message: `Đơn ${orderTime(order.purchasedAt)} (${formatVnd(order.total)}) sẽ bị hủy và các món "Đang giao" được bỏ khỏi Kho.`, cancelLabel: "Giữ đơn", confirmLabel: "Hủy đơn", destructive: true });
    if (!ok) return;
    setBusyId(order.id);
    try {
      const { order: updated } = await shoppingApi.cancelOrder(accessToken, familyId, order.id);
      setOrders((current) => (current ? sortOrders(current.map((entry) => (entry.id === updated.id ? updated : entry))) : current));
      onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Chưa hủy được đơn.");
      void load();
    } finally {
      setBusyId(null);
    }
  }, [accessToken, confirm, familyId, load, onChanged]);

  return (
    // Android back: leave selection mode first, then close.
    <Modal animationType="slide" visible={visible} onRequestClose={() => (selection.active ? dispatch({ type: "exit" }) : onClose())}>
      <SafeAreaView style={local.screen} edges={["top", "bottom", "left", "right"]}>
        <View style={local.topBar}>
          <IconButton icon={X} accessibilityLabel="Đóng Đơn hàng" onPress={onClose} />
          <Text style={local.title} accessibilityRole="header">Đơn hàng</Text>
          <View style={local.spacer} />
        </View>
        {orders === null && !error ? (
          <View style={local.center}><ActivityIndicator color={colors.primary} /></View>
        ) : (
          <FlatList
            ref={list}
            data={orders ?? []}
            keyExtractor={(order) => order.id}
            renderItem={({ item }) => (
              <OrderCard order={item} busy={busyId === item.id} onCancel={cancel} highlighted={item.id === focusOrderId}
                selecting={selection.active} selected={selection.ids.includes(item.id)} onLongPress={longPress} onTap={tap} />
            )}
            // Rows have different heights: on a miss, jump near it by an estimate, then retry.
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
              setTimeout(() => list.current?.scrollToIndex({ index, animated: true, viewPosition: 0.1 }), 120);
            }}
            contentContainerStyle={local.content}
            ListHeaderComponent={error ? <Text style={local.error} accessibilityRole="alert">{error}</Text> : undefined}
            ListEmptyComponent={error ? <StateView icon={RefreshCw} text="Không tải được đơn hàng" action="Thử lại" onAction={() => void load()} /> : <StateView icon={Package} text="Chưa có đơn hàng" />}
            ListFooterComponent={orders ? <Text style={local.footer}>{ORDERS_FOOTER_TEXT}</Text> : undefined}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={colors.primary} colors={[colors.primary]} />}
            showsVerticalScrollIndicator={false}
          />
        )}
        {selection.active ? (
          <SelectionBar state={{ active: true, count: selectedIds.length, busy: hiding, canAdd: selectedIds.length > 0 }}
            onExit={() => dispatch({ type: "exit" })} onAdd={() => void hide()} actionLabel="Ẩn" actionIcon={EyeOff} />
        ) : null}
        {dialog}
      </SafeAreaView>
    </Modal>
  );
}

type CardProps = {
  order: Order;
  busy: boolean;
  onCancel: (order: Order) => void;
  highlighted?: boolean;
  selecting: boolean;
  selected: boolean;
  onLongPress: (order: Order) => void;
  onTap: (order: Order) => void;
};

const OrderCard = memo(function OrderCard({ order, busy, onCancel, highlighted = false, selecting, selected, onLongPress, onTap }: CardProps): React.JSX.Element {
  const status = ORDER_STATUS[order.status];
  const tone = TONES[status.tone];
  const hideable = canHideOrder(order.status);
  return (
    <Pressable
      // Long press a finished order: selection mode; while selecting, a tap toggles finished orders only.
      onLongPress={hideable ? () => onLongPress(order) : undefined}
      onPress={selecting && hideable ? () => onTap(order) : undefined}
      // Only a selectable card is one accessible element; otherwise its own buttons stay reachable (Hủy đơn, Gọi).
      accessible={selecting && hideable}
      accessibilityRole={selecting && hideable ? "checkbox" : undefined}
      accessibilityLabel={selecting && hideable ? `Đơn ${orderTime(order.purchasedAt)}, ${status.label}` : undefined}
      accessibilityState={selecting && hideable ? { checked: selected } : undefined}
      style={[local.card, highlighted && local.cardHighlighted, selected && local.cardSelected, selecting && !hideable && local.cardLocked]}
    >
      <View style={local.cardHeader}>
        <Text style={local.cardTime}>{orderTime(order.purchasedAt)}</Text>
        <View style={local.headerRight}>
          {selecting && hideable ? <AppIcon icon={CheckCircle2} size="sm" color={selected ? colors.primary : colors.border} /> : null}
          <View style={[local.chip, { backgroundColor: tone.background }]}><Text style={[local.chipText, { color: tone.text }]}>{status.label}</Text></View>
        </View>
      </View>
      {order.deliveryAddress ? (
        <View style={local.addressRow}>
          <AppIcon icon={MapPin} size="sm" color={colors.muted} />
          <Text style={local.address} numberOfLines={2}>{order.deliveryAddress}</Text>
        </View>
      ) : null}
      <Text style={local.items} numberOfLines={2}>
        {order.items.map((line) => `${line.name} ${amountText(line.quantity, line.unit, line.unitLabel)}`).join(" · ")}
      </Text>
      {order.shipper?.name || order.shipper?.phone ? (
        <View style={local.shipperRow}>
          <AppIcon icon={Truck} size="sm" color={colors.primary} />
          <Text style={local.shipperText} numberOfLines={1}>Người giao: {order.shipper.name ?? "—"}{order.shipper.phone ? ` · ${order.shipper.phone}` : ""}</Text>
          {order.shipper.phone && order.status === "SHIPPING" ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`Gọi người giao hàng ${order.shipper.name ?? ""}`} onPress={() => void Linking.openURL(`tel:${(order.shipper?.phone ?? "").replace(/[^\d+]/g, "")}`)} style={local.callButton}>
              <AppIcon icon={Phone} size="sm" color={colors.primary} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {order.status === "FAILED" && order.failReason ? <Text style={local.failReason}>Lý do: {order.failReason}</Text> : null}
      {order.discountAmount && order.promotionName ? (
        <View style={local.promoRows}>
          <View style={local.promoRow}><Text style={local.promoLabel}>Tạm tính</Text><Text style={local.promoAmount}>{formatVnd(order.subtotal ?? order.total)}</Text></View>
          <View style={local.promoRow}>
            <Text style={local.promoLabel} numberOfLines={2}>Khuyến mãi: {order.promotionName}</Text>
            <Text style={[local.promoAmount, local.promoDiscount]}>{discountText(order.discountAmount)}</Text>
          </View>
        </View>
      ) : null}
      <View style={local.cardFooter}>
        <View>
          <Text style={local.total}>{formatVnd(order.total)}</Text>
          <Text style={local.cod}>Thanh toán khi nhận hàng</Text>
        </View>
        {canCancel(order.status) ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Hủy đơn ${orderTime(order.purchasedAt)}`} disabled={busy} onPress={() => onCancel(order)} style={[local.cancel, busy && local.disabled]}>
            {busy ? <ActivityIndicator color={colors.danger} /> : <Text style={local.cancelText}>Hủy đơn</Text>}
          </Pressable>
        ) : null}
      </View>
    </Pressable>
  );
});

function StateView({ icon, text, action, onAction }: { icon: LucideIcon; text: string; action?: string; onAction?: () => void }): React.JSX.Element {
  return (
    <View style={local.state}>
      <View style={local.stateIcon}><AppIcon icon={icon} size="lg" color={colors.primary} /></View>
      <Text style={local.stateText}>{text}</Text>
      {action && onAction ? <Pressable accessibilityRole="button" onPress={onAction} style={local.stateButton}><Text style={local.stateButtonText}>{action}</Text></Pressable> : null}
    </View>
  );
}

const local = StyleSheet.create({
  screen: { backgroundColor: colors.background, flex: 1 },
  topBar: { alignItems: "center", backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: 1, flexDirection: "row", paddingHorizontal: spacing.xs, paddingVertical: spacing.xs },
  title: { ...textStyles.subheading, flex: 1, textAlign: "center" },
  spacer: { width: touchTarget },
  center: { alignItems: "center", flex: 1, justifyContent: "center" },
  content: { alignSelf: "center", gap: spacing.md, maxWidth: 720, padding: spacing.lg, width: "100%" },
  card: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, gap: spacing.sm, padding: spacing.lg },
  promoRows: { gap: 2 },
  promoRow: { alignItems: "center", flexDirection: "row", gap: spacing.md, justifyContent: "space-between" },
  promoLabel: { ...textStyles.bodySmall, color: colors.muted, flex: 1, minWidth: 0 },
  promoAmount: { ...textStyles.bodySmall, textAlign: "right" },
  promoDiscount: { color: colors.success, fontWeight: "700" },
  // The order a tapped notice is about.
  cardHighlighted: { backgroundColor: colors.primarySoft, borderColor: colors.primary, borderWidth: 2, margin: -1 },
  cardHeader: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  headerRight: { alignItems: "center", flexDirection: "row", gap: spacing.sm },
  cardSelected: { borderColor: colors.primary, borderWidth: 2, margin: -1 },
  // Active orders while selecting: visibly not selectable.
  cardLocked: { opacity: 0.55 },
  footer: { ...textStyles.caption, color: colors.muted, paddingVertical: spacing.md, textAlign: "center" },
  cardTime: { ...textStyles.label },
  chip: { borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  chipText: { ...textStyles.caption, fontWeight: "700" },
  addressRow: { alignItems: "flex-start", flexDirection: "row", gap: spacing.xs },
  address: { ...textStyles.bodySmall, color: colors.muted, flex: 1 },
  items: { ...textStyles.bodySmall },
  failReason: { ...textStyles.bodySmall, color: colors.danger },
  shipperRow: { alignItems: "center", backgroundColor: colors.primarySoft, borderRadius: radius.sm, flexDirection: "row", gap: spacing.sm, paddingLeft: spacing.sm },
  shipperText: { ...textStyles.bodySmall, flex: 1 },
  callButton: { alignItems: "center", justifyContent: "center", minHeight: touchTarget, minWidth: touchTarget },
  cardFooter: { alignItems: "center", borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row", justifyContent: "space-between", paddingTop: spacing.sm },
  total: { ...textStyles.subheading },
  cod: { ...textStyles.caption },
  cancel: { alignItems: "center", borderColor: colors.danger, borderRadius: radius.sm, borderWidth: 1, justifyContent: "center", minHeight: touchTarget, paddingHorizontal: spacing.lg },
  cancelText: { ...textStyles.labelSmall, color: colors.danger },
  disabled: { opacity: 0.6 },
  error: { ...textStyles.bodySmall, backgroundColor: colors.dangerSoft, borderRadius: radius.sm, color: colors.danger, padding: spacing.md },
  state: { alignItems: "center", gap: spacing.md, paddingVertical: spacing.xl * 2 },
  stateIcon: { alignItems: "center", backgroundColor: colors.primarySoft, borderRadius: radius.pill, height: 56, justifyContent: "center", width: 56 },
  stateText: { ...textStyles.body, color: colors.muted },
  stateButton: { alignItems: "center", backgroundColor: colors.primary, borderRadius: radius.sm, justifyContent: "center", minHeight: touchTarget, paddingHorizontal: spacing.xl },
  stateButtonText: { ...textStyles.label, color: colors.primaryText },
});
