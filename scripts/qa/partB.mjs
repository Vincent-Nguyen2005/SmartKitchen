/**
 * PART B — menu auto-update correctness for the QA family (owner + member with QA health profiles).
 * Generation: the app's Theo tuần view posts /api/menu/generate-days for today and the later days of the shown week
 * that have no menu (no server job). This script does the same for the current and the next week, then checks every
 * meal against the planner rules and the family target, changes inputs and reports what updates by itself.
 */
import { randomUUID } from "node:crypto";
import { api, check, data, inContainerJson, QA_PREFIX, sleep } from "./lib.mjs";

const M = (name, ok, note) => check("Menus", name, ok, note);
const VN = 7 * 3_600_000;
const vnDay = (offset = 0) => new Date(Date.now() + VN + offset * 86_400_000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
/** Monday-based: days left in this week after today, then the whole next week. */
const weekDays = () => {
  const today = vnDay(0);
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  return Array.from({ length: 14 - weekday }, (_, index) => vnDay(index)).slice(0, 14);
};
const norm = (text) => String(text ?? "").normalize("NFC").trim().toLocaleLowerCase("vi");

async function profile(account, body) {
  return api("PUT", "/api/nutrition-profile", { token: account.token, headers: { "X-User-Id": account.user?.id }, body })
    .then(async (result) => (result.status === 404 || result.status === 405 ? api("POST", "/api/nutrition-profile", { token: account.token, headers: { "X-User-Id": account.user?.id }, body }) : result));
}

/** Menu items of the QA family in [from, to], flattened to { day, meal, recipeId, dishName, details }. */
async function readMenus(owner, from, to) {
  const result = await api("GET", `/api/menus?from=${from}&to=${to}`, { token: owner.token });
  const list = Array.isArray(data(result)) ? data(result) : data(result)?.items ?? data(result)?.menus ?? [];
  const items = [];
  for (const menu of list) {
    for (const item of menu.items ?? []) {
      const day = String(item.details?.date ?? item.date ?? menu.date ?? menu.startDate ?? "").slice(0, 10) || addDays(String(menu.startDate ?? menu.weekStart ?? "").slice(0, 10), item.dayOfWeek);
      items.push({ menuId: menu.id, day, meal: item.mealType, recipeId: item.recipeId, dishName: item.dishName, calories: item.calories, details: item.details ?? {} });
    }
  }
  return { status: result.status, items: items.filter((item) => item.day >= from && item.day <= to) };
}
const addDays = (day, offset) => (day ? new Date(Date.parse(`${day}T00:00:00Z`) + Number(offset ?? 0) * 86_400_000).toISOString().slice(0, 10) : "");

/** Rule checks over the generated items. */
function analyse(items, recipes, targets, allergens) {
  const recipe = (id) => recipes.get(id) ?? {};
  const meals = new Map();
  for (const item of items) {
    const key = `${item.day}|${item.meal}`;
    if (!meals.has(key)) meals.set(key, []);
    meals.get(key).push(item);
  }
  const rows = [];
  const violations = { pairing: [], monAnSide: [], oneplateAlone: [], allergy: [], rice: [], variety: [], caps: [] };
  const mains = []; const sides = []; const breakfasts = [];
  for (const [key, dishes] of [...meals.entries()].sort()) {
    const [day, meal] = key.split("|");
    const roles = dishes.map((dish) => dish.details.role ?? recipe(dish.recipeId).role);
    const kcal = dishes.reduce((sum, dish) => sum + (recipe(dish.recipeId).calories ?? 0) * (dish.details.servings ?? 1) + (dish.details.riceKcal ?? 0), 0);
    const target = targets?.[meal.toLowerCase()] ?? null;
    rows.push({ day, meal, dishes: dishes.length, roles: roles.join("+"), kcalPct: target ? Math.round((kcal / target) * 100) : null, rice: dishes.some((dish) => (dish.details.riceGrams ?? 0) > 0) });
    for (const dish of dishes) {
      const tags = (recipe(dish.recipeId).allergens ?? []).map(norm);
      if (allergens.some((allergen) => tags.includes(allergen))) violations.allergy.push(`${day} ${meal}: ${dish.dishName}`);
    }
    if (meal === "BREAKFAST") { breakfasts.push({ day, id: dishes[0]?.recipeId, name: dishes[0]?.dishName }); continue; }
    const mainDish = dishes.find((dish, index) => ["man", "mot_mon"].includes(roles[index])) ?? dishes[0];
    const main = recipe(mainDish?.recipeId);
    mains.push({ day, meal, id: mainDish?.recipeId, name: mainDish?.dishName, oneplate: main.role === "mot_mon", foreign: (main.cuisine ?? "vietnam") !== "vietnam" });
    if (roles.filter((role) => role === "man").length > 1) violations.monAnSide.push(`${day} ${meal}`);
    if (main.role === "mot_mon" && dishes.length > 2) violations.oneplateAlone.push(`${day} ${meal}: ${dishes.length} dishes`);
    if ((main.cuisine ?? "vietnam") !== "vietnam") {
      const vietSoup = dishes.some((dish, index) => dish !== mainDish && ["canh"].includes(roles[index]) && (recipe(dish.recipeId).cuisine ?? "vietnam") === "vietnam");
      if (vietSoup || dishes.some((dish) => (dish.details.riceGrams ?? 0) > 0)) violations.pairing.push(`${day} ${meal}: foreign main with Vietnamese canh / rice`);
    }
    if (main.role === "man" && (main.cuisine ?? "vietnam") === "vietnam" && !dishes.some((dish) => (dish.details.riceGrams ?? 0) > 0 || (dish.details.riceKcal ?? 0) > 0)) violations.rice.push(`${day} ${meal}: no rice with a Vietnamese món mặn`);
    for (const [index, dish] of dishes.entries()) if (dish !== mainDish && ["canh", "rau"].includes(roles[index])) sides.push({ day, id: dish.recipeId, name: dish.dishName });
  }
  const repeats = (list, window) => {
    const found = [];
    list.forEach((entry, index) => list.forEach((other, otherIndex) => {
      if (otherIndex > index && entry.id && entry.id === other.id && Math.abs(dayDiff(entry.day, other.day)) < window) found.push(`${entry.name}: ${entry.day} / ${other.day}`);
    }));
    return found;
  };
  violations.variety.push(...repeats(mains, 7).map((text) => `main within 7 days — ${text}`));
  violations.variety.push(...repeats(sides, 3).map((text) => `canh/rau within 3 days — ${text}`));
  violations.variety.push(...repeats(breakfasts, 4).map((text) => `breakfast within 4 days — ${text}`));
  const days = [...new Set(mains.map((main) => main.day))].sort();
  for (const day of days) {
    const sameDay = mains.filter((main) => main.day === day && main.oneplate).length;
    if (sameDay > 1) violations.caps.push(`${day}: ${sameDay} one-plate meals`);
    const window = mains.filter((main) => dayDiff(main.day, day) >= 0 && dayDiff(main.day, day) < 7);
    if (window.filter((main) => main.oneplate).length > 3) violations.caps.push(`7 days from ${day}: one-plate > 3`);
    if (window.filter((main) => main.foreign).length > 3) violations.caps.push(`7 days from ${day}: foreign > 3`);
  }
  const pcts = rows.filter((row) => row.kcalPct !== null).map((row) => row.kcalPct);
  return { rows, violations, kcalRange: pcts.length ? [Math.min(...pcts), Math.max(...pcts)] : null, dishesPerMeal: [...new Set(rows.map((row) => row.dishes))].sort() };
}

export async function menus(ctx) {
  const { ownerA, memberA, familyA } = ctx;
  const out = { generation: "client-driven: the Theo tuần view posts /api/menu/generate-days for today and later days of the shown week that have no menu; no server job; 'Tạo lại tuần' (owner) regenerates with replace" };
  // QA health profiles: owner 35 y, 170 cm, 68 kg, moderately active; member 30 y, 158 cm, 52 kg, light, allergic to seafood.
  const p1 = await profile(ownerA, { height: 170, weight: 68, gender: "MALE", activityLevel: "MODERATELY_ACTIVE", birthDate: "1991-05-10" });
  const p2 = await profile(memberA, { height: 158, weight: 52, gender: "FEMALE", activityLevel: "LIGHTLY_ACTIVE", birthDate: "1996-03-02" });
  M("QA health profiles saved", [200, 201].includes(p1.status) && [200, 201].includes(p2.status), `statuses ${p1.status}/${p2.status}`);
  const allergyList = data(await api("GET", "/api/nutrition/allergies", { token: memberA.token }));
  const seafood = (Array.isArray(allergyList) ? allergyList : allergyList?.items ?? []).find((row) => /hải sản/i.test(row.name));
  const health = seafood ? await api("POST", "/api/nutrition/user/profile/health", { token: memberA.token, body: { allergyIds: [seafood.id], conditionIds: [], customAllergies: [], customConditions: [] } }) : { status: 0 };
  M("member allergy (hải sản) saved", [200, 201].includes(health.status), `status ${health.status}`);

  const recipesList = data(await api("GET", "/api/recipes?limit=500", { token: ownerA.token }));
  const recipes = new Map((Array.isArray(recipesList) ? recipesList : recipesList?.items ?? []).map((row) => [row.id, row]));
  const days = weekDays();
  const from = days[0];
  const to = days[days.length - 1];
  const before = await readMenus(ownerA, from, to);
  out.daysWithMenuBeforeOpening = new Set(before.items.map((item) => item.day)).size;
  M("no menu exists before the week view asks for one (nothing generated by a job)", before.items.length === 0, `${before.items.length} items`);
  // The app sends at most one week per request (the shown week): this week's remaining days, then next week.
  const split = days.findIndex((day, index) => index > 0 && new Date(`${day}T00:00:00Z`).getUTCDay() === 1);
  const batches = split > 0 ? [days.slice(0, split), days.slice(split)] : [days];
  for (const batch of batches) {
    const generated = await api("POST", "/api/menu/generate-days", { token: ownerA.token, body: { days: batch, familyId: familyA } });
    M(`generate-days (${batch.length} days)`, generated.status === 200 || generated.status === 201, `status ${generated.status}`);
  }
  const generated = await readMenus(ownerA, from, to);
  const covered = new Set(generated.items.map((item) => item.day));
  M("every requested day has a menu (current + next week)", days.every((day) => covered.has(day)), `${covered.size}/${days.length} days`);
  out.detailKeys = [...new Set(generated.items.flatMap((item) => Object.keys(item.details ?? {})))].sort();

  // Family targets the planner used (QA family context row; numbers only).
  const context = inContainerJson("menu-service", `const { PrismaClient } = require("/app/node_modules/.prisma/client-menu"); const p = new PrismaClient();
    p.familyHealthContext.findUnique({ where: { key: "family:" + process.env.QA_FAMILY } }).then(async (row) => {
      const members = Array.isArray(row && row.members) ? row.members : [];
      const sum = (meal) => members.reduce((total, member) => total + ((member.mealTargets && member.mealTargets[meal]) || 0), 0);
      console.log(JSON.stringify({ members: members.length, allergies: members.flatMap((m) => m.allergies || []).length, breakfast: sum("breakfast"), lunch: sum("lunch"), dinner: sum("dinner") }));
      await p.$disconnect(); });`, { QA_FAMILY: familyA });
  out.targets = context;
  const allergens = seafood ? ["hải sản"] : [];
  out.analysis = analyse(generated.items, recipes, context?.lunch ? context : null, allergens);
  const v = out.analysis.violations;
  M("kcal per meal within 85–115 % of the family target", out.analysis.kcalRange && out.analysis.kcalRange[0] >= 85 && out.analysis.kcalRange[1] <= 115, `range ${JSON.stringify(out.analysis.kcalRange)}`);
  M("pairing: no foreign main with Vietnamese canh / rice", v.pairing.length === 0, v.pairing.slice(0, 3).join("; "));
  M("món mặn never a side", v.monAnSide.length === 0, v.monAnSide.slice(0, 3).join("; "));
  M("một món alone (at most one light side)", v.oneplateAlone.length === 0, v.oneplateAlone.slice(0, 3).join("; "));
  M("rice with every Vietnamese món mặn meal", v.rice.length === 0, v.rice.slice(0, 3).join("; "));
  M("variety windows (mains 7 d, canh/rau 3 d, breakfast 4 d)", v.variety.length === 0, v.variety.slice(0, 3).join("; "));
  M("weekly caps (one-plate ≤1/day ≤3/week, foreign ≤3/week)", v.caps.length === 0, v.caps.slice(0, 3).join("; "));
  M("allergy exclusion (no hải sản dish for the family)", v.allergy.length === 0, v.allergy.slice(0, 3).join("; "));

  // Inputs change: what updates saved menus by itself?
  const snapshot = (items) => JSON.stringify(items.map((item) => [item.day, item.meal, item.recipeId, item.details.servings, item.details.riceGrams]).sort());
  const base = snapshot(generated.items);
  const missing0 = data(await api("GET", "/api/menus/week-missing", { token: ownerA.token }));
  const changes = [];
  const weight = await profile(memberA, { height: 158, weight: 75, gender: "FEMALE", activityLevel: "LIGHTLY_ACTIVE", birthDate: "1996-03-02" });
  await sleep(500);
  changes.push({ change: "member weight 52 → 75 kg", status: weight.status, savedMenusChanged: snapshot((await readMenus(ownerA, from, to)).items) !== base });
  const removed = await api("DELETE", `/api/families/members/${ctx.memberAMemberId}`, { token: ownerA.token });
  changes.push({ change: "member removed", status: removed.status, savedMenusChanged: snapshot((await readMenus(ownerA, from, to)).items) !== base });
  const qr = data(await api("POST", "/api/families/qr", { token: ownerA.token }))?.token;
  const rejoin = await api("POST", "/api/families/qr/join", { token: memberA.token, body: { token: qr } });
  changes.push({ change: "member added back", status: rejoin.status, savedMenusChanged: snapshot((await readMenus(ownerA, from, to)).items) !== base });
  const soon = `${vnDay(1)}T00:00:00.000Z`;
  for (const name of ["Thịt ba chỉ", "Trứng gà", "Cà chua"]) await api("POST", "/api/inventory/items", { token: ownerA.token, body: { familyId: familyA, name, quantity: name === "Trứng gà" ? 10 : 1, unit: name === "Trứng gà" ? "PIECE" : "KILOGRAM", expiryDate: soon } });
  const missing1 = data(await api("GET", "/api/menus/week-missing", { token: ownerA.token }));
  changes.push({ change: "Kho items added (expiring tomorrow)", status: 201, savedMenusChanged: snapshot((await readMenus(ownerA, from, to)).items) !== base, weekMissingBefore: missing0?.count ?? missing0?.items?.length, weekMissingAfter: missing1?.count ?? missing1?.items?.length });
  // Cook today's lunch main with its scaled ingredients.
  const lunch = generated.items.find((item) => item.day === from && item.meal !== "BREAKFAST" && ["man", "mot_mon"].includes(item.details.role)) ?? generated.items.find((item) => item.meal !== "BREAKFAST");
  const dish = recipes.get(lunch?.recipeId);
  const factor = (lunch?.details.servings ?? 1) / (dish?.servings || 1);
  const lines = (dish?.ingredientDetails ?? []).filter((line) => !line.isSeasoning && line.quantity > 0).map((line) => ({ name: line.name, quantity: Math.round(line.quantity * factor * 100) / 100, unit: line.unit }));
  const khoBefore = (await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token })).body?.items ?? [];
  // Plus 2 eggs, which are in Kho, so the deduction itself is always exercised.
  const cooked = await api("POST", "/api/inventory/cook", { token: ownerA.token, body: { familyId: familyA, cookId: randomUUID(), dishName: `${QA_PREFIX}${dish?.name ?? "món"}`, ingredients: [...lines.slice(0, 58), { name: "Trứng gà", quantity: 2, unit: "PIECE" }] } });
  const used = (data(cooked)?.lines ?? []).reduce((sum, line) => sum + (line.used ?? 0), 0);
  const khoAfter = (await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token })).body?.items ?? [];
  const missing2 = data(await api("GET", "/api/menus/week-missing", { token: ownerA.token }));
  changes.push({ change: "cooked today's main (Đã ăn)", status: cooked.status, khoDeducted: used > 0 || JSON.stringify(khoBefore.map((i) => i.quantity)) !== JSON.stringify(khoAfter.map((i) => i.quantity)), savedMenusChanged: snapshot((await readMenus(ownerA, from, to)).items) !== base, weekMissingAfter: missing2?.count ?? missing2?.items?.length });
  M("cooking deducts Kho", changes.at(-1).khoDeducted, `status ${cooked.status}`);
  // Owner regeneration ("Tạo lại tuần") applies the new inputs.
  const regen = await api("POST", "/api/menu/generate-days", { token: ownerA.token, body: { days: days.slice(0, 7), familyId: familyA, replace: true } });
  const after = await readMenus(ownerA, from, to);
  changes.push({ change: "Tạo lại tuần (replace, owner)", status: regen.status, savedMenusChanged: snapshot(after.items) !== base });
  M("member cannot regenerate the week (owner only)", (await api("POST", "/api/menu/generate-days", { token: memberA.token, body: { days: days.slice(0, 2), familyId: familyA, replace: true } })).status === 403);
  out.changes = changes;

  // "Cần mua tuần này" vs an independent recomputation (presence by ingredient name, today → Sunday).
  // "This week" = today through Sunday (on a Sunday: today only), like the server.
  const sunday = days.find((day) => new Date(`${day}T00:00:00Z`).getUTCDay() === 0) ?? days[6];
  out.weekMissingRange = `${from} → ${sunday}`;
  const week = after.items.filter((item) => item.day >= from && item.day <= sunday);
  const need = new Map();
  for (const item of week) {
    const r = recipes.get(item.recipeId);
    const f = (item.details.servings ?? 1) / (r?.servings || 1);
    for (const line of r?.ingredientDetails ?? []) if (!line.isSeasoning) need.set(norm(line.name), (need.get(norm(line.name)) ?? 0) + (line.quantity ?? 0) * f);
    if ((item.details.riceGrams ?? 0) > 0) need.set("gạo", (need.get("gạo") ?? 0) + item.details.riceGrams);
  }
  const kho = (await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token })).body?.items ?? [];
  const inKho = new Set(kho.filter((row) => row.quantity > 0 && !row.deliveryOrderId).map((row) => norm(row.name)));
  const expected = [...need.keys()].filter((name) => !inKho.has(name));
  const missingNow = data(await api("GET", "/api/menus/week-missing", { token: ownerA.token }));
  const reported = new Set((missingNow?.items ?? []).map((row) => norm(row.name)));
  const unconverted = new Set((missingNow?.unconverted ?? []).map((row) => norm(row.name)));
  out.weekMissing = {
    expectedCount: expected.length,
    reportedCount: reported.size,
    onlyExpected: expected.filter((name) => !reported.has(name) && !unconverted.has(name)).slice(0, 20),
    onlyReported: [...reported].filter((name) => !need.has(name)).slice(0, 20),
  };
  M("Cần mua tuần này matches the recomputation (by ingredient)", out.weekMissing.onlyExpected.length === 0 && out.weekMissing.onlyReported.length === 0, `expected ${expected.length}, reported ${reported.size}`);
  return out;
}
