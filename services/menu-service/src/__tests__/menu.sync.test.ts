import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "../../node_modules/.prisma/client-menu";
import type { FamilyContext } from "../services/family-context";
import { defaultMealTargets, type MemberHealth } from "../services/family-health";
import { breakfastToday } from "../services/breakfast-today";
import { familyChangedHandler } from "../routes/internal.route";
import { AUTO_FILL_MAX_DAYS, createMenuSync, fillableDays, healthKey, type GenerateRequest } from "../services/menu-sync";
import type { MenuOwner, RecipeCandidate } from "../services/menu.service";

const NOW = new Date("2026-11-25T03:00:00.000Z"); // Wednesday 25 Nov, 10:00 in Vietnam
const member = (userId: string, extra: Partial<MemberHealth> = {}): MemberHealth => ({ userId, name: null, allergies: [], conditions: [], mealTargets: defaultMealTargets(), ...extra });
const recipe = (id: string, ingredient: string, allergens: string[] = []) => ({ id, details: [{ name: ingredient }], allergens }) as unknown as RecipeCandidate;
const RECIPES = [recipe("r-shrimp", "Tôm", ["tôm"]), recipe("r-pork", "Thịt heo"), recipe("r-egg", "Trứng gà")];

type Saved = { id: string; userId: string; startDate: Date; healthKey: string | null; healthUnavailable: boolean; items: Array<{ recipeId: string | null }> };
const day = (date: string, recipeIds: string[], key: string | null, id = `m-${date}`): Saved =>
  ({ id, userId: "u-owner", startDate: new Date(`${date}T00:00:00.000Z`), healthKey: key, healthUnavailable: false, items: recipeIds.map((recipeId) => ({ recipeId })) });

/** Menu sync over an in-memory family: saved days, a context, and a generator that records what it was asked. */
const setup = (options: { members: MemberHealth[]; saved: Saved[]; degraded?: boolean; debounceMs?: number }) => {
  const state = { members: options.members, saved: options.saved, degraded: options.degraded ?? false };
  const generated: GenerateRequest[] = [];
  const stamped: string[] = [];
  const client = {
    menu: {
      // Only today and later (the sync asks with startDate >= today): past days are never even read.
      findMany: async ({ where }: { where: { startDate: { gte: Date } } }) => state.saved.filter((menu) => menu.startDate >= where.startDate.gte),
      updateMany: async ({ where }: { where: { id: { in: string[] } } }) => { stamped.push(...where.id.in); return { count: where.id.in.length }; },
    },
  } as unknown as Pick<PrismaClient, "menu">;
  const sync = createMenuSync({
    client,
    loadContext: async () => ({ members: state.members, degraded: state.degraded }) as FamilyContext,
    generate: async (request) => {
      generated.push(request);
      // A re-planned / generated day now carries the current key.
      const key = healthKey(request.health);
      for (const date of request.days) {
        state.saved = state.saved.filter((menu) => menu.startDate.toISOString().slice(0, 10) !== date);
        state.saved.push(day(date, ["r-pork"], key, `new-${date}-${generated.length}`));
      }
      return request.days;
    },
    recipes: async () => RECIPES,
    now: () => NOW,
    debounceMs: options.debounceMs ?? 40,
    log: () => undefined,
  });
  return { sync, state, generated, stamped };
};
const owner: MenuOwner = { userId: "u-owner", familyId: "f-1", memberCount: 2 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("healthKey: same family → same key (order / case ignored); allergy, condition, kcal target or members change it", () => {
  const base = [member("a", { allergies: ["Tôm", "đậu phộng"] }), member("b")];
  const key = healthKey({ members: base });
  assert.equal(healthKey({ members: [member("b"), member("a", { allergies: ["ĐẬU PHỘNG", "tôm "] })] }), key);
  assert.notEqual(healthKey({ members: [member("a", { allergies: ["Tôm"] }), member("b")] }), key);
  assert.notEqual(healthKey({ members: [...base.slice(0, 1), member("b", { conditions: ["Tiểu đường"] })] }), key);
  assert.notEqual(healthKey({ members: [base[0], member("b", { mealTargets: { breakfast: 600, lunch: 900, dinner: 800 } })] }), key);
  assert.notEqual(healthKey({ members: [...base, member("c")] }), key);
  assert.equal(healthKey({ members: [], missing: true }), "missing");
  assert.equal(healthKey(undefined), null);
});

test("fillableDays: the range clipped to today .. today + 13 (past days never generated)", () => {
  assert.deepEqual(fillableDays("2026-11-23", "2026-11-27", "2026-11-25"), ["2026-11-25", "2026-11-26", "2026-11-27"]);
  assert.equal(fillableDays("2026-11-01", "2026-12-31", "2026-11-25").length, AUTO_FILL_MAX_DAYS);
  assert.deepEqual(fillableDays("2026-11-01", "2026-11-20", "2026-11-25"), []);
});

test("a new allergy: days with that allergen are re-planned before the read answers; other changed days wait for the quiet period", async () => {
  const before = [member("u-owner"), member("u-kid")];
  const oldKey = healthKey({ members: before });
  const { sync, state, generated } = setup({
    members: [member("u-owner"), member("u-kid", { allergies: ["Tôm"] })],
    saved: [day("2026-11-24", ["r-shrimp"], oldKey), day("2026-11-25", ["r-shrimp", "r-egg"], oldKey), day("2026-11-26", ["r-pork"], oldKey), day("2026-11-27", ["r-shrimp"], oldKey)],
  });
  const result = await sync.ensure(owner);
  assert.equal(result.replannedNow, 2);
  assert.deepEqual(generated[0].days, ["2026-11-25", "2026-11-27"]); // yesterday (24th) untouched
  assert.equal(generated[0].replace, true);
  assert.equal(result.scheduled, 1);
  // Nothing with shrimp is left from today on.
  const future = state.saved.filter((menu) => menu.startDate >= new Date("2026-11-25T00:00:00Z"));
  assert.equal(future.some((menu) => menu.items.some((item) => item.recipeId === "r-shrimp")), false);
  // After the quiet period the remaining changed day (26th) follows too; the past day still never changes.
  await wait(80);
  assert.deepEqual(generated[1]?.days, ["2026-11-26"]);
  assert.equal(state.saved.find((menu) => menu.id === "m-2026-11-24")?.items[0].recipeId, "r-shrimp");
  sync.cancelAll();
});

test("a member joins / a profile changes: re-planned once after a burst of changes (debounced), with the new member count", async () => {
  const oldKey = healthKey({ members: [member("u-owner")] });
  const { sync, state, generated } = setup({ members: [member("u-owner")], saved: [day("2026-11-25", ["r-pork"], oldKey), day("2026-11-26", ["r-egg"], oldKey)], debounceMs: 60 });
  state.members = [member("u-owner"), member("u-new")];
  await sync.changed(owner);
  state.members = [member("u-owner", { mealTargets: { breakfast: 450, lunch: 700, dinner: 600 } }), member("u-new")];
  await sync.changed(owner);
  await wait(20);
  await sync.changed(owner);
  assert.equal(generated.length, 0); // nothing yet: still inside the quiet period
  assert.equal(sync.pending(), 1);
  await wait(120);
  assert.equal(generated.length, 1);
  assert.deepEqual(generated[0].days, ["2026-11-25", "2026-11-26"]);
  assert.equal(generated[0].owner.memberCount, 2);
  assert.equal(generated[0].health.members.length, 2);
  // Up to date now: another check changes nothing.
  const again = await sync.ensure(owner);
  assert.deepEqual([again.replannedNow, again.scheduled], [0, 0]);
  sync.cancelAll();
});

test("a read generates the missing days of its range (no Theo tuần needed); existing and past days are left alone", async () => {
  const key = healthKey({ members: [member("u-owner")] });
  const { sync, generated } = setup({ members: [member("u-owner")], saved: [day("2026-11-26", ["r-pork"], key)] });
  const result = await sync.ensure(owner, { days: ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"], authorization: "Bearer t" });
  assert.equal(result.filled, 2);
  assert.deepEqual(generated[0].days, ["2026-11-25", "2026-11-27"]);
  assert.equal(generated[0].replace, false);
  assert.equal(generated[0].authorization, "Bearer t");
  sync.cancelAll();
});

test("degraded context (family / nutrition service down): nothing is re-planned; older menus without a key are stamped once if safe", async () => {
  const oldKey = healthKey({ members: [member("u-owner")] });
  const degraded = setup({ members: [member("u-owner", { allergies: ["Tôm"] })], saved: [day("2026-11-25", ["r-shrimp"], oldKey)], degraded: true });
  const result = await degraded.sync.ensure(owner);
  assert.deepEqual([result.replannedNow, result.scheduled, result.degraded], [0, 0, true]);

  const legacy = setup({ members: [member("u-owner", { allergies: ["Tôm"] })], saved: [day("2026-11-25", ["r-pork"], null), day("2026-11-26", ["r-shrimp"], null)] });
  const checked = await legacy.sync.ensure(owner);
  assert.deepEqual(legacy.stamped, ["m-2026-11-25"]); // safe: stamped, not re-planned
  assert.deepEqual(legacy.generated[0].days, ["2026-11-26"]); // the allergen day is replaced at once
  assert.equal(checked.scheduled, 0);
  legacy.sync.cancelAll();
});

test("morning breakfast push: each family's today is prepared first (one call per family)", async () => {
  const ensured: Array<{ familyId: string; day: string }> = [];
  const client = { menu: { findMany: async () => [] } } as unknown as Pick<PrismaClient, "menu">;
  const lookup = async () => [
    { userId: "a", familyId: "f-1", role: "OWNER" as const, memberCount: 2 },
    { userId: "b", familyId: "f-1", role: "MEMBER" as const, memberCount: 2 },
    { userId: "c", familyId: "f-2", role: "OWNER" as const, memberCount: 1 },
  ];
  const result = await breakfastToday(["a", "b", "c"], client, { lookup, now: NOW, ensureDay: async (who, today) => { ensured.push({ familyId: who.familyId, day: today }); } });
  assert.deepEqual(ensured, [{ familyId: "f-1", day: "2026-11-25" }, { familyId: "f-2", day: "2026-11-25" }]);
  assert.equal(result.items.length, 3);
});

test("POST /internal/family-changed: answers 202 at once and syncs each affected owner; bad bodies are 400", async () => {
  const seen: MenuOwner[] = [];
  const handler = familyChangedHandler(async (who) => { seen.push(who); }, async () => [{ userId: "u-1", familyId: "f-9", role: "MEMBER", memberCount: 3 }]);
  const respond = () => {
    const response = { statusCode: 0, body: undefined as unknown, status(code: number) { this.statusCode = code; return this; }, json(body: unknown) { this.body = body; return this; } };
    return response;
  };
  const ok = respond();
  await handler({ body: { familyId: "f-old", userIds: ["u-1", "u-2"] } } as never, ok as never, () => undefined);
  assert.equal(ok.statusCode, 202);
  assert.deepEqual(seen.map((who) => who.familyId ?? `user:${who.userId}`).sort(), ["f-9", "f-old", "user:u-2"]);
  const bad = respond();
  await handler({ body: {} } as never, bad as never, () => undefined);
  assert.equal(bad.statusCode, 400);
});
