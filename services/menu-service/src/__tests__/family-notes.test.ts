import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { aggregateFamilyNotes, createFamilyNotesHandler } from "../services/family-notes";
import type { FamilyContext } from "../services/family-context";
import type { MenuOwner } from "../services/menu.service";

const member = (userId: string, name: string, allergies: string[], conditions: string[]) =>
  ({ userId, name, allergies, conditions, mealTargets: { breakfast: 500, lunch: 800, dinner: 700 } });

test("aggregation: distinct (case-insensitive), sorted, nothing per member", () => {
  const notes = aggregateFamilyNotes([
    member("u1", "QA An", ["Hải sản", "Đậu phộng"], ["Cao huyết áp"]),
    member("u2", "QA Bình", ["hải sản", " Trứng "], []),
    member("u3", "QA Chi", [], ["Cao huyết áp", "Tiểu đường"]),
  ]);
  assert.deepEqual(notes, { allergies: ["Đậu phộng", "Hải sản", "Trứng"], conditions: ["Cao huyết áp", "Tiểu đường"] });
  assert.deepEqual(Object.keys(notes).sort(), ["allergies", "conditions"]);
  // The order of members never changes the answer (it cannot hint who has what).
  const reversed = aggregateFamilyNotes([
    member("u3", "QA Chi", [], ["Tiểu đường", "Cao huyết áp"]),
    member("u2", "QA Bình", ["Trứng", "hải sản"], []),
    member("u1", "QA An", ["Đậu phộng", "Hải sản"], ["Cao huyết áp"]),
  ]);
  assert.deepEqual(reversed.allergies.map((value) => value.toLocaleLowerCase("vi")), notes.allergies.map((value) => value.toLocaleLowerCase("vi")));
  assert.deepEqual(reversed.conditions, notes.conditions);
});

test("aggregation: empty when nobody has allergies or conditions", () => {
  assert.deepEqual(aggregateFamilyNotes([member("u1", "QA An", [], []), member("u2", "QA Bình", ["  "], [])]), { allergies: [], conditions: [] });
  assert.deepEqual(aggregateFamilyNotes([]), { allergies: [], conditions: [] });
});

type Sent = { status: number; body: unknown };
const call = async (options: { userId?: string; owner?: MenuOwner; context?: FamilyContext; resolveFails?: boolean }) => {
  const sent: Sent = { status: 200, body: undefined };
  const loaded: Array<{ userId: string; familyId: string | null }> = [];
  const response = { status(code: number) { sent.status = code; return this; }, json(body: unknown) { sent.body = body; return this; } } as unknown as Response;
  const request = { header: (name: string) => (name === "x-user-id" ? options.userId : undefined) } as unknown as Request;
  const handler = createFamilyNotesHandler({
    userId: (req) => req.header("x-user-id")?.trim() || null,
    resolveOwner: async () => { if (options.resolveFails) throw new Error("family-service down"); return options.owner as MenuOwner; },
    loadContext: async (owner) => { loaded.push(owner); return options.context as FamilyContext; },
    onError: (_error, res) => { res.status(503).json({ error: "unavailable" }); },
  });
  await handler(request, response);
  return { sent, loaded };
};

test("authorization: only a signed-in family member, and only their own family", async () => {
  assert.equal((await call({})).sent.status, 401);
  const alone = await call({ userId: "u9", owner: { userId: "u9", familyId: null } });
  assert.equal(alone.sent.status, 404);
  assert.deepEqual(alone.loaded, [], "no health data is read for a user without a family");
  const context: FamilyContext = { degraded: false, members: [member("u1", "QA An", ["Hải sản"], []), member("u2", "QA Bình", [], ["Gout"])] };
  const ok = await call({ userId: "u1", owner: { userId: "u1", familyId: "f1", memberCount: 2 }, context });
  assert.equal(ok.sent.status, 200);
  assert.deepEqual(ok.loaded, [{ userId: "u1", familyId: "f1" }], "the family resolved from the caller, never from the request");
  assert.deepEqual(ok.sent.body, { allergies: ["Hải sản"], conditions: ["Gout"] });
  const text = JSON.stringify(ok.sent.body);
  for (const leak of ["u1", "u2", "QA An", "QA Bình", "memberCount", "userId", "name"]) assert.ok(!text.includes(leak), leak);
  assert.equal((await call({ userId: "u1", resolveFails: true })).sent.status, 503);
});

test("no profile could ever be loaded: marked unavailable instead of 'no allergies'", async () => {
  const { sent } = await call({ userId: "u1", owner: { userId: "u1", familyId: "f1" }, context: { degraded: true, missing: true, members: [member("u1", "QA An", [], [])] } });
  assert.deepEqual(sent.body, { allergies: [], conditions: [], unavailable: true });
});
