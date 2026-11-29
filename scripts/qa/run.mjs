/**
 * Full QA run against the local stack: creates QA accounts / families, runs PART A (functional), PART B (menus) and
 * PART D (security), then deletes every QA record and proves real data is unchanged (counts before / after).
 *
 *   node scripts/qa/run.mjs                 # everything
 *   QA_PARTS=A,D node scripts/qa/run.mjs    # some parts
 *   QA_KEEP=1 node scripts/qa/run.mjs       # keep the QA data (then run cleanup.mjs with APPLY=1)
 *
 * Results (cases, notes, menu tables, counts; no personal data) go to scripts/qa/out/results-<run>.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { results, RUN, summary, check, skip } from "./lib.mjs";
import { createQaShipper, login, promoteQaAdmin, registerQa } from "./setup.mjs";
import * as A from "./partA.mjs";
import { menus } from "./partB.mjs";
import { load } from "./partC.mjs";
import { security } from "./partD.mjs";
import { cleanRecipeImages, countAndClean, qaIdentities, realCounts } from "./cleanup.mjs";

const parts = new Set((process.env.QA_PARTS ?? "A,B,C,D").split(",").map((part) => part.trim().toUpperCase()));
const ctx = { notes: [], menu: null, security: [] };
const out = { run: RUN, startedAt: new Date().toISOString(), parts: [...parts] };

const before = countAndClean(qaIdentities(), false);
out.realBefore = realCounts(before);

try {
  ctx.ownerA = await registerQa("owner-a", "Chủ A");
  ctx.memberA = await registerQa("member-a", "Thành viên A");
  ctx.ownerB = await registerQa("owner-b", "Chủ B");
  ctx.admin = await registerQa("admin", "Quản trị");
  if (!ctx.ownerA || !ctx.memberA || !ctx.ownerB) throw new Error("QA accounts could not be created (see Auth cases)");
  if (ctx.admin && promoteQaAdmin(ctx.admin) && (await login(ctx.admin)) === 200 && ctx.admin.user?.role === "ADMIN") {
    check("Admin", "QA admin fixture (QA account promoted in auth DB)", true);
    ctx.shipper = await createQaShipper(ctx.admin);
  } else {
    skip("Admin", "QA admin fixture", "promotion refused or not effective; admin and shipper cases skipped");
    ctx.admin = null;
  }

  if (parts.has("A")) {
    await A.auth(ctx);
    await A.family(ctx);
    await A.kho(ctx);
    await A.market(ctx);
    await A.notifications(ctx);
    await A.admin(ctx);
  } else {
    await A.family(ctx);
  }
  if (parts.has("B")) ctx.menu = await menus(ctx);
  if (parts.has("C")) ctx.load = await load(ctx);
  if (parts.has("D")) await security(ctx);
} catch (error) {
  check("Run", "QA run completed", false, String(error?.message ?? error).slice(0, 200));
} finally {
  out.results = results;
  out.summary = summary();
  out.notes = ctx.notes;
  out.menu = ctx.menu;
  out.load = ctx.load;
  out.security = ctx.security;
  out.logScan = ctx.logScan;
  out.repo = ctx.repo ? { ...ctx.repo, historyValues: typeof Object.values(ctx.repo.historyValues ?? {})[0] === "string" ? ctx.repo.historyValues : "redacted" } : null;
  out.keys = ctx.keys;
  out.exposedPorts = ctx.exposedPorts;
  if (process.env.QA_KEEP !== "1") {
    const identities = qaIdentities();
    out.qaRowsDeleted = countAndClean(identities, true);
    out.qaRecipePhotosDeleted = cleanRecipeImages(out.startedAt, true);
    const after = countAndClean(qaIdentities(), false);
    out.realAfter = realCounts(after);
    out.qaLeftAfter = Object.fromEntries(Object.entries(after).map(([service, tables]) => [service, Object.values(tables ?? {}).reduce((sum, row) => sum + (row?.qa ?? 0), 0)]));
    out.realUnchanged = JSON.stringify(out.realBefore) === JSON.stringify(out.realAfter);
  }
  mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`./out/results-${RUN}.json`, import.meta.url), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out.summary));
  console.log(`real data unchanged: ${out.realUnchanged}`);
}
