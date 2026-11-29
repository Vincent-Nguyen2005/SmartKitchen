import { timingSafeEqual } from "node:crypto";
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import type { PrismaClient } from "../../node_modules/.prisma/client-menu";
import { breakfastToday, type EnsureDay } from "../services/breakfast-today";
import { FamilyLookupError, lookupMemberships, type MembershipLookup } from "../services/family-client";
import type { MenuOwner } from "../services/menu.service";
import { weekProductUsage } from "../services/week-product-usage";

/** Service-to-service only: x-api-key = INTERNAL_API_KEY. The gateway answers 404 for /internal/*. */
export const requireInternalKey = (req: Request, res: Response, next: NextFunction): void => {
  const expected = process.env.INTERNAL_API_KEY;
  const supplied = req.get("x-api-key") || "";
  if (!expected || expected.length < 32) {
    res.status(503).json({ error: "INTERNAL_NOT_CONFIGURED", message: "Internal API key is not configured" });
    return;
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(403).json({ error: "FORBIDDEN", message: "Invalid internal API key" });
    return;
  }
  next();
};

type UsageClient = Pick<PrismaClient, "menuItem" | "removedDish">;
type InternalClient = UsageClient & Pick<PrismaClient, "menu">;

/**
 * Before recipe-service deletes a dish: how many saved menu items (any family, past or future) and dislike-history
 * rows point at the recipe id. Saved AI dishes keep their own copy of the dish (no recipe id), so they never block.
 */
export const recipeUsageHandler = (client: UsageClient): RequestHandler => async (req, res, next) => {
  try {
    const recipeId = String(req.params.recipeId ?? "").trim();
    if (!recipeId || recipeId.length > 64) {
      res.status(400).json({ error: "VALIDATION_ERROR", message: "Invalid recipe id" });
      return;
    }
    const [menuItems, removedDishes] = await Promise.all([
      client.menuItem.count({ where: { recipeId } }),
      client.removedDish.count({ where: { recipeId } }),
    ]);
    res.json({ menuItems, removedDishes });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /internal/breakfast-today { userIds: string[] (1-500) } -> { day, items: [{ userId, dishes: string[] }] }:
 * today's (Vietnam day) family breakfast dish names, for notification-service's 07:00 morning push. Users without a
 * family are left out. 400 for a bad body, 503 when family-service cannot answer.
 */
export const breakfastTodayHandler = (client: Pick<PrismaClient, "menu">, lookup?: MembershipLookup, ensureDay?: EnsureDay): RequestHandler => async (req, res, next) => {
  const userIds = (req.body as { userIds?: unknown } | undefined)?.userIds;
  if (!Array.isArray(userIds) || userIds.length === 0 || userIds.length > 500 || !userIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "userIds must be 1-500 ids" });
    return;
  }
  try {
    res.json(await breakfastToday(userIds as string[], client, { lookup, ensureDay }));
  } catch (error) {
    if (error instanceof FamilyLookupError) {
      res.status(503).json({ error: "FAMILY_UNAVAILABLE", message: "Family lookup is unavailable" });
      return;
    }
    next(error);
  }
};

/**
 * GET /internal/week-product-usage -> { week: { from, to }, items: [{ name, households }] }: anonymous counts of how
 * many households' menus use each ingredient this week (admin-service daily deals). No ids are returned.
 */
export const weekProductUsageHandler = (client: Pick<PrismaClient, "menu">): RequestHandler => async (_req, res, next) => {
  try {
    res.json(await weekProductUsage(client));
  } catch (error) {
    next(error);
  }
};

const ID = /^[0-9A-Za-z-]{1,64}$/;

/**
 * POST /internal/family-changed { familyId?, userIds? } -> 202 { owners }: family-service (a member joined / left /
 * was removed) and nutrition-service (a profile or health selection changed) tell menu-service; the saved menus of
 * each affected family (or personal owner) are checked at once (allergens replaced right away, other changes after a
 * quiet period: menu-sync.ts). Answers before the work is done; a failure is logged (counts only).
 */
export const familyChangedHandler = (onChange: (owner: MenuOwner) => Promise<unknown>, lookup: MembershipLookup = lookupMemberships): RequestHandler => async (req, res) => {
  const body = (req.body ?? {}) as { familyId?: unknown; userIds?: unknown };
  const familyId = typeof body.familyId === "string" && ID.test(body.familyId) ? body.familyId : null;
  const userIds = Array.isArray(body.userIds) ? body.userIds.filter((id): id is string => typeof id === "string" && ID.test(id)).slice(0, 100) : [];
  if ((body.familyId !== undefined && body.familyId !== null && !familyId) || (!familyId && userIds.length === 0)) {
    res.status(400).json({ error: "VALIDATION_ERROR", message: "familyId or userIds required" });
    return;
  }
  const owners = new Map<string, MenuOwner>();
  if (familyId) owners.set(`family:${familyId}`, { userId: "", familyId });
  try {
    const memberships = userIds.length > 0 ? await lookup(userIds) : [];
    for (const userId of userIds) {
      const membership = memberships.find((entry) => entry.userId === userId);
      if (membership) owners.set(`family:${membership.familyId}`, { userId, familyId: membership.familyId, memberCount: membership.memberCount });
      else owners.set(`user:${userId}`, { userId, familyId: null });
    }
  } catch {
    if (owners.size === 0) { res.status(503).json({ error: "FAMILY_UNAVAILABLE", message: "Family lookup is unavailable" }); return; }
  }
  res.status(202).json({ owners: owners.size });
  for (const owner of owners.values()) {
    onChange(owner).catch((error) => console.warn(`[menu-service] family change sync failed: ${error instanceof Error ? error.message : String(error)}`));
  }
};

export type InternalOptions = { onFamilyChanged?: (owner: MenuOwner) => Promise<unknown>; ensureDay?: EnsureDay; lookup?: MembershipLookup };

export const createInternalRouter = (client: InternalClient, options: InternalOptions = {}): Router => {
  const router = Router();
  router.use(requireInternalKey);
  router.get("/recipes/:recipeId/usage", recipeUsageHandler(client));
  router.post("/breakfast-today", breakfastTodayHandler(client, options.lookup, options.ensureDay));
  if (options.onFamilyChanged) router.post("/family-changed", familyChangedHandler(options.onFamilyChanged, options.lookup));
  router.get("/week-product-usage", weekProductUsageHandler(client));
  return router;
};
