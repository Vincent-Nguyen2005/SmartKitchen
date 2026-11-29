/**
 * After a dish is deleted for good, admin-service removes its uploaded image (RecipeImage row and file on the
 * admin-uploads volume) — QA 2026-11, L4. POST /internal/recipe-images/forget { recipeId }, x-api-key =
 * INTERNAL_API_KEY; the gateway answers 404 for /internal/*. Best effort and never thrown: the recipe is already gone
 * and a dish without an uploaded image is the common case; a failure is logged.
 */
export type RecipeImageCleanup = (recipeId: string) => Promise<void>;

type FetchLike = (input: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

export const createRecipeImageCleanup = (options: {
  baseUrl: string;
  apiKey: string | undefined;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  log?: (message: string) => void;
}): RecipeImageCleanup => async (recipeId) => {
  const log = options.log ?? ((message: string) => console.warn(message));
  if (!options.apiKey) { log(JSON.stringify({ event: "recipe_image_cleanup_skipped", reason: "INTERNAL_API_KEY is not configured" })); return; }
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike);
  const base = options.baseUrl.replace(/\/+$/, "").replace(/^(?![a-z][a-z0-9+.-]*:\/\/)/i, "http://");
  try {
    const response = await fetchImpl(`${base}/internal/recipe-images/forget`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": options.apiKey },
      body: JSON.stringify({ recipeId }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    if (!response.ok) log(JSON.stringify({ event: "recipe_image_cleanup_failed", recipeId, status: response.status }));
  } catch (error) {
    log(JSON.stringify({ event: "recipe_image_cleanup_failed", recipeId, message: error instanceof Error ? error.message : String(error) }));
  }
};

/** Process-wide cleanup; reads the env variables on every call. */
export const recipeImageCleanup: RecipeImageCleanup = (recipeId) => createRecipeImageCleanup({
  baseUrl: process.env.ADMIN_SERVICE_URL || "http://localhost:4011",
  apiKey: process.env.INTERNAL_API_KEY,
})(recipeId);
