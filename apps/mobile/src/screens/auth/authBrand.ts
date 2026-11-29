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
