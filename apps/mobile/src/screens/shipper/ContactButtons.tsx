import React from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { MessageSquareText, Phone } from "lucide-react-native";
import { AppIcon, colors, radius, spacing, textStyles, touchTarget } from "../../theme";
import { contactActions, pressContact, type ShipperOrder } from "./shipper";

type Props = {
  order: Pick<ShipperOrder, "receiverName" | "receiverPhone">;
  /** Cards in the list: lower buttons; the order detail: the full size. */
  compact?: boolean;
  /** The phone could not open its call / SMS app. */
  onFailed?: (message: string) => void;
};

/**
 * "Gọi" (primary green, tel:) and "Nhắn tin" (outlined, sms: with the prefilled text) side by side: the same two
 * buttons in the order detail and on Đang giao cards. They open the phone's own apps with one tap (no in-app calling)
 * and, inside a card, never open the order detail (pressContact stops the press there). Nothing without a phone.
 */
export default function ContactButtons({ order, compact = false, onFailed }: Props): React.JSX.Element | null {
  const actions = contactActions(order, Platform.OS);
  if (actions.length === 0) return null;
  return (
    <View style={[local.row, compact && local.compactRow]}>
      {actions.map((action) => (
        <Pressable
          key={action.kind}
          accessibilityRole="button"
          accessibilityLabel={action.accessibilityLabel}
          onPress={(event) => void pressContact(event, action, (url) => Linking.openURL(url), onFailed)}
          style={({ pressed }) => [action.kind === "call" ? local.call : local.sms, compact && local.compact, pressed && local.pressed]}
        >
          <AppIcon icon={action.kind === "call" ? Phone : MessageSquareText} size={compact ? "sm" : "md"} color={action.kind === "call" ? colors.primaryText : colors.primary} />
          <Text style={action.kind === "call" ? local.callText : local.smsText}>{action.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const local = StyleSheet.create({
  row: { flexDirection: "row", gap: spacing.sm },
  compactRow: { marginTop: spacing.md },
  call: { alignItems: "center", backgroundColor: colors.success, borderRadius: radius.sm, flex: 2, flexDirection: "row", gap: spacing.sm, justifyContent: "center", minHeight: 52 },
  callText: { ...textStyles.label, color: colors.primaryText },
  sms: { alignItems: "center", borderColor: colors.primary, borderRadius: radius.sm, borderWidth: 1, flex: 1, flexDirection: "row", gap: spacing.xs, justifyContent: "center", minHeight: 52 },
  smsText: { ...textStyles.labelSmall, color: colors.primary },
  compact: { minHeight: touchTarget },
  pressed: { opacity: 0.75 },
});
