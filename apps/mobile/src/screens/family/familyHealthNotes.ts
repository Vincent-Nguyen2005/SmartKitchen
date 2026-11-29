/**
 * "Lưu ý của cả nhà" on the Gia đình page (pure; covered by familyHealthNotes.test.ts): the distinct allergies and
 * conditions of all members, from menu-service GET /api/menus/family-notes (the same family context the menu planner
 * uses). The server never says who has what; neither does this card. Each member edits their own in Hồ sơ sức khỏe.
 */
export type FamilyHealthNotes = { allergies: string[]; conditions: string[]; unavailable?: boolean };

export const FAMILY_NOTES_PATH = "/api/menus/family-notes";
export const FAMILY_NOTES_TITLE = "Lưu ý của cả nhà";

const list = (values: readonly string[] | undefined): string =>
  (values ?? []).map((value) => value.trim().toLocaleLowerCase("vi")).filter(Boolean).join(", ");

/**
 * "Dị ứng: hải sản, đậu phộng · Bệnh lý: cao huyết áp"; one part when only one kind exists; null (card hidden) when
 * there is nothing, when the notes could not be loaded, or when the profiles were unavailable.
 */
export const familyNotesText = (notes: FamilyHealthNotes | null | undefined): string | null => {
  if (!notes || notes.unavailable) return null;
  const parts = [
    list(notes.allergies) ? `Dị ứng: ${list(notes.allergies)}` : null,
    list(notes.conditions) ? `Bệnh lý: ${list(notes.conditions)}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
};
