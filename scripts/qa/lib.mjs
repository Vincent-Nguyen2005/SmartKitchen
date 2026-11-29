/**
 * Shared QA helpers (no dependencies beyond Node 20+ and the Docker CLI).
 * - Talks to the gateway on localhost only (QA_BASE_URL may point at another local port; anything else is refused).
 * - Records pass / fail per case; never stores tokens, passwords, emails, phones or ids in the results.
 * - Runs small scripts inside service containers (compose project "smartkitchen") for QA fixtures, counts and cleanup.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export const BASE = process.env.QA_BASE_URL ?? "http://localhost:4000";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error("QA runs only against the local gateway (http://localhost:<port>).");

/** Marker on every QA record: display names start with "QA ", emails end with QA_DOMAIN. */
export const QA_DOMAIN = "example.test";
export const QA_PREFIX = "QA ";
export const RUN = process.env.QA_RUN ?? `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
export const qaEmail = (role) => `qa-${role}-${RUN}@${QA_DOMAIN}`;
/** Strong random password (upper, lower, digit); kept in memory only. */
export const randomPassword = () => `${randomBytes(12).toString("base64url")}Aa9`;

export const results = [];
/** Records one case. `note` must never contain personal data or secrets. */
export function check(area, name, ok, note = "") {
  results.push({ area, name, ok: Boolean(ok), note: String(note).slice(0, 300) });
  console.log(`${ok ? "PASS" : "FAIL"} [${area}] ${name}${note ? ` — ${note}` : ""}`);
  return Boolean(ok);
}
export const skip = (area, name, why) => { results.push({ area, name, ok: null, note: why }); console.log(`SKIP [${area}] ${name} — ${why}`); };

/** One gateway call. Returns status, parsed body (or text) and headers; network errors are status 0. */
export async function api(method, path, { token, body, form, headers = {}, raw = false } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (form) init.body = form;
  else if (body !== undefined) { init.headers["content-type"] = "application/json"; init.body = typeof body === "string" ? body : JSON.stringify(body); }
  try {
    const response = await fetch(`${BASE}${path}`, init);
    const text = raw ? null : await response.text();
    let parsed = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* text body */ }
    return { status: response.status, body: parsed, headers: response.headers, response: raw ? response : null };
  } catch (error) {
    return { status: 0, body: { error: String(error?.message ?? error) }, headers: new Headers() };
  }
}
/** `data` envelope or the body itself. */
export const data = (result) => (result.body && typeof result.body === "object" && "data" in result.body ? result.body.data : result.body);

/**
 * Runs `code` with Node inside a service container and returns its stdout. Values go in as environment variables
 * (QA_*), never inside the code string. The code must print only counts / statuses.
 */
export function inContainer(service, code, env = {}) {
  const args = ["compose", "-p", "smartkitchen", "exec", "-T"];
  for (const [key, value] of Object.entries(env)) args.push("-e", `${key}=${value}`);
  args.push(service, "node", "-e", code);
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }).trim();
}
/** JSON printed by an in-container script (last line). */
export const inContainerJson = (service, code, env = {}) => JSON.parse(inContainer(service, code, env).split("\n").filter(Boolean).pop() ?? "null");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Summary per area: cases, passed, failed, skipped. */
export function summary() {
  const byArea = new Map();
  for (const result of results) {
    const row = byArea.get(result.area) ?? { area: result.area, cases: 0, passed: 0, failed: 0, skipped: 0 };
    row.cases += 1;
    if (result.ok === true) row.passed += 1; else if (result.ok === false) row.failed += 1; else row.skipped += 1;
    byArea.set(result.area, row);
  }
  return [...byArea.values()];
}
