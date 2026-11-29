/**
 * Dependency-free closed-loop load runner for scripts/qa/partC.mjs (QA 2026-11, M5).
 *
 * Replaces autocannon: in this setup autocannon 7's latency histogram did not match its own throughput (one sequential
 * connection at 12 req/s cannot have a 4.9 s median; /health reported 0.02 ms average where an independent timer measured
 * 0.40 ms), so its p97.5 figures were not usable. Here every request is timed with process.hrtime around the full
 * response.
 *
 * Model: per scenario, `connections` workers, each with its own keep-alive socket (one connection), sending the
 * scenario's requests in turn (worker i starts at request i), back to back, until `seconds` have passed. A request with
 * no complete answer in `timeoutMs` counts as a timeout. Output: statistics only (no bodies, no headers).
 *
 * Used in-process from the host and, unchanged, inside a node:20-alpine container on the compose network:
 *   node load-runner.cjs /w/job.json   → prints JSON [{ name, stats }]
 */
"use strict";
const http = require("node:http");

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
const round = (value) => (value === null ? null : Math.round(value * 10) / 10);

function summarize(samples, seconds, errors, timeouts) {
  const all = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  // "served": every answer except 429 (rate limiter), i.e. the latency of requests the services actually handled.
  const served = samples.filter((sample) => sample.status !== 429).map((sample) => sample.ms).sort((a, b) => a - b);
  const codes = {};
  for (const sample of samples) codes[sample.status] = (codes[sample.status] ?? 0) + 1;
  return {
    total: samples.length + errors + timeouts,
    reqPerSec: Math.round(samples.length / seconds),
    p50: round(percentile(all, 0.5)), p95: round(percentile(all, 0.95)), p99: round(percentile(all, 0.99)),
    servedCount: served.length, servedP50: round(percentile(served, 0.5)), servedP95: round(percentile(served, 0.95)),
    codes, errors, timeouts,
  };
}

function send(base, agent, request, timeoutMs) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const url = new URL(request.path, base);
    const body = request.body === undefined ? undefined : Buffer.from(request.body);
    const headers = { ...(request.headers ?? {}), ...(body ? { "content-length": String(body.length) } : {}) };
    let settled = false;
    const done = (result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method: request.method ?? "GET", headers, agent }, (res) => {
      res.resume();
      res.on("end", () => done({ status: res.statusCode, ms: Number(process.hrtime.bigint() - started) / 1e6 }));
      res.on("error", () => done({ error: true }));
    });
    const timer = setTimeout(() => { done({ timeout: true }); req.destroy(); }, timeoutMs);
    req.on("error", () => done({ error: true }));
    req.end(body);
  });
}

async function runScenario(base, scenario, seconds, timeoutMs) {
  const deadline = Date.now() + seconds * 1000;
  const samples = [];
  let errors = 0;
  let timeouts = 0;
  const worker = async (index) => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    let next = index;
    while (Date.now() < deadline) {
      const result = await send(base, agent, scenario.requests[next % scenario.requests.length], timeoutMs);
      next += 1;
      if (result.timeout) timeouts += 1;
      else if (result.error) errors += 1;
      else samples.push(result);
    }
    agent.destroy();
  };
  await Promise.all(Array.from({ length: Math.max(1, scenario.connections) }, (_, index) => worker(index)));
  return { name: scenario.name, stats: summarize(samples, seconds, errors, timeouts) };
}

/** job: { url, seconds, timeoutMs?, scenarios: [{ name, connections, requests: [{ method, path, headers, body }] }] } */
function runLoad(job) {
  return Promise.all(job.scenarios.map((scenario) => runScenario(job.url, scenario, job.seconds, job.timeoutMs ?? 10_000)));
}

module.exports = { runLoad, summarize };

if (require.main === module) {
  const job = JSON.parse(require("node:fs").readFileSync(process.argv[2], "utf8"));
  runLoad(job).then((runs) => process.stdout.write(JSON.stringify(runs)));
}
