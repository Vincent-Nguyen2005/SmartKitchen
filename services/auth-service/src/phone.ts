/**
 * Vietnamese mobile numbers (pure; covered by update-me.test.ts). Spaces, dots and dashes are ignored; +84 / 84 become
 * a leading 0, so every stored number has one form: 0xxxxxxxxx (10 digits, mobile prefixes 03/05/07/08/09, 02x).
 */
const VN_MOBILE = /^0(?:3|5|7|8|9|2\d)\d{8}$/;

/** "+84 901.234.567" → "0901234567"; null when it is not a Vietnamese mobile number. */
export function normalizeVnPhone(value: string): string | null {
  const compact = value.trim().replace(/[\s.-]/g, "");
  const local = compact.startsWith("+84") ? `0${compact.slice(3)}` : /^84\d{9}$/.test(compact) ? `0${compact.slice(2)}` : compact;
  return VN_MOBILE.test(local) ? local : null;
}

/** Forms an older row may still hold for the same number (stored before normalization): for the uniqueness check. */
export const phoneVariants = (normalized: string): string[] => [normalized, `+84${normalized.slice(1)}`, `84${normalized.slice(1)}`];

export const PHONE_TAKEN_MESSAGE = "Số điện thoại đã được sử dụng";
export const PHONE_INVALID_MESSAGE = "Số điện thoại không hợp lệ";
