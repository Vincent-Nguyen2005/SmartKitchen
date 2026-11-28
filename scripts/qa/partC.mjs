/**
 * PART C — bounded load test through the local gateway with the QA accounts.
 * autocannon is loaded from QA_AUTOCANNON (a temporary install, e.g. `npm i autocannon@7 --prefix <tmp>`); nothing is
 * added to the repo. Steps 10 → 50 → 100 connections, LOAD_STEP_SECONDS each (default 40, ≤ 60), all scenarios at
 * once with the connections split between them. AI and photo-recognition endpoints are never called.
 * Stops early when non-429 errors exceed 5 % or a container turns unhealthy. 429s (rate limiter) are reported apart.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { api, BASE, check, data, skip, sleep } from "./lib.mjs";

const L = (name, ok, note) => check("Load", name, ok, note);

function dockerStats() {
  try {
    const out = execFileSync("docker", ["stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}"], { encoding: "utf8", timeout: 30_000 });
    return out.split("\n").filter((line) => line.startsWith("smartkitchen-")).map((line) => {
      const [name, cpu, mem] = line.split("|");
      const value = parseFloat(mem);
      const unit = /GiB/.test(mem.split("/")[0]) ? 1024 : /KiB/.test(mem.split("/")[0]) ? 1 / 1024 : 1;
      return { name: name.replace("smartkitchen-", "").replace(/-1$/, ""), cpu: parseFloat(cpu), memMiB: Math.round(value * unit) };
    });
  } catch { return []; }
}
const unhealthy = () => {
  try { return execFileSync("docker", ["ps", "--filter", "health=unhealthy", "--format", "{{.Names}}"], { encoding: "utf8" }).split("\n").filter((n) => n.startsWith("smartkitchen-")); } catch { return []; }
};

export async function load(ctx) {
  const path = process.env.QA_AUTOCANNON;
  if (!path) { skip("Load", "load test", "QA_AUTOCANNON not set (temporary autocannon install)"); return null; }
  const autocannon = createRequire(import.meta.url)(path);
  const { ownerA, memberA, ownerB, admin, shipper, familyA, familyB } = ctx;
  const auth = (account) => ({ Authorization: `Bearer ${account.token}` });
  const seconds = Math.min(60, Number(process.env.LOAD_STEP_SECONDS ?? 40));
  // Scenarios: [name, share of connections, requests]. Users spread over the QA accounts (each has its own 600/min budget).
  const browseUsers = [ownerA, memberA, ownerB].filter(Boolean);
  const scenarios = [
    ["browse: catalog", 0.2, browseUsers.map((u) => ({ method: "GET", path: "/api/admin/catalog/ingredients?limit=20", headers: auth(u) }))],
    ["browse: Kho list", 0.15, [{ method: "GET", path: `/api/inventory/items?familyId=${familyA}&limit=100`, headers: auth(ownerA) }, { method: "GET", path: `/api/inventory/items?familyId=${familyB}&limit=100`, headers: auth(ownerB) }]],
    ["browse: menus", 0.15, [{ method: "GET", path: "/api/menus", headers: auth(ownerA) }, { method: "GET", path: "/api/menus", headers: auth(memberA) }]],
    ["browse: notifications feed + badge", 0.15, browseUsers.flatMap((u) => [{ method: "GET", path: "/api/notifications/notifications?page=1&limit=20", headers: auth(u) }, { method: "GET", path: "/api/notifications/notifications/dismissals", headers: auth(u) }])],
    ["checkout: cart + preview", 0.1, [{ method: "GET", path: `/api/shopping-list/?familyId=${familyA}`, headers: auth(ownerA) }, { method: "POST", path: "/api/shopping-list/checkout/preview", headers: { ...auth(ownerA), "content-type": "application/json" }, body: JSON.stringify({ familyId: familyA, items: [] }) }]],
    ...(shipper ? [["shipper: orders list", 0.1, [{ method: "GET", path: "/api/shopping-list/shipper/orders?scope=available", headers: auth(shipper) }, { method: "GET", path: "/api/shopping-list/shipper/orders?scope=mine", headers: auth(shipper) }]]] : []),
    ...(admin ? [["admin: orders live refresh", 0.15, [{ method: "GET", path: "/api/shopping-list/admin/orders?limit=20", headers: auth(admin) }]]] : []),
  ];
  const steps = [];
  let stopped = null;
  for (const connections of [10, 50, 100]) {
    const stats = [];
    const sampler = setInterval(() => stats.push(dockerStats()), 5000);
    const runs = await Promise.all(scenarios.map(([name, share, requests]) => autocannon({
      url: BASE, connections: Math.max(1, Math.round(connections * share)), duration: seconds, requests, timeout: 10,
    }).then((result) => ({ name, result }))));
    clearInterval(sampler);
    const rows = runs.map(({ name, result }) => {
      const codes = Object.fromEntries(Object.entries(result.statusCodeStats ?? {}).map(([code, value]) => [code, value.count]));
      const total = Object.values(codes).reduce((sum, count) => sum + count, 0) + (result.errors ?? 0) + (result.timeouts ?? 0);
      const limited = codes["429"] ?? 0;
      const bad = Object.entries(codes).filter(([code]) => Number(code) >= 500 || (Number(code) >= 400 && code !== "429")).reduce((sum, [, count]) => sum + count, 0) + (result.errors ?? 0) + (result.timeouts ?? 0);
      return { scenario: name, connections: Math.max(1, Math.round(connections * share(name, scenarios))), reqPerSec: Math.round(result.requests.average), p50: result.latency.p50, p95: result.latency.p97_5 ?? result.latency.p95, p99: result.latency.p99, codes, total, errorPct: total ? Math.round((bad / total) * 1000) / 10 : 0, limitedPct: total ? Math.round((limited / total) * 1000) / 10 : 0 };
    });
    const peaks = {};
    for (const sample of stats) for (const row of sample) { const peak = peaks[row.name] ?? { cpu: 0, memMiB: 0 }; peaks[row.name] = { cpu: Math.max(peak.cpu, row.cpu), memMiB: Math.max(peak.memMiB, row.memMiB) }; }
    const errorPct = Math.max(...rows.map((row) => row.errorPct));
    steps.push({ connections, seconds, rows, peaks: Object.entries(peaks).sort((a, b) => b[1].cpu - a[1].cpu).slice(0, 8) });
    const sick = unhealthy();
    if (errorPct > 5 || sick.length > 0) { stopped = `stopped after ${connections} connections: errors ${errorPct} %, unhealthy ${sick.length}`; break; }
    await sleep(5000);
  }
  // Small write burst: 10 sequential cart → order → cancel cycles (latency per order).
  const product = (ctx.catalog ?? []).find((item) => item.unit === "KILOGRAM" && typeof item.price === "number");
  const orderTimes = [];
  if (product) {
    await sleep(61_000); // fresh per-user rate-limit window
    for (let index = 0; index < 10; index += 1) {
      await api("POST", "/api/shopping-list/items", { token: ownerB.token, body: { familyId: familyB, name: product.name, productId: product.id, quantity: 1, unit: "KILOGRAM" } });
      const started = Date.now();
      const placed = await api("POST", "/api/shopping-list/checkout", { token: ownerB.token, body: { familyId: familyB, items: [], delivery: { address: "Chợ Bến Thành, Quận 1, TP. Hồ Chí Minh", latitude: 10.7725, longitude: 106.698, receiverName: "QA Tải", receiverPhone: "0909123456", paymentMethod: "COD" } } });
      orderTimes.push({ ms: Date.now() - started, status: placed.status });
      const id = data(placed)?.order?.id;
      if (id) await api("POST", `/api/shopping-list/orders/${id}/cancel?familyId=${familyB}`, { token: ownerB.token, body: {} });
    }
  }
  const sick = unhealthy();
  L("all containers healthy after the load test", sick.length === 0, sick.join(", "));
  L("no 5xx / network errors above 5 % at any step", !stopped, stopped ?? "");
  L("checkout under sequential load succeeds", orderTimes.length > 0 && orderTimes.every((row) => row.status === 201), `${orderTimes.filter((r) => r.status === 201).length}/${orderTimes.length}`);
  return { steps, stopped, orderTimes, healthyAfter: sick.length === 0 };
}
const share = (name, scenarios) => scenarios.find((scenario) => scenario[0] === name)?.[1] ?? 0;
