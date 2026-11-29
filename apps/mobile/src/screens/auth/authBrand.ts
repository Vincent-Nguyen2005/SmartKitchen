/**
 * The brand block of the auth screens (AuthBrandHeader.tsx): the logo centred with the "SmartKitchen" wordmark under
 * it. Pure values (no React Native), covered by authBrand.test.ts.
 */
export const BRAND_NAME = "SmartKitchen";

export type AuthBrandVariant = "large";

/**
 * Đăng nhập (the only auth screen with the brand block): 88 px logo, 24 px wordmark, 12 px between them, and
 * LOGIN_FORM_GAP (40 px) from the wordmark to the email field.
 */
export const LOGIN_FORM_GAP = 40;

export const authBrandSizes = (_variant: AuthBrandVariant = "large"): { logo: number; wordmark: number; logoGap: number; titleGap: number } =>
  ({ logo: 88, wordmark: 24, logoGap: 12, titleGap: 28 });
