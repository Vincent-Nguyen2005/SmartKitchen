import { createHash } from "node:crypto";
import type { FamilyHealth } from "./family-health";

/** Stored on menus planned without any family health data (defaults): always re-planned once real data arrives. */
export const MISSING_CONTEXT_KEY = "missing";

const norm = (values: string[]): string[] => [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))].sort();

/** Fingerprint of a health context (order / case of lists ignored; names ignored); null without a context. */
export function healthKey(health?: FamilyHealth | null): string | null {
  if (!health) return null;
  if (health.missing) return MISSING_CONTEXT_KEY;
  const members = health.members
    .map((member) => ({ u: member.userId, a: norm(member.allergies), c: norm(member.conditions), t: [member.mealTargets.breakfast, member.mealTargets.lunch, member.mealTargets.dinner] }))
    .sort((left, right) => (left.u < right.u ? -1 : left.u > right.u ? 1 : 0));
  return `h1:${createHash("sha256").update(JSON.stringify(members)).digest("hex").slice(0, 40)}`;
}
