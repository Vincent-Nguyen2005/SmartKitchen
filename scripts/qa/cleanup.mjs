/**
 * QA data: find it by its markers only, count real (non-QA) rows, and delete QA rows in every service.
 * - QA users: auth emails `qa-…@example.test`. QA families: names starting "QA " or with a QA owner / member.
 * - Everything else is found through those ids (orders, Kho rows, menus, notifications, profiles, uploads) or by a
 *   "QA " name (catalog ingredients, recipes).
 * Ids travel only as environment variables into the containers; nothing but counts is printed.
 *
 * CLI: `node scripts/qa/cleanup.mjs` (dry run: QA and real counts) / `APPLY=1 node scripts/qa/cleanup.mjs` (delete).
 */
import { inContainerJson } from "./lib.mjs";
import { pathToFileURL } from "node:url";

const prismaIn = (client) => `const { PrismaClient } = require(${JSON.stringify(client)}); const p = new PrismaClient();`;
const run = (body) => `(async () => { ${body} })().then(async (out) => { console.log(JSON.stringify(out)); await p.$disconnect(); }).catch(async (e) => { console.log(JSON.stringify({ error: String(e.message).split("\\n").filter(Boolean).pop() })); await p.$disconnect(); process.exit(1); });`;
const IDS = `const ids = (k) => JSON.parse(process.env[k] || "[]"); const APPLY = process.env.QA_APPLY === "1";`;

/** QA user, family, order, item ids (kept in memory). */
export function qaIdentities() {
  const users = inContainerJson("auth-service", prismaIn(".prisma/client-auth") + run(`
    const rows = await p.user.findMany({ where: { email: { startsWith: "qa-", endsWith: "@example.test" } }, select: { id: true } });
    return rows.map((r) => r.id);`));
  const families = inContainerJson("family-service", prismaIn("/app/node_modules/.prisma/client-family") + IDS + run(`
    const u = ids("QA_USERS");
    const rows = await p.familyGroup.findMany({ where: { OR: [{ name: { startsWith: "QA " } }, { ownerId: { in: u } }, { members: { some: { userId: { in: u } } } }] }, select: { id: true } });
    return rows.map((r) => r.id);`), { QA_USERS: JSON.stringify(users) });
  const orders = inContainerJson("shopping-list-service", prismaIn("/app/node_modules/.prisma/client-shopping-list") + IDS + run(`
    const u = ids("QA_USERS"), f = ids("QA_FAMILIES");
    const rows = await p.purchase.findMany({ where: { OR: [{ familyId: { in: f } }, { buyerUserId: { in: u } }, { shipperId: { in: u } }] }, select: { id: true } });
    return rows.map((r) => r.id);`), { QA_USERS: JSON.stringify(users), QA_FAMILIES: JSON.stringify(families) });
  return { users, families, orders };
}

/** Per service: total rows, QA rows, real rows (= total − QA) of the tables QA touches; deletes QA rows with APPLY. */
const SERVICES = {
  "auth-service": [".prisma/client-auth", `
    const u = ids("QA_USERS"); const out = {};
    for (const [model, where] of [["refreshToken", { userId: { in: u } }], ["session", { userId: { in: u } }], ["user", { id: { in: u } }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "family-service": ["/app/node_modules/.prisma/client-family", `
    const f = ids("QA_FAMILIES"), u = ids("QA_USERS"); const out = {};
    for (const [model, where] of [["familyQrToken", { familyId: { in: f } }], ["familyInvitation", { familyId: { in: f } }], ["familySettings", { familyId: { in: f } }], ["familyMember", { OR: [{ familyId: { in: f } }, { userId: { in: u } }] }], ["familyGroup", { id: { in: f } }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "inventory-service": ["/app/node_modules/.prisma/client-inventory", `
    const f = ids("QA_FAMILIES"), u = ids("QA_USERS"), o = ids("QA_ORDERS"); const out = {};
    const items = (await p.foodItem.findMany({ where: { familyId: { in: f } }, select: { id: true } })).map((r) => r.id);
    for (const [model, where] of [["inventoryLog", { itemId: { in: items } }], ["purchaseApplication", { familyId: { in: f } }], ["cookApplication", { familyId: { in: f } }], ["foodItem", { id: { in: items } }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    // Uploaded files: QA avatars, QA delivery photos, photos of QA Kho rows.
    const fs = require("fs"), path = require("path");
    const root = path.dirname(path.resolve(process.env.INVENTORY_UPLOAD_DIR || "uploads/inventory"));
    const dirs = [...u.map((id) => path.join(root, "avatars", id.toLowerCase())), ...o.map((id) => path.join(root, "delivery-photos", id.toLowerCase()))];
    let files = 0;
    for (const dir of dirs) { if (fs.existsSync(dir)) { files += fs.readdirSync(dir).length; if (APPLY) fs.rmSync(dir, { recursive: true, force: true }); } }
    out.uploadedFiles = { qa: files };
    return out;`],
  "shopping-list-service": ["/app/node_modules/.prisma/client-shopping-list", `
    const f = ids("QA_FAMILIES"), u = ids("QA_USERS"), o = ids("QA_ORDERS"); const out = {};
    const lists = (await p.shoppingList.findMany({ where: { familyId: { in: f } }, select: { id: true } })).map((r) => r.id);
    for (const [model, where] of [
      ["deliveryPhotoLog", { OR: [{ orderId: { in: o } }, { shipperId: { in: u } }] }], ["orderAuditLog", { OR: [{ orderId: { in: o } }, { adminUserId: { in: u } }] }],
      ["purchaseHistory", { familyId: { in: f } }], ["shoppingItem", { OR: [{ shoppingListId: { in: lists } }, { purchaseId: { in: o } }] }],
      ["purchase", { id: { in: o } }], ["shoppingList", { id: { in: lists } }],
    ]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "menu-service": ["/app/node_modules/.prisma/client-menu", `
    const f = ids("QA_FAMILIES"), u = ids("QA_USERS"); const out = {};
    const menus = (await p.menu.findMany({ where: { OR: [{ familyId: { in: f } }, { userId: { in: u } }] }, select: { id: true } })).map((r) => r.id);
    const keys = [...f.map((id) => "family:" + id), ...u.map((id) => "user:" + id)];
    for (const [model, where] of [
      ["menuItem", { menuId: { in: menus } }], ["menu", { id: { in: menus } }], ["aiSuggestion", { familyId: { in: f } }], ["savedRecipe", { familyId: { in: f } }],
      ["menuSettings", { userId: { in: u } }], ["familyMenuSettings", { familyId: { in: f } }], ["removedDish", { OR: [{ familyId: { in: f } }, { userId: { in: u } }] }],
      ["familyHealthContext", { key: { in: keys } }],
    ]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "notification-service": ["/app/node_modules/.prisma/client-notification", `
    const f = ids("QA_FAMILIES"), u = ids("QA_USERS"); const out = {};
    for (const [model, where] of [["notification", { OR: [{ userId: { in: u } }, { familyId: { in: f } }] }], ["notificationDismissal", { userId: { in: u } }], ["deviceToken", { userId: { in: u } }], ["notificationPreference", { userId: { in: u } }], ["morningPush", { userId: { in: u } }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "nutrition-service": ["/app/node_modules/.prisma/client-nutrition", `
    const u = ids("QA_USERS"); const out = {};
    const logs = (await p.mealLog.findMany({ where: { userId: { in: u } }, select: { id: true } })).map((r) => r.id);
    for (const [model, where] of [["mealLogItem", { mealLogId: { in: logs } }], ["mealLog", { id: { in: logs } }], ["userAllergy", { userId: { in: u } }], ["userHealthCondition", { userId: { in: u } }], ["userHealthCustom", { userId: { in: u } }], ["nutritionProfile", { userId: { in: u } }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "meal-diary-service": ["/app/node_modules/.prisma/client-meal-diary", `
    const u = ids("QA_USERS"); const out = {};
    const diaries = (await p.mealDiary.findMany({ where: { userId: { in: u } }, select: { id: true } })).map((r) => r.id);
    for (const [model, where] of [["mealDiaryItem", { mealDiaryId: { in: diaries } }], ["mealDiary", { id: { in: diaries } }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
  "recipe-service": ["/app/node_modules/.prisma/client-recipe", `
    const out = {}; const where = { name: { startsWith: "QA " } };
    out.recipe = { total: await p.recipe.count(), qa: await p.recipe.count({ where }) };
    if (APPLY) await p.recipe.deleteMany({ where });
    return out;`],
  "admin-service": ["/app/node_modules/.prisma/client-admin", `
    const u = ids("QA_USERS"); const out = {};
    for (const [model, where] of [["masterIngredient", { name: { startsWith: "QA " } }], ["auditLog", { adminUserId: { in: u } }], ["accountReport", { OR: [{ reporterUserId: { in: u } }, { reportedUserId: { in: u } }] }]]) {
      out[model] = { total: await p[model].count(), qa: await p[model].count({ where }) };
      if (APPLY) await p[model].deleteMany({ where });
    }
    return out;`],
};

/** Counts per service / table (and deletes QA rows when apply). Returns { service: { table: { total, qa, real } } }. */
export function countAndClean(identities, apply = false) {
  const env = { QA_USERS: JSON.stringify(identities.users), QA_FAMILIES: JSON.stringify(identities.families), QA_ORDERS: JSON.stringify(identities.orders), QA_APPLY: apply ? "1" : "0" };
  const out = {};
  // Order matters for apply: dependants first (orders before users).
  for (const service of ["shopping-list-service", "inventory-service", "menu-service", "notification-service", "nutrition-service", "meal-diary-service", "recipe-service", "admin-service", "family-service", "auth-service"]) {
    const [client, body] = SERVICES[service];
    const result = inContainerJson(service, prismaIn(client) + IDS + run(body), env);
    for (const table of Object.values(result ?? {})) if (table && typeof table.total === "number") table.real = table.total - table.qa;
    out[service] = result;
  }
  return out;
}

/**
 * Recipe photos uploaded for QA recipes: deleting a recipe through the API leaves its image row and file in
 * admin-service, so rows created since the QA run started whose recipe no longer exists are QA leftovers. Older
 * orphans are never touched (they are real data). Returns the number of rows removed (or found, without apply).
 */
export function cleanRecipeImages(sinceIso, apply = false) {
  const recent = inContainerJson("admin-service", prismaIn("/app/node_modules/.prisma/client-admin") + run(`
    const rows = await p.recipeImage.findMany({ where: { createdAt: { gte: new Date(process.env.QA_SINCE) } }, select: { recipeId: true } });
    return rows.map((r) => r.recipeId);`), { QA_SINCE: sinceIso });
  if (!recent?.length) return 0;
  const existing = inContainerJson("recipe-service", prismaIn("/app/node_modules/.prisma/client-recipe") + IDS + run(`
    const rows = await p.recipe.findMany({ where: { id: { in: ids("QA_RECIPES") } }, select: { id: true } });
    return rows.map((r) => r.id);`), { QA_RECIPES: JSON.stringify(recent) });
  const orphans = recent.filter((id) => !existing.includes(id));
  if (!orphans.length) return 0;
  return inContainerJson("admin-service", prismaIn("/app/node_modules/.prisma/client-admin") + IDS + run(`
    const rows = await p.recipeImage.findMany({ where: { recipeId: { in: ids("QA_RECIPES") }, createdAt: { gte: new Date(process.env.QA_SINCE) } } });
    if (APPLY) {
      const fs = require("fs"), path = require("path");
      const dir = path.resolve(process.env.ADMIN_UPLOAD_DIR || path.join(process.cwd(), "uploads", "admin"));
      for (const row of rows) { try { fs.unlinkSync(path.join(dir, path.basename(row.fileName))); } catch {} }
      await p.recipeImage.deleteMany({ where: { fileName: { in: rows.map((r) => r.fileName) } } });
    }
    return rows.length;`), { QA_RECIPES: JSON.stringify(orphans), QA_SINCE: sinceIso, QA_APPLY: apply ? "1" : "0" });
}

/** Real (non-QA) counts only, for the before / after proof. */
export const realCounts = (counts) => Object.fromEntries(Object.entries(counts).map(([service, tables]) => [service, Object.fromEntries(Object.entries(tables ?? {}).filter(([, row]) => typeof row?.real === "number").map(([table, row]) => [table, row.real]))]));

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const apply = process.env.APPLY === "1";
  const identities = qaIdentities();
  console.log(`QA users ${identities.users.length}, QA families ${identities.families.length}, QA orders ${identities.orders.length}`);
  const counts = countAndClean(identities, apply);
  console.log(JSON.stringify(counts, null, 1));
  // QA_SINCE (ISO time the QA run started) also removes that run's orphan recipe photos.
  if (process.env.QA_SINCE) console.log(`orphan QA recipe photos since QA_SINCE: ${cleanRecipeImages(process.env.QA_SINCE, apply)}`);
  if (apply) {
    const after = countAndClean(qaIdentities(), false);
    console.log("after cleanup (QA rows left):", JSON.stringify(Object.fromEntries(Object.entries(after).map(([s, t]) => [s, Object.values(t ?? {}).reduce((sum, row) => sum + (row?.qa ?? 0), 0)]))));
  }
}
