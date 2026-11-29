/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { AutoSaveState } from "../../services/autoSave";
import { createNotesSaver, NOTES_SAVE_FAILED_TEXT, notesProblem, notesStatusText, type NotesUpdate } from "./familyNotes";

const setup = (options: { initial?: string[]; fail?: () => boolean } = {}) => {
  const sent: NotesUpdate[] = [];
  const states: AutoSaveState[] = [];
  const saver = createNotesSaver({
    initial: options.initial ?? ["ăn chay"],
    save: async (update) => {
      if (options.fail?.()) throw new Error("HTTP 500");
      sent.push(update);
    },
    onState: (state) => states.push(state),
  });
  return { saver, sent, states };
};

test("adding a tag saves at once, with only the dietary notes (no household rules)", async () => {
  const { saver, sent, states } = setup();
  assert.equal(await saver.change(["ăn chay", "không cay"]), true);
  assert.deepEqual(sent, [{ defaultDietaryRestrictions: ["ăn chay", "không cay"] }]);
  assert.ok(!("householdRules" in sent[0]));
  assert.deepEqual(states.map((state) => notesStatusText(state)), ["Đang lưu…", "Đã lưu"]);
});

test("removing a tag saves at once; an unchanged list is never sent", async () => {
  const { saver, sent } = setup({ initial: ["ăn chay", "ít dầu mỡ"] });
  await saver.change(["ít dầu mỡ"]);
  await saver.change(["ít dầu mỡ"]);
  assert.deepEqual(sent, [{ defaultDietaryRestrictions: ["ít dầu mỡ"] }]);
});

test("a failed save shows an inline Vietnamese error and the next change retries", async () => {
  let failing = true;
  const { saver, sent } = setup({ fail: () => failing });
  assert.equal(await saver.change(["ăn chay", "không cay"]), false);
  assert.equal(saver.state().status, "error");
  assert.equal(saver.state().error, NOTES_SAVE_FAILED_TEXT);
  assert.equal(notesStatusText(saver.state()), null, "the error is shown on its own line, not as a status");
  failing = false;
  assert.equal(await saver.change(["ăn chay", "không cay", "ít đường"]), true);
  assert.deepEqual(sent, [{ defaultDietaryRestrictions: ["ăn chay", "không cay", "ít đường"] }]);
});

test("limits: 30 notes of at most 80 characters, checked before anything is sent", async () => {
  assert.equal(notesProblem(["a"]), null);
  assert.match(notesProblem(Array.from({ length: 31 }, (_, index) => `tag ${index}`)) ?? "", /Tối đa 30 lưu ý/);
  assert.match(notesProblem(["x".repeat(81)]) ?? "", /80 ký tự/);
  const { saver, sent } = setup();
  assert.equal(await saver.change(["x".repeat(81)]), false);
  assert.deepEqual(sent, []);
});

test("quick add then remove: both saved in order, the last list wins", async () => {
  const { saver, sent } = setup({ initial: [] });
  const first = saver.change(["ăn chay"]);
  const second = saver.change([]);
  await Promise.all([first, second]);
  assert.deepEqual(sent.at(-1), { defaultDietaryRestrictions: [] });
});
