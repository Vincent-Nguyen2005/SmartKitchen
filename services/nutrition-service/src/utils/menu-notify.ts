/**
 * Tells menu-service that a user's health data changed (profile: weight, height, birth date, sex, activity; health
 * selections: allergies, conditions), so the family's saved menus from today on are re-planned (allergens at once;
 * menu-service POST /internal/family-changed, x-api-key = INTERNAL_API_KEY).
 * Fire-and-forget with a short timeout: a failure never fails the save (menu-service also re-checks on
 * every menu read). Without MENU_SERVICE_URL (tests, local runs) nothing is sent. Logs no ids.
 */
export type FamilyChange = { familyId?: string | null; userIds?: string[] };

export function notifyFamilyChanged(change: FamilyChange, fetchImpl: typeof fetch = fetch): Promise<void> {
  const base = process.env.MENU_SERVICE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.INTERNAL_API_KEY;
  if (!base || !key) return Promise.resolve();
  const body = { ...(change.familyId ? { familyId: change.familyId } : {}), userIds: (change.userIds ?? []).slice(0, 100) };
  return fetchImpl(`${base}/internal/family-changed`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  })
    .then((response) => { if (!response.ok) console.warn(`[nutrition-service] menu-service family-changed answered ${response.status}`); })
    .catch(() => console.warn("[nutrition-service] menu-service family-changed unreachable"));
}
