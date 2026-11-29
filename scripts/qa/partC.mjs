/**
 * PART C — bounded load test through the local gateway with the QA accounts. AI and photo-recognition endpoints are
 * never called. Load generator: ./load-runner.cjs (no dependencies; every request timed with hrtime; see its comment for
 * why autocannon was dropped). Steps QA_LOAD_STEPS connections (default "10,50,100", each <= 200), LOAD_STEP_SECONDS
 * each (default 40, <= 60), all scenarios at once with the connections split between them, QA_LOAD_PAUSE_SECONDS
 * between steps (default 61: a fresh per-user rate-limit window, so one step's 429s do not spill into the next).
 * Stops early when 5xx / network errors / timeouts exceed 5 % or a container turns unhealthy. 429s (rate limiter) and
 * other 4xx (business answers, e.g. 409 CART_EMPTY for the empty QA cart) are reported apart. p95 is over every answer;
 * servedP95 leaves 429s out (the latency of requests the services actually handled).
 *
 * Where the load comes from (QA_LOAD_TARGETS, default "host"; both: "host,network"):
 * - host: the runner in this process → http://localhost:4000 (through Docker Desktop's port forwarding);
 * - network: the same scenarios from a short-lived node:20-alpine container on the compose network
 *   (smartkitchen_default) straight to http://gateway:4000, so the host network path is left out. The container gets
 *   the runner and a job file (QA tokens) in a temporary folder that is deleted afterwards; it prints statistics only.
 * Container stats are sampled asynchronously (a synchronous `docker stats` would stall the host runner's event loop and
 * inflate its latencies). QA_LOAD_ORDERS=0 skips the order burst.
 */
import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { api, BASE, check, data, sleep } from "./lib.mjs";

const run = promisify(execFile);
const RUNNER_PATH = fileURLToPath(new URL("./load-runner.cjs", import.meta.url));
const { runLoad } = createRequire(import.meta.url)(RUNNER_PATH);
const NETWORK = "smartkitchen_default";
const NETWORK_BASE = "http://gateway:4000";

/** One step from inside the compose network (see the file comment). */
async function runInNetwork(scenarios, seconds) {
  const dir = mkdtempSync(join(tmpdir(), "qa-load-"));
  try {
    writeFileSync(join(dir, "job.json"), JSON.stringify({ url: NETWORK_BASE, seconds, scenarios }));
    copyFileSync(RUNNER_PATH, join(dir, "load-runner.cjs"));
    const { stdout } = await run("docker", ["run", "--rm", "--network", NETWORK, "-v", `${dir}:/w:ro`, "node:20-alpine", "node", "/w/load-runner.cjs", "/w/job.json"],
      { encoding: "utf8", timeout: (seconds + 60) * 1000, maxBuffer: 16 * 1024 * 1024 });
    return JSON.parse(stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const L = (name, ok, note) => check("Load", name, ok, note);

async function dockerStats() {
  try {
    const { stdout } = await run("docker", ["stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}"], { encoding: "utf8", timeout: 30_000 });
    return stdout.split("\n").filter((line) => line.startsWith("smartkitchen-")).map((line) => {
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
  const { ownerA, memberA, ownerB, admin, shipper, familyA, familyB } = ctx;
  const auth = (account) => ({ Authorization: `Bearer ${account.token}` });
  const seconds = Math.min(60, Number(process.env.LOAD_STEP_SECONDS ?? 40));
  const targets = (process.env.QA_LOAD_TARGETS ?? "host").split(",").map((target) => target.trim()).filter((target) => target === "host" || target === "network");
  const stepConnections = (process.env.QA_LOAD_STEPS ?? "10,50,100").split(",").map(Number).filter((value) => value > 0 && value <= 200);
  const pauseMs = Math.max(5, Number(process.env.QA_LOAD_PAUSE_SECONDS ?? 61)) * 1000;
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
  const plan = stepConnections.flatMap((connections) => targets.map((target) => ({ connections, target })));
  for (const [index, { connections, target }] of plan.entries()) {
    if (index > 0) await sleep(pauseMs);
    const stats = [];
    let sampling = true;
    const sampler = (async () => { while (sampling) { stats.push(await dockerStats()); await sleep(3000); } })();
    const job = scenarios.map(([name, share, requests]) => ({ name, connections: Math.max(1, Math.round(connections * share)), requests }));
    const runs = target === "network" ? await runInNetwork(job, seconds) : await runLoad({ url: BASE, seconds, scenarios: job });
    sampling = false;
    await sampler;
    const rows = runs.map(({ name, stats: result }) => {
      const { codes, total, errors, timeouts } = result;
      const limited = codes["429"] ?? 0;
      const otherClient = Object.entries(codes).filter(([code]) => Number(code) >= 400 && Number(code) < 500 && code !== "429").reduce((sum, [, count]) => sum + count, 0);
      const bad = Object.entries(codes).filter(([code]) => Number(code) >= 500).reduce((sum, [, count]) => sum + count, 0) + errors + timeouts;
      const pct = (count) => (total ? Math.round((count / total) * 1000) / 10 : 0);
      return { scenario: name, connections: Math.max(1, Math.round(connections * share(name, scenarios))), reqPerSec: result.reqPerSec, p50: result.p50, p95: result.p95, p99: result.p99, servedP50: result.servedP50, servedP95: result.servedP95, codes, total, errorPct: pct(bad), limitedPct: pct(limited), other4xxPct: pct(otherClient) };
    });
    const peaks = {};
    for (const sample of stats) for (const row of sample) { const peak = peaks[row.name] ?? { cpu: 0, memMiB: 0 }; peaks[row.name] = { cpu: Math.max(peak.cpu, row.cpu), memMiB: Math.max(peak.memMiB, row.memMiB) }; }
    const errorPct = Math.max(...rows.map((row) => row.errorPct));
    steps.push({ target, connections, seconds, rows, peaks: Object.entries(peaks).sort((a, b) => b[1].cpu - a[1].cpu).slice(0, 8) });
    const sick = unhealthy();
    if (errorPct > 5 || sick.length > 0) { stopped = `stopped after ${connections} connections (${target}): errors ${errorPct} %, unhealthy ${sick.length}`; break; }
  }
  // Small write burst: 10 sequential cart → order → cancel cycles (latency per order).
  const product = (ctx.catalog ?? []).find((item) => item.unit === "KILOGRAM" && typeof item.price === "number");
  const orderTimes = [];
  if (product && process.env.QA_LOAD_ORDERS !== "0") {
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
  if (process.env.QA_LOAD_ORDERS !== "0") L("checkout under sequential load succeeds", orderTimes.length > 0 && orderTimes.every((row) => row.status === 201), `${orderTimes.filter((r) => r.status === 201).length}/${orderTimes.length}`);
  return { steps, stopped, orderTimes, healthyAfter: sick.length === 0 };
}
const share = (name, scenarios) => scenarios.find((scenario) => scenario[0] === name)?.[1] ?? 0;
