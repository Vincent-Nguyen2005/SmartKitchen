import React from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AppLogo from "../../components/AppLogo";
import { BRAND_COLORS } from "../../components/brandMark";
import { authBrandSizes, authTopOffset, BRAND_NAME, type AuthBrandVariant } from "./authBrand";

/** The auth screens' top offset for this window (authTopOffset: 15 % of the height inside the safe area, 40–120 px). */
export function useAuthTopOffset(): number {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return authTopOffset(height - insets.top - insets.bottom);
}

/**
 * Centred brand block above the auth screens' titles: the logo, then the "SmartKitchen" wordmark (bold, primary green,
 * normal case). No tagline. Đăng nhập uses the large variant; Đăng ký and Quên mật khẩu the compact one.
 */
type Props = {
  variant?: AuthBrandVariant;
  /** Space below the block (default: the gap to the screen title). */
  bottomGap?: number;
  /**
   * A screen without a visible title (Đăng nhập): the block is announced as the screen's header with this label, so
   * screen readers still name the screen.
   */
  screenLabel?: string;
};

export default function AuthBrandHeader({ variant = "large", bottomGap, screenLabel }: Props): React.JSX.Element {
  const sizes = authBrandSizes(variant);
  return (
    <View
      style={[styles.block, { marginBottom: bottomGap ?? sizes.titleGap }]}
      accessible={screenLabel !== undefined}
      accessibilityRole={screenLabel !== undefined ? "header" : undefined}
      accessibilityLabel={screenLabel}
    >
      {/* The wordmark below names the app; the logo itself is decorative here. */}
      <AppLogo size={sizes.logo} accessibilityLabel="" />
      <Text style={[styles.wordmark, { fontSize: sizes.wordmark, lineHeight: Math.round(sizes.wordmark * 1.25), marginTop: sizes.logoGap }]}>
        {BRAND_NAME}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { alignItems: "center", alignSelf: "stretch" },
  wordmark: { color: BRAND_COLORS.primary, fontWeight: "700", textAlign: "center" },
});
