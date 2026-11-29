/**
 * Upper bound of a Kho row's quantity (QA 2026-11, L3): the same maximum as one cart line in Đi chợ
 * (shopping-list-service validators: quantity max 1 000 000). Checked on create, update and every merge
 * ("Cộng thêm", delivered purchases).
 */
export const MAX_KHO_QUANTITY = 1_000_000;
export const KHO_QUANTITY_TOO_LARGE_MESSAGE = "Số lượng tối đa là 1.000.000.";
export const KHO_MERGE_TOO_LARGE_MESSAGE = "Cộng thêm sẽ vượt quá số lượng tối đa 1.000.000. Hãy nhập số nhỏ hơn hoặc thêm một dòng mới.";

/** Whether adding `added` to a row holding `current` stays within the limit. */
export const fitsKhoLimit = (current: number, added: number): boolean => current + added <= MAX_KHO_QUANTITY;
