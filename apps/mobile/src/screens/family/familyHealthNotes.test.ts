/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { FAMILY_NOTES_PATH, familyNotesText } from "./familyHealthNotes";

test("card text: 'Dị ứng: … · Bệnh lý: …' from the aggregated values, lower case", () => {
  assert.equal(familyNotesText({ allergies: ["Hải sản", "Đậu phộng"], conditions: ["Cao huyết áp"] }), "Dị ứng: hải sản, đậu phộng · Bệnh lý: cao huyết áp");
  assert.equal(familyNotesText({ allergies: ["Trứng"], conditions: [] }), "Dị ứng: trứng");
  assert.equal(familyNotesText({ allergies: [], conditions: ["Gout", "Tiểu đường"] }), "Bệnh lý: gout, tiểu đường");
});

test("hidden (null) when empty, unavailable or not loaded", () => {
  assert.equal(familyNotesText({ allergies: [], conditions: [] }), null);
  assert.equal(familyNotesText({ allergies: [" "], conditions: [] }), null);
  assert.equal(familyNotesText({ allergies: ["Trứng"], conditions: [], unavailable: true }), null);
  assert.equal(familyNotesText(null), null);
  assert.equal(familyNotesText(undefined), null);
});

test("read from menu-service's aggregated endpoint (no per-member data)", () => {
  assert.equal(FAMILY_NOTES_PATH, "/api/menus/family-notes");
});
