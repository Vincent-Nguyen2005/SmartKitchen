/**
 * The brand block of the auth screens (AuthBrandHeader.tsx): the logo centred with the "SmartKitchen" wordmark under
 * it. Pure values (no React Native), covered by authBrand.test.ts.
 */
export const BRAND_NAME = "SmartKitchen";

export type AuthBrandVariant = "large" | "compact";

/**
 * Đăng nhập: large (88 px logo, 24 px wordmark). Đăng ký / Quên mật khẩu have longer forms: compact (64 / 20).
 * 12 px from the logo to the wordmark, 28 px from the wordmark to the screen title (Đăng ký / Quên mật khẩu).
 * Đăng nhập has no title: 32 px from the wordmark straight to the email field (LOGIN_FORM_GAP).
 */
export const LOGIN_FORM_GAP = 32;

export const authBrandSizes = (variant: AuthBrandVariant): { logo: number; wordmark: number; logoGap: number; titleGap: number } =>
  variant === "large"
    ? { logo: 88, wordmark: 24, logoGap: 12, titleGap: 28 }
    : { logo: 64, wordmark: 20, logoGap: 12, titleGap: 28 };

/**
 * Top anchoring of the auth screens: the logo's top sits at AUTH_TOP_RATIO (15 %) of the available height (window
 * minus the safe-area insets) below the safe-area top, clamped to 40–120 px: around the upper fifth on normal phones,
 * clear of the notch on small ones. Free space goes below the form; the screens still scroll with the keyboard open.
 */
export const AUTH_TOP_RATIO = 0.15;
export const AUTH_TOP_MIN = 40;
export const AUTH_TOP_MAX = 120;
export const authTopOffset = (availableHeight: number): number =>
  Math.min(AUTH_TOP_MAX, Math.max(AUTH_TOP_MIN, Math.round(availableHeight * AUTH_TOP_RATIO)));

/** Đăng ký / Quên mật khẩu: what sits above their logo (content padding 24 + the 44 px "Quay lại" button). */
export const AUTH_BACK_BLOCK = 24 + 44;
/** The logo's top margin under "Quay lại", so it lands at the same offset as on Đăng nhập (at least 16 px below the button). */
export const brandMarginBelowBack = (offset: number): number => Math.max(16, offset - AUTH_BACK_BLOCK);
