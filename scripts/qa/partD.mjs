/**
 * PART D — security review probes against the local gateway (QA accounts only) plus host / repo checks.
 * Prints statuses, counts and yes / no answers only: never tokens, secrets, emails, phones or ids.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { api, check, data, inContainer, QA_PREFIX, sleep, skip } from "./lib.mjs";
import { createQaShipper, login } from "./setup.mjs";
import { photoForm, PNG_1X1 } from "./partA.mjs";

const D = (name, ok, note) => check("Security", name, ok, note);
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, timeout: 300_000 }); } catch (error) { return String(error.stdout ?? ""); } };

export async function security(ctx) {
  const { ownerA, ownerB, familyA, admin, shipper } = ctx;
  const B = ownerB.token;

  // --- Authorization / IDOR (owner B against family A) -------------------------------------------------------------
  const menusA = data(await api("GET", "/api/menus", { token: ownerA.token }));
  const menuA = (Array.isArray(menusA) ? menusA : menusA?.items ?? [])[0];
  const ordersA = data(await api("GET", `/api/shopping-list/orders?familyId=${familyA}&limit=10`, { token: ownerA.token }))?.items ?? [];
  const feedA = data(await api("GET", "/api/notifications/notifications?page=1&limit=10", { token: ownerA.token }))?.items ?? [];
  const idor = [
    ["Kho list of another family", "GET", `/api/inventory/items?familyId=${familyA}`],
    ["Kho expiry alerts of another family", "GET", `/api/inventory/alerts/expiring?familyId=${familyA}`],
    ["cart of another family", "GET", `/api/shopping-list/?familyId=${familyA}`],
    ["orders of another family", "GET", `/api/shopping-list/orders?familyId=${familyA}`],
    ["spending of another family", "GET", `/api/shopping-list/spending?familyId=${familyA}&month=2026-11`],
    ["cancel another family's order", "POST", `/api/shopping-list/orders/${ordersA[0]?.id}/cancel?familyId=${familyA}`],
    ["another family's menu by id", "GET", `/api/menus/${menuA?.id ?? randomUUID()}`],
    ["mark another user's notification read", "POST", `/api/notifications/notifications/${feedA[0]?.id ?? randomUUID()}/read`],
    ["another user's notification preferences", "GET", `/api/notifications/preferences/${ownerA.user?.id}`],
    ["Kho cook for another family", "POST", "/api/inventory/cook"],
  ];
  for (const [name, method, path] of idor) {
    const body = path === "/api/inventory/cook" ? { familyId: familyA, cookId: randomUUID(), ingredients: [{ name: "Trứng gà", quantity: 1, unit: "PIECE" }] } : method === "POST" ? {} : undefined;
    const result = await api(method, path, { token: B, body });
    const leaked = result.status === 200 && (path.includes("/api/menus/") ? Boolean(data(result)?.id) : path.includes("notifications/notifications/") ? true : true);
    D(`IDOR: ${name}`, !leaked, `status ${result.status}`);
    ctx.security.push({ check: `IDOR: ${name}`, status: result.status, ok: !leaked });
  }
  const deleteNotice = await api("POST", "/api/notifications/notifications/delete", { token: B, body: { ids: feedA.slice(0, 1).map((n) => n.id) } });
  const stillThere = (data(await api("GET", "/api/notifications/notifications?page=1&limit=10", { token: ownerA.token }))?.items ?? []).some((n) => n.id === feedA[0]?.id);
  D("IDOR: delete another user's notification has no effect", !feedA[0] || stillThere, `status ${deleteNotice.status}`);

  // Shippers: a second QA shipper must not see / touch the first one's orders or photos.
  const shipper2 = admin ? await createQaShipper(admin, "shipper2") : null;
  const delivered = ordersA.find((order) => order.status === "DELIVERED");
  if (shipper2 && delivered) {
    D("another shipper cannot open my order (404)", (await api("GET", `/api/shopping-list/shipper/orders/${delivered.id}`, { token: shipper2.token })).status === 404);
    D("another shipper cannot view my delivery photo (404)", (await api("GET", `/api/shopping-list/shipper/orders/${delivered.id}/delivery-photo`, { token: shipper2.token })).status === 404);
    D("another shipper cannot upload a photo for my order (404)", (await api("POST", `/api/shopping-list/shipper/orders/${delivered.id}/delivery-photo`, { token: shipper2.token, form: photoForm() })).status === 404);
    D("customer cannot use shipper routes (403)", (await api("GET", "/api/shopping-list/shipper/orders?scope=available", { token: ownerA.token })).status === 403);
    // Locked shipper.
    const locked = await api("PATCH", `/api/admin/shippers/${shipper2.user?.id}/status`, { token: admin.token, body: { active: false } });
    await sleep(31_000); // the shipper status cache is 30 s
    const afterLock = await api("GET", "/api/shopping-list/shipper/orders?scope=available", { token: shipper2.token });
    D("locked shipper: API refused (403) within the 30 s cache", locked.status === 200 && afterLock.status === 403, `lock ${locked.status}, API ${afterLock.status}`);
    D("locked shipper: login refused", (await login({ ...shipper2 })) === 403);
  } else skip("Security", "shipper isolation / lock", "no second QA shipper or no delivered order");

  // Non-admin on every admin route; internal routes through the gateway.
  const adminRoutes = ["/api/admin/users", "/api/admin/families", "/api/admin/stats", "/api/admin/summary", "/api/admin/timeseries", "/api/admin/ingredients", "/api/admin/daily-deals", "/api/admin/shippers", "/api/admin/weights", "/api/admin/health-monitor/status", "/api/admin/reports", "/api/admin/history", "/api/shopping-list/admin/orders", "/api/shopping-list/admin/revenue", "/api/shopping-list/admin/promotions"];
  const adminOpen = [];
  for (const path of adminRoutes) { const status = (await api("GET", path, { token: ownerA.token })).status; if (![401, 403, 404].includes(status)) adminOpen.push(`${path} ${status}`); }
  D(`non-admin refused on ${adminRoutes.length} admin GET routes`, adminOpen.length === 0, adminOpen.join(", "));
  const writes = [["POST", "/api/admin/ingredients"], ["POST", "/api/admin/shippers"], ["PUT", "/api/admin/daily-deals/settings"], ["POST", "/api/recipes"], ["POST", "/api/shopping-list/admin/promotions"], ["POST", "/api/notifications/promotions"]];
  const writeOpen = [];
  for (const [method, path] of writes) { const status = (await api(method, path, { token: ownerA.token, body: {} })).status; if (![401, 403, 404].includes(status)) writeOpen.push(`${method} ${path} ${status}`); }
  D("non-admin refused on admin write routes", writeOpen.length === 0, writeOpen.join(", "));
  const internal = ["/internal/x", "/api/internal/x", "/api/inventory/internal/purchases", "/api/inventory/internal/delivery-photos/x/y.jpg", "/api/families/internal/memberships", "/api/notifications/internal/notifications", "/api/menus/internal/week-product-usage", "/api/shopping-list/internal/shippers/stats", "/api/auth/internal/admin/users", "/api/inventory/%69nternal/purchases", "/api/inventory/Internal/purchases"];
  const internalOpen = [];
  for (const path of internal) { const status = (await api("GET", path, { token: ownerA.token })).status; if (![401, 403, 404].includes(status)) internalOpen.push(`${path} ${status}`); }
  D("internal routes not reachable through the gateway", internalOpen.length === 0, internalOpen.join(", "));

  // --- Input and uploads ----------------------------------------------------------------------------------------------
  const big = Buffer.concat([PNG_1X1.subarray(0, 8), Buffer.alloc(6 * 1024 * 1024, 7)]);
  const oversized = await api("POST", "/api/inventory/avatars", { token: ownerA.token, form: photoForm(big) });
  D("oversized upload (6 MB) refused (413)", oversized.status === 413, `status ${oversized.status}`);
  D("fake image (text with image/png) refused (400)", (await api("POST", "/api/inventory/avatars", { token: ownerA.token, form: photoForm(Buffer.from("not an image at all"), "image/png") })).status === 400);
  D("SVG upload refused", (await api("POST", "/api/inventory/avatars", { token: ownerA.token, form: photoForm(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"), "image/svg+xml", "x.svg") })).status === 400);
  const traversal = ["/api/inventory/avatars/..%2F..%2F..%2Fetc%2Fpasswd/x.jpg", `/api/inventory/avatars/${ownerA.user?.id}/..%2F..%2Fpackage.json`, "/api/admin/catalog/images/..%2F..%2Fpackage.json", "/api/admin/recipe-images/....%2F%2F....%2F%2Fetc%2Fpasswd", `/api/inventory/items/${randomUUID()}/photo/..%2F..%2F..%2Fapp%2Fpackage.json`];
  const traversalOpen = [];
  for (const path of traversal) { const result = await api("GET", path, { token: ownerA.token }); if (result.status === 200) traversalOpen.push(path); }
  D("path traversal in file routes refused", traversalOpen.length === 0, traversalOpen.join(", "));
  const xss = "<img src=x onerror=alert(1)><script>alert(1)</script>";
  const stored = await api("POST", "/api/inventory/items", { token: ownerA.token, body: { familyId: familyA, name: `${QA_PREFIX}${xss}`, quantity: 1, unit: "PIECE" } });
  ctx.notes.push(`HTML in a Kho name: ${stored.status === 201 ? "stored as raw text (rendered as text by React Native / react-native-web; no HTML sink found)" : `refused (${stored.status})`}`);
  D("very long name (10 000 chars) refused", (await api("POST", "/api/inventory/items", { token: ownerA.token, body: { familyId: familyA, name: "x".repeat(10_000), quantity: 1, unit: "PIECE" } })).status === 400);
  for (const [label, body] of [["negative quantity", { quantity: -1, unit: "PIECE" }], ["NaN quantity", { quantity: "abc", unit: "PIECE" }], ["unknown unit", { quantity: 1, unit: "BARREL" }], ["huge quantity", { quantity: 1e12, unit: "PIECE" }]]) {
    const status = (await api("POST", "/api/inventory/items", { token: ownerA.token, body: { familyId: familyA, name: `${QA_PREFIX}số`, ...body } })).status;
    D(`invalid input refused: ${label}`, status === 400, `status ${status}`);
  }
  const sqlish = ["' OR 1=1 --", "\"; DROP TABLE \"FoodItem\"; --", "%' UNION SELECT * FROM \"User\" --"];
  let sqlErrors = 0;
  for (const payload of sqlish) {
    for (const path of [`/api/inventory/items?familyId=${familyA}&search=${encodeURIComponent(payload)}`, `/api/admin/catalog/ingredients?search=${encodeURIComponent(payload)}`, `/api/shopping-list/admin/orders?q=${encodeURIComponent(payload)}`]) {
      const status = (await api("GET", path, { token: path.includes("/admin/orders") ? admin?.token : ownerA.token })).status;
      if (status >= 500) sqlErrors += 1;
    }
  }
  D("SQL-like payloads in search never cause a server error", sqlErrors === 0, `${sqlErrors} 5xx`);

  // --- Auth hardening -------------------------------------------------------------------------------------------------
  const jwtLength = Number(inContainer("auth-service", "process.stdout.write(String((process.env.JWT_SECRET || '').length))"));
  D("JWT secret length ≥ 32", jwtLength >= 32, `length ${jwtLength}`);
  ctx.notes.push(`JWT secret length: ${jwtLength}`);
  const cors = await api("OPTIONS", "/api/auth/me", { headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
  const acao = cors.headers.get("access-control-allow-origin");
  D("CORS: a foreign origin is not allowed", !acao || (acao !== "*" && acao !== "https://evil.example"), `allow-origin ${acao ?? "none"}, status ${cors.status}`);
  const health = await api("GET", "/api/auth/me", { token: ownerA.token });
  const headers = Object.fromEntries(["x-content-type-options", "x-frame-options", "strict-transport-security", "content-security-policy", "referrer-policy", "x-powered-by"].map((name) => [name, health.headers.get(name)]));
  ctx.notes.push(`Gateway security headers: ${Object.entries(headers).map(([k, v]) => `${k}=${v ? "set" : "missing"}`).join(", ")}`);
  D("security headers: nosniff set, X-Powered-By hidden", Boolean(headers["x-content-type-options"]) && !headers["x-powered-by"], JSON.stringify(Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, Boolean(v)]))));
  // Rate limit per user: 650 cheap GETs in a burst with one token.
  const statuses = await Promise.all(Array.from({ length: 650 }, () => api("GET", "/api/families/me", { token: ownerA.token }).then((r) => r.status)));
  const limited = statuses.filter((status) => status === 429).length;
  // Earlier calls in the same minute count too: the limiter must answer 429 and never let more than 600 through.
  D("per-user rate limit (600/min) answers 429 beyond the limit", limited > 0 && 650 - limited <= 600, `${limited} × 429 of 650`);
  await sleep(61_000);
  // Login brute force (auth limiter: 20 non-GET / min / IP); run last in this window.
  const brute = [];
  for (let attempt = 0; attempt < 25; attempt += 1) brute.push((await api("POST", "/api/auth/login", { body: { email: `qa-nobody-${attempt}@example.test`, password: "Wrong-Password-1" } })).status);
  D("login brute force throttled (429 after 20 attempts / min / IP)", brute.slice(20).every((status) => status === 429) && brute.slice(0, 20).every((status) => status === 401), `statuses ${[...new Set(brute)].join("/")}`);
  ctx.notes.push("OTP brute force: verify-otp shares the 20/min/IP auth limiter; no per-account attempt counter found in code (OTP is a 6-digit code stored in plain text).");
  await sleep(61_000);

  // --- Data exposure --------------------------------------------------------------------------------------------------
  ctx.notes.push(`Family member list exposes other members' e-mails to family members: ${ctx.familyMembersExposeEmail ? "yes" : "no"}`);
  const shipperView = shipper ? data(await api("GET", "/api/shopping-list/shipper/orders?scope=history", { token: shipper.token }))?.items ?? [] : [];
  D("shipper order views carry no family / buyer ids", shipperView.every((order) => !("familyId" in order) && !("buyerUserId" in order)), `${shipperView.length} orders`);
  // Logs: PII / token patterns in the last 3 hours (counts only).
  const patterns = { emails: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, jwt: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, vnPhones: /(?<!\d)(?:\+84|0)(?:3|5|7|8|9)\d{8}(?!\d)/g, bearer: /Bearer\s+[A-Za-z0-9._-]{20,}/g, passwordWord: /password["']?\s*[:=]\s*["'][^"']+/gi };
  const logCounts = {};
  for (const service of ["gateway", "auth-service", "family-service", "inventory-service", "shopping-list-service", "menu-service", "notification-service", "admin-service", "recipe-service", "nutrition-service"]) {
    const text = sh("docker", ["compose", "-p", "smartkitchen", "logs", "--no-color", "--since", "3h", service]);
    logCounts[service] = Object.fromEntries(Object.entries(patterns).map(([name, re]) => [name, (text.match(re) ?? []).length]));
  }
  ctx.logScan = logCounts;
  const leaky = Object.entries(logCounts).filter(([, counts]) => counts.jwt + counts.bearer + counts.passwordWord > 0).map(([service]) => service);
  D("no tokens / passwords in recent container logs", leaky.length === 0, leaky.join(", "));

  // --- Secrets and dependencies (repo) ----------------------------------------------------------------------------------
  ctx.repo = repoChecks();
  D("no .env file tracked in git (any commit)", ctx.repo.envFilesInHistory.length === 0, ctx.repo.envFilesInHistory.slice(0, 5).join(", "));
  D("no private keys / API keys in git history", ctx.repo.secretHits.length === 0, `${ctx.repo.secretHits.length} hits`);
  D(".gitignore covers .env and dumps", ctx.repo.gitignore.env && ctx.repo.gitignore.dumps, JSON.stringify(ctx.repo.gitignore));
  D("pnpm audit --prod: no high / critical", ctx.repo.audit.high + ctx.repo.audit.critical === 0, `high ${ctx.repo.audit.high}, critical ${ctx.repo.audit.critical}`);
  D("every Dockerfile runs as a non-root USER", ctx.repo.rootDockerfiles.length === 0, ctx.repo.rootDockerfiles.join(", "));
  D("no .env inside running containers (/app/.env)", ctx.repo.envInContainers.length === 0, ctx.repo.envInContainers.join(", "));
  // Key rotation status (yes / no only).
  const keyCheck = (service, name, placeholders) => {
    const hash = inContainer(service, `const v = process.env[${JSON.stringify(name)}] || ""; process.stdout.write(v ? require("crypto").createHash("sha256").update(v).digest("hex") : "empty")`);
    const known = new Set([...placeholders, ...(ctx.repo.historyValues[name] ?? [])].map((value) => createHash("sha256").update(value).digest("hex")));
    return { set: hash !== "empty", matchesKnownOrLeaked: known.has(hash) };
  };
  ctx.keys = {
    PURCHASE_SYNC_API_KEY: keyCheck("inventory-service", "PURCHASE_SYNC_API_KEY", ["replace-with-a-long-random-purchase-sync-key", "dev-only-purchase-sync-key-change-me"]),
    GEMINI_API_KEY: keyCheck("menu-service", "GEMINI_API_KEY", ["", "replace-me", "your-gemini-api-key"]),
    INTERNAL_API_KEY: keyCheck("admin-service", "INTERNAL_API_KEY", ["replace-with-a-long-random-internal-key", "change-me"]),
  };
  // Never keep history values: only how many distinct values each key had in git history.
  ctx.repo.historyValues = Object.fromEntries(Object.entries(ctx.repo.historyValues).map(([name, values]) => [name, `${values.length} distinct value(s) in history`]));
  for (const [name, state] of Object.entries(ctx.keys)) D(`${name} is not a placeholder / a value seen in git history`, !state.matchesKnownOrLeaked, `set ${state.set}, matches known ${state.matchesKnownOrLeaked}`);
  // Host exposure: service ports published on all interfaces bypass the gateway on the LAN.
  const ports = sh("docker", ["ps", "--format", "{{.Names}} {{.Ports}}"]).split("\n").filter((line) => line.startsWith("smartkitchen-"));
  ctx.exposedPorts = ports.filter((line) => /0\.0\.0\.0:\d+/.test(line)).map((line) => line.split(" ")[0].replace("smartkitchen-", "").replace(/-1$/, ""));
  D("only the gateway is published on the host", ctx.exposedPorts.every((name) => name === "gateway"), `${ctx.exposedPorts.length} containers published on 0.0.0.0`);
}

/** Repo / image checks: names, commits and counts only. */
function repoChecks() {
  const envFilesInHistory = [...new Set(sh("git", ["log", "--all", "--name-only", "--pretty=format:"]).split("\n").filter((file) => /(^|\/)\.env(\.[^/]*)?$/.test(file) && !/\.example$/.test(file)))];
  const secretPatterns = [["private key", "-----BEGIN [A-Z ]*PRIVATE KEY-----"], ["Google API key", "AIza[0-9A-Za-z_-]{35}"], ["Stripe-like key", "sk_(live|test)_[0-9a-zA-Z]{20,}"], ["AWS key", "AKIA[0-9A-Z]{16}"], ["GitHub token", "gh[pousr]_[0-9A-Za-z]{30,}"], ["Slack token", "xox[baprs]-[0-9A-Za-z-]{10,}"]];
  const secretHits = [];
  for (const [type, regex] of secretPatterns) {
    const out = sh("git", ["log", "--all", "-G", regex, "--pretty=format:%h", "--name-only"]);
    let commit = "";
    for (const line of out.split("\n")) { if (/^[0-9a-f]{7,}$/.test(line)) commit = line; else if (line.trim()) secretHits.push({ type, commit, file: line.trim() }); }
  }
  // Values once assigned to these keys in tracked files (in memory, hashed by the caller; never printed).
  const historyValues = {};
  for (const name of ["PURCHASE_SYNC_API_KEY", "GEMINI_API_KEY", "INTERNAL_API_KEY"]) {
    const out = sh("git", ["log", "--all", "-p", "-G", `${name}\\s*[=:]`, "--pretty=format:"]);
    historyValues[name] = [...new Set([...out.matchAll(new RegExp(`^[+-].*${name}\\s*[=:]\\s*["']?([^"'\\s$}]+)`, "gm"))].map((match) => match[1]).filter((value) => value.length >= 8 && !value.startsWith("${")))];
  }
  const gitignoreText = sh("git", ["show", "HEAD:.gitignore"]);
  const gitignore = { env: /^\.env\b|^\.env$|^\*\.env|^\.env\*/m.test(gitignoreText), dumps: /\.sql|dump|backup/i.test(gitignoreText) };
  const auditRaw = sh("pnpm", ["audit", "--prod", "--json"]);
  let audit = { high: 0, critical: 0, items: [] };
  try {
    const parsed = JSON.parse(auditRaw);
    const advisories = Object.values(parsed.advisories ?? {});
    audit = {
      high: parsed.metadata?.vulnerabilities?.high ?? 0, critical: parsed.metadata?.vulnerabilities?.critical ?? 0,
      items: advisories.filter((a) => ["high", "critical"].includes(a.severity)).map((a) => ({ package: a.module_name, severity: a.severity, title: a.title, patched: a.patched_versions })),
    };
  } catch { audit.error = "audit output not JSON"; }
  const dockerfiles = sh("git", ["ls-files", "*Dockerfile*"]).split("\n").filter(Boolean);
  const rootDockerfiles = dockerfiles.filter((file) => { const text = sh("git", ["show", `HEAD:${file}`]); const users = [...text.matchAll(/^USER\s+(\S+)/gm)].map((m) => m[1]); return users.length === 0 || ["root", "0"].includes(users.at(-1)); });
  const envInContainers = [];
  for (const service of ["gateway", "auth-service", "family-service", "inventory-service", "shopping-list-service", "menu-service", "notification-service", "admin-service", "recipe-service", "nutrition-service", "meal-diary-service", "payment-service"]) {
    const found = sh("docker", ["compose", "-p", "smartkitchen", "exec", "-T", service, "sh", "-c", "ls -a /app 2>/dev/null | grep -x '.env' || true"]).trim();
    if (found) envInContainers.push(service);
  }
  return { envFilesInHistory, secretHits, historyValues, gitignore, audit, rootDockerfiles, envInContainers };
}
