import React from "react";
import { StyleSheet, Text, View } from "react-native";
import AppLogo from "../../components/AppLogo";
import { BRAND_COLORS } from "../../components/brandMark";
import { authBrandSizes, BRAND_NAME, type AuthBrandVariant } from "./authBrand";

/**
 * Centred brand block above the auth screens' titles: the logo, then the "SmartKitchen" wordmark (bold, primary green,
 * normal case). No tagline. Đăng nhập uses the large variant; Đăng ký and Quên mật khẩu the compact one.
 */
export default function AuthBrandHeader({ variant = "large" }: { variant?: AuthBrandVariant }): React.JSX.Element {
  const sizes = authBrandSizes(variant);
  return (
    <View style={[styles.block, { marginBottom: sizes.titleGap }]}>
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
