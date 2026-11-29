/**
 * "Lưu ý ăn uống" in Cài đặt gia đình (pure, no React Native; covered by familyNotes.test.ts): the tags save by
 * themselves right after each add / remove (services/autoSave.ts, no "Lưu cài đặt" button), with a small
 * "Đang lưu… / Đã lưu" status and an inline error that keeps the tags as typed.
 *
 * Only `defaultDietaryRestrictions` is sent. `householdRules` ("Quy ước gia đình") is no longer shown or sent: the
 * stored values and the API field stay as they are (dormant; nothing else reads them).
 */
import { createAutoSaver, FieldError, type AutoSaveState } from "../../services/autoSave";

export const MAX_NOTES = 30;
export const MAX_NOTE_LENGTH = 80;
export const NOTES_SAVE_FAILED_TEXT = "Không lưu được lưu ý ăn uống. Vui lòng thử lại.";

/** Same limits as family-service (30 tags, 80 characters each); null when the tags are fine. */
export const notesProblem = (tags: readonly string[]): string | null =>
  tags.length > MAX_NOTES || tags.some((tag) => tag.length > MAX_NOTE_LENGTH)
    ? `Tối đa ${MAX_NOTES} lưu ý, mỗi lưu ý không quá ${MAX_NOTE_LENGTH} ký tự.`
    : null;

export type NotesUpdate = { defaultDietaryRestrictions: string[] };

/** One saver per screen: change(tags) saves at once; a change during a save is saved right after it. */
export const createNotesSaver = (options: {
  initial: string[];
  save: (update: NotesUpdate) => Promise<void>;
  onState?: (state: AutoSaveState) => void;
}) => {
  const saver = createAutoSaver<string[]>({
    initial: options.initial,
    onState: options.onState,
    save: async (tags) => {
      const problem = notesProblem(tags);
      if (problem) throw new FieldError(problem, "notes");
      try {
        await options.save({ defaultDietaryRestrictions: [...tags] });
      } catch {
        throw new FieldError(NOTES_SAVE_FAILED_TEXT, "notes");
      }
    },
  });
  return {
    /** A tag was added or removed: save now. */
    change: (tags: string[]) => saver.saveNow(tags),
    state: saver.state,
  };
};

/** The small status line: "Đang lưu…", "Đã lưu", or nothing (errors are shown on their own line). */
export const notesStatusText = (state: AutoSaveState): string | null =>
  state.status === "saving" || state.status === "pending" ? "Đang lưu…" : state.status === "saved" ? "Đã lưu" : null;
