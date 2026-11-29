import { PeriodType, type PrismaClient } from "../../node_modules/.prisma/client-menu";
import { forgetFamilyContext, loadFamilyContext, type ContextOwner, type FamilyContext } from "./family-context";
import { familyAllergic, type FamilyHealth } from "./family-health";
import { healthKey } from "./health-key";
import { vnDay } from "./kho-suggest";
import { generateDays, getRecipes, menuScope, recentlyRemoved, type MenuOwner, type RecipeCandidate } from "./menu.service";

/**
 * Saved menus follow the family (QA report 2026-11, finding M1).
 *
 * - Every generated menu stores `healthKey`: a fingerprint of the health context it was planned for (members,
 *   allergies, conditions, meal kcal targets from weight / height / age / sex / activity).
 * - ensureMenus(owner, days) compares today's and later DAY menus with the current context:
 *   - a day holding a dish one of the members is now allergic to is re-planned AT ONCE (before the read answers), so
 *     an allergen never stays in a future saved menu;
 *   - other changed days (a member joined / left, new weight, a condition) are re-planned after a quiet period
 *     (REPLAN_DEBOUNCE_MS, restarted by every new change: a burst of edits re-plans once);
 *   - past days are never touched; a degraded context (family / nutrition service down) re-plans nothing.
 *   - menus from before this change (no key) are checked once for allergens and then stamped, not re-planned.
 * - ensureMenus also generates the missing days of the range a read needs (Lịch, Cần mua tuần này, the morning
 *   breakfast push), today through at most AUTO_FILL_MAX_DAYS ahead, so nobody has to open Theo tuần first.
 * - family-service / nutrition-service call POST /internal/family-changed after a membership or profile change; that
 *   clears the cached context and runs the same check (routes/internal.route.ts).
 * Work for one family is serialized (one at a time). Logs counts only.
 */
const numberEnv = (key: string, fallback: number): number => {
  const value = Number(process.env[key]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};
export const REPLAN_DEBOUNCE_MS = numberEnv("MENU_REPLAN_DEBOUNCE_MS", 30_000);
/** Days generated on a read: today and the next 13 (the same two weeks Theo tuần can generate at once). */
export const AUTO_FILL_MAX_DAYS = 14;
const dayOf = (date: Date): string => date.toISOString().slice(0, 10);
const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
const plusDays = (day: string, days: number): string => dayOf(new Date(dateOf(day).getTime() + days * 86_400_000));

/** Days from..to (inclusive), clipped to today .. today + AUTO_FILL_MAX_DAYS - 1 (pure). */
export function fillableDays(from: string, to: string, today: string): string[] {
  const start = from > today ? from : today;
  const last = plusDays(today, AUTO_FILL_MAX_DAYS - 1);
  const end = to < last ? to : last;
  const days: string[] = [];
  for (let day = start; day <= end; day = plusDays(day, 1)) days.push(day);
  return days;
}

export type GenerateRequest = { owner: MenuOwner; health: FamilyHealth; days: string[]; replace: boolean; authorization?: string };
type SavedDay = { id: string; userId: string; startDate: Date; healthKey: string | null; healthUnavailable: boolean; items: Array<{ recipeId: string | null }> };

export type SyncDeps = {
  client: Pick<PrismaClient, "menu">;
  loadContext: (owner: ContextOwner) => Promise<FamilyContext>;
  generate: (request: GenerateRequest) => Promise<unknown[]>;
  recipes: () => Promise<RecipeCandidate[]>;
  now: () => Date;
  debounceMs: number;
  log: (message: string) => void;
};

export type SyncResult = { replannedNow: number; scheduled: number; stamped: number; filled: number; degraded: boolean };
export type EnsureOptions = { days?: string[]; authorization?: string; applyAll?: boolean };

const ownerKey = (owner: ContextOwner): string => (owner.familyId ? `family:${owner.familyId}` : `user:${owner.userId}`);

export function createMenuSync(deps: SyncDeps) {
  const locks = new Map<string, Promise<unknown>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const serialized = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const previous = locks.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const settled = run.catch(() => undefined);
    locks.set(key, settled);
    void settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
    return run;
  };

  /** Re-plan the remaining changed days once the family has been quiet for debounceMs (each call restarts it). */
  const schedule = (owner: MenuOwner): void => {
    const key = ownerKey(owner);
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      timers.delete(key);
      ensure(owner, { applyAll: true }).catch((error) => deps.log(`[menu-service] scheduled re-plan failed: ${String(error instanceof Error ? error.message : error)}`));
    }, deps.debounceMs);
    timer.unref?.();
    timers.set(key, timer);
  };

  /** Ids of the given menus that contain a dish the family is allergic to now (dishes without a recipe id: none). */
  const allergenMenus = async (menus: SavedDay[], health: FamilyHealth): Promise<Set<string>> => {
    if (menus.length === 0 || !health.members.some((member) => member.allergies.length > 0)) return new Set();
    const byId = new Map((await deps.recipes()).map((recipe) => [recipe.id, recipe]));
    const unsafe = new Set<string>();
    for (const menu of menus) {
      if (menu.items.some((item) => {
        const recipe = item.recipeId ? byId.get(item.recipeId) : undefined;
        return recipe ? familyAllergic({ ingredients: recipe.details, allergens: recipe.allergens }, health) : false;
      })) unsafe.add(menu.id);
    }
    return unsafe;
  };

  function ensure(owner: MenuOwner, options: EnsureOptions = {}): Promise<SyncResult> {
    return serialized(ownerKey(owner), async () => {
      const result: SyncResult = { replannedNow: 0, scheduled: 0, stamped: 0, filled: 0, degraded: false };
      const today = vnDay(deps.now());
      const context = await deps.loadContext(owner);
      result.degraded = context.degraded;
      const health: FamilyHealth = { members: context.members, ...(context.missing ? { missing: true } : {}) };
      const key = healthKey(health);
      const saved = await deps.client.menu.findMany({
        where: { ...menuScope(owner), periodType: PeriodType.DAY, startDate: { gte: dateOf(today) } },
        select: { id: true, userId: true, startDate: true, healthKey: true, healthUnavailable: true, items: { select: { recipeId: true } } },
      }) as SavedDay[];
      // The member who generates: the caller, else the creator of a saved day, else a family member.
      const planner: MenuOwner = {
        ...owner,
        userId: owner.userId || saved[0]?.userId || context.members[0]?.userId || "",
        ...(owner.familyId ? { memberCount: context.missing ? owner.memberCount : Math.max(1, context.members.length) } : {}),
      };

      if (!context.degraded && key) {
        const stale = saved.filter((menu) => menu.healthKey !== key);
        const legacy = stale.filter((menu) => menu.healthKey === null && !menu.healthUnavailable);
        const unsafe = await allergenMenus(stale, health);
        const urgent = stale.filter((menu) => unsafe.has(menu.id));
        if (urgent.length > 0) {
          await deps.generate({ owner: planner, health, days: urgent.map((menu) => dayOf(menu.startDate)), replace: true, authorization: options.authorization });
          result.replannedNow += urgent.length;
        }
        const safeLegacy = legacy.filter((menu) => !unsafe.has(menu.id));
        if (safeLegacy.length > 0) {
          await deps.client.menu.updateMany({ where: { id: { in: safeLegacy.map((menu) => menu.id) } }, data: { healthKey: key } });
          result.stamped = safeLegacy.length;
        }
        const legacyIds = new Set(legacy.map((menu) => menu.id));
        const changed = stale.filter((menu) => !unsafe.has(menu.id) && !legacyIds.has(menu.id));
        if (changed.length > 0) {
          if (options.applyAll) {
            await deps.generate({ owner: planner, health, days: changed.map((menu) => dayOf(menu.startDate)), replace: true, authorization: options.authorization });
            result.replannedNow += changed.length;
          } else {
            schedule(planner);
            result.scheduled = changed.length;
          }
        }
      }

      const have = new Set(saved.map((menu) => dayOf(menu.startDate)));
      const window = new Set(fillableDays(today, plusDays(today, AUTO_FILL_MAX_DAYS - 1), today));
      const missing = [...new Set(options.days ?? [])].filter((day) => window.has(day) && !have.has(day)).sort();
      if (missing.length > 0) {
        result.filled = (await deps.generate({ owner: planner, health, days: missing, replace: false, authorization: options.authorization })).length;
      }
      if (result.replannedNow || result.scheduled || result.stamped || result.filled) {
        deps.log(`[menu-service] menus synced: re-planned ${result.replannedNow}, scheduled ${result.scheduled}, stamped ${result.stamped}, generated ${result.filled}`);
      }
      return result;
    });
  }

  return {
    ensure,
    /** A membership / profile change: forget the cached context, then check now (allergens) and schedule the rest. */
    changed: (owner: MenuOwner): Promise<SyncResult> => {
      forgetFamilyContext(owner);
      return ensure(owner);
    },
    pending: (): number => timers.size,
    cancelAll: (): void => { for (const timer of timers.values()) clearTimeout(timer); timers.clear(); },
  };
}

export type MenuSync = ReturnType<typeof createMenuSync>;
export { healthKey };

/** Generation with the service's own rules; without the caller's token the Kho is not read (empty Kho). */
export async function generateForSync(request: GenerateRequest, client: PrismaClient): Promise<unknown[]> {
  const removed = await recentlyRemoved(request.owner, client).catch(() => ({ recipeIds: new Set<string>(), names: new Set<string>() }));
  return generateDays({
    userId: request.owner.userId,
    owner: request.owner,
    health: request.health,
    days: request.days,
    familyId: request.owner.familyId ?? undefined,
    authorization: request.authorization,
    replace: request.replace,
    excludeRecipeIds: [...removed.recipeIds],
    ...(request.authorization ? {} : { inventoryItems: [] }),
  }, client);
}

let shared: MenuSync | undefined;
/** The process-wide instance (menu DB, real services). */
export function menuSync(client: PrismaClient): MenuSync {
  shared ??= createMenuSync({
    client,
    loadContext: (owner) => loadFamilyContext(owner),
    generate: (request) => generateForSync(request, client),
    recipes: () => getRecipes(),
    now: () => new Date(),
    debounceMs: REPLAN_DEBOUNCE_MS,
    log: (message) => console.log(message),
  });
  return shared;
}
