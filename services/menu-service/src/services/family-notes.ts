import type { Request, Response } from "express";
import type { MenuOwner } from "./menu.service";
import type { FamilyContext, ContextOwner } from "./family-context";

/**
 * "Lưu ý của cả nhà" (Gia đình page): the DISTINCT allergies and conditions of all family members, from the same
 * family context the menu planner uses (family-service members + nutrition-service health profiles; cached, last
 * known context when a service is down). Nothing per member: no names, ids, counts or order — the values are merged
 * case-insensitively and sorted alphabetically, so the answer never shows who has what. Only for the caller's own
 * family (resolved from their identity; a user without a family gets 404).
 */
export type FamilyNotes = { allergies: string[]; conditions: string[]; unavailable?: true };

const distinctSorted = (values: Iterable<string>): string[] => {
  const byKey = new Map<string, string>();
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.normalize("NFC").toLocaleLowerCase("vi");
    if (!byKey.has(key)) byKey.set(key, value.normalize("NFC"));
  }
  return [...byKey.entries()].sort((left, right) => left[0].localeCompare(right[0], "vi")).map(([, value]) => value);
};

/** Merges every member's allergies and conditions into two distinct, sorted lists (no member attribution). */
export const aggregateFamilyNotes = (members: ReadonlyArray<{ allergies: readonly string[]; conditions: readonly string[] }>): Pick<FamilyNotes, "allergies" | "conditions"> => ({
  allergies: distinctSorted(members.flatMap((member) => member.allergies)),
  conditions: distinctSorted(members.flatMap((member) => member.conditions)),
});

type Deps = {
  /** The caller's user id (x-user-id from the gateway) or null. */
  userId: (request: Request) => string | null;
  resolveOwner: (userId: string) => Promise<MenuOwner>;
  loadContext: (owner: ContextOwner) => Promise<FamilyContext>;
  onError: (error: unknown, response: Response) => void;
};

/** GET /family-notes: { allergies, conditions } for the caller's family; 401 without a user, 404 without a family. */
export const createFamilyNotesHandler = (deps: Deps) => async (request: Request, response: Response): Promise<void> => {
  const userId = deps.userId(request);
  if (!userId) { response.status(401).json({ error: "Unauthorized" }); return; }
  try {
    const owner = await deps.resolveOwner(userId);
    if (!owner.familyId) { response.status(404).json({ error: "Bạn chưa có gia đình." }); return; }
    const context = await deps.loadContext({ userId: owner.userId, familyId: owner.familyId });
    const notes: FamilyNotes = aggregateFamilyNotes(context.members);
    // No profile could ever be loaded: say so instead of claiming the family has no allergies.
    if (context.missing) notes.unavailable = true;
    response.json(notes);
  } catch (error) {
    deps.onError(error, response);
  }
};
