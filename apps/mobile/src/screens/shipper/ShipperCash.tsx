import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, FlatList, Modal, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChevronLeft, ChevronRight, PackageCheck, RefreshCw, User, X } from "lucide-react-native";
import { AppIcon, colors, IconButton, radius, spacing, textStyles, touchTarget } from "../../theme";
import { SegmentTabs } from "../../components/SegmentTabs";
import { formatVnd } from "../../services/format";
import { canGoNext, CASH_PERIODS, cashRangeText, cashTitle, deliveredCountText, placedText, type CashPeriod, type ShipperCash as Cash } from "./shipper";
import { shipperApi, shipperErrorText } from "./shipperApi";

type Props = { visible: boolean; accessToken: string | null; onClose: () => void };

/**
 * "Tiền thu": the cash collected on delivery that the shipper hands over to the company (not income). Header "Tiền đã
 * thu hôm nay" with the amount and "<n> đơn đã giao"; Hôm nay / 7 ngày / Tháng này with ‹ › (Vietnam days, delivered
 * orders by delivery time); the delivered orders (time, receiver, COD amount). The server returns the caller's own
 * orders only, with the same rule as Quản trị › Doanh thu, so the totals match that shipper's row there.
 */
export default function ShipperCash({ visible, accessToken, onClose }: Props): React.JSX.Element {
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [period, setPeriod] = useState<CashPeriod>("today");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<Cash | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(async (mode: "load" | "refresh" = "load") => {
    const id = ++requestId.current;
    if (mode === "refresh") setRefreshing(true);
    else setData(null);
    setError(null);
    try {
      const next = await api.cash(period, offset);
      if (id === requestId.current) setData(next);
    } catch (caught) {
      if (id === requestId.current) setError(shipperErrorText(caught, "load"));
    } finally {
      if (id === requestId.current) setRefreshing(false);
    }
  }, [api, period, offset]);
  useEffect(() => { if (visible) void load(); }, [visible, load]);

  const choosePeriod = (next: CashPeriod) => { setPeriod(next); setOffset(0); };

  return (
    <Modal animationType="slide" visible={visible} onRequestClose={onClose} onShow={() => { setPeriod("today"); setOffset(0); }}>
      <SafeAreaView style={local.screen} edges={["top", "bottom", "left", "right"]}>
        <View style={local.topBar}>
          <IconButton icon={X} accessibilityLabel="Đóng tiền thu" onPress={onClose} />
          <Text style={local.title} accessibilityRole="header">Tiền thu</Text>
          <View style={local.spacer} />
        </View>
        <View style={local.controls}>
          <SegmentTabs<CashPeriod> options={CASH_PERIODS} value={period} onChange={choosePeriod} />
          <View style={local.stepper}>
            <IconButton icon={ChevronLeft} accessibilityLabel="Kỳ trước" onPress={() => setOffset((value) => value - 1)} />
            <Text style={local.range} accessibilityLiveRegion="polite">{data ? cashRangeText(data.period) : " "}</Text>
            <IconButton icon={ChevronRight} accessibilityLabel="Kỳ sau" disabled={!canGoNext(offset)} color={canGoNext(offset) ? colors.text : colors.border} onPress={() => setOffset((value) => Math.min(0, value + 1))} />
          </View>
        </View>
        <FlatList
          data={data?.deliveries ?? []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={local.content}
          ListHeaderComponent={data ? (
            <View style={local.summary} accessible accessibilityLabel={`${cashTitle(data.period)}: ${formatVnd(data.total).replace("đ", " đồng")}, ${deliveredCountText(data.orders)}`}>
              <Text style={local.summaryLabel}>{cashTitle(data.period)}</Text>
              <Text style={local.amount}>{formatVnd(data.total)}</Text>
              <View style={local.inline}><AppIcon icon={PackageCheck} size="sm" color={colors.success} /><Text style={local.count}>{deliveredCountText(data.orders)}</Text></View>
              <Text style={local.hint}>Tiền thu hộ khi giao hàng (COD), nộp lại cho công ty.</Text>
            </View>
          ) : undefined}
          renderItem={({ item }) => (
            <View style={local.row} accessible accessibilityLabel={`${placedText(item.deliveredAt)}, ${item.receiverName ?? "Người nhận"}, ${formatVnd(item.amount).replace("đ", " đồng")}`}>
              <Text style={local.time}>{placedText(item.deliveredAt)}</Text>
              <View style={[local.inline, local.flex]}><AppIcon icon={User} size="sm" color={colors.muted} /><Text style={local.receiver} numberOfLines={1}>{item.receiverName ?? "Người nhận"}</Text></View>
              <Text style={local.rowAmount}>{formatVnd(item.amount)}</Text>
            </View>
          )}
          ItemSeparatorComponent={() => <View style={local.separator} />}
          ListEmptyComponent={!data && !error ? <CashSkeleton /> : error ? (
            <View style={local.state}>
              <AppIcon icon={RefreshCw} size="lg" color={colors.primary} />
              <Text style={local.stateText}>{error}</Text>
              <Pressable accessibilityRole="button" onPress={() => void load()} style={local.retry}><Text style={local.retryText}>Thử lại</Text></Pressable>
            </View>
          ) : <Text style={local.empty}>Chưa có đơn đã giao trong kỳ này.</Text>}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load("refresh")} tintColor={colors.primary} colors={[colors.primary]} />}
          showsVerticalScrollIndicator={false}
        />
      </SafeAreaView>
    </Modal>
  );
}

function CashSkeleton(): React.JSX.Element {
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
    <View style={{ gap: spacing.md }} accessible accessibilityLabel="Đang tải tiền thu">
      <View style={local.summary}>
        <Animated.View style={[local.block, { width: 160, height: 14, opacity: pulse }]} />
        <Animated.View style={[local.block, { width: 200, height: 32, opacity: pulse }]} />
        <Animated.View style={[local.block, { width: 110, height: 14, opacity: pulse }]} />
      </View>
      {[0, 1, 2].map((index) => <Animated.View key={index} style={[local.block, { height: 44, opacity: pulse }]} />)}
    </View>
  );
}

const local = StyleSheet.create({
  screen: { backgroundColor: colors.background, flex: 1 },
  topBar: { alignItems: "center", backgroundColor: colors.surface, borderBottomColor: colors.border, borderBottomWidth: 1, flexDirection: "row", paddingHorizontal: spacing.xs, paddingVertical: spacing.xs },
  title: { ...textStyles.subheading, flex: 1, textAlign: "center" },
  spacer: { width: touchTarget },
  controls: { alignSelf: "center", backgroundColor: colors.surface, gap: spacing.xs, maxWidth: 720, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, width: "100%" },
  stepper: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  range: { ...textStyles.label, flex: 1, textAlign: "center" },
  content: { alignSelf: "center", gap: 0, maxWidth: 720, padding: spacing.lg, width: "100%" },
  summary: { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, gap: spacing.xs, marginBottom: spacing.md, padding: spacing.lg },
  summaryLabel: { ...textStyles.label, color: colors.muted },
  amount: { ...textStyles.heading, color: colors.primary, fontSize: 32, lineHeight: 40 },
  count: { ...textStyles.label, color: colors.success },
  hint: { ...textStyles.caption },
  inline: { alignItems: "center", flexDirection: "row", gap: spacing.xs },
  flex: { flex: 1, minWidth: 0 },
  row: { alignItems: "center", backgroundColor: colors.surface, flexDirection: "row", gap: spacing.md, minHeight: 52, paddingHorizontal: spacing.md },
  separator: { backgroundColor: colors.border, height: StyleSheet.hairlineWidth },
  time: { ...textStyles.bodySmall, color: colors.muted, minWidth: 96 },
  receiver: { ...textStyles.bodySmall, flex: 1 },
  rowAmount: { ...textStyles.label },
  state: { alignItems: "center", gap: spacing.md, paddingVertical: spacing.xl },
  stateText: { ...textStyles.body, color: colors.muted, textAlign: "center" },
  retry: { alignItems: "center", backgroundColor: colors.primary, borderRadius: radius.sm, justifyContent: "center", minHeight: touchTarget, paddingHorizontal: spacing.xl },
  retryText: { ...textStyles.label, color: colors.primaryText },
  empty: { ...textStyles.body, color: colors.muted, paddingVertical: spacing.xl, textAlign: "center" },
  block: { backgroundColor: colors.border, borderRadius: radius.sm },
});
