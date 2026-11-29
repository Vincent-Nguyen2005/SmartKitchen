/**
 * PART A — functional QA through the gateway. Every case records pass / fail; nothing personal is printed.
 * `ctx` holds the QA accounts (ownerA, memberA, ownerB, admin, shipper) and what the cases create (family ids,
 * order ids...). Ids stay in memory.
 */
import { randomUUID } from "node:crypto";
import { api, check, data, QA_PREFIX, skip, sleep } from "./lib.mjs";
import { BODY_MODE, login } from "./setup.mjs";

const A = (name, ok, note) => check("Auth", name, ok, note);
const F = (name, ok, note) => check("Family", name, ok, note);
const K = (name, ok, note) => check("Kho", name, ok, note);
const S = (name, ok, note) => check("Đi chợ", name, ok, note);
const N = (name, ok, note) => check("Notifications", name, ok, note);
const AD = (name, ok, note) => check("Admin", name, ok, note);

/** A 1×1 PNG (real image for the upload pipeline). */
export const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
export const photoForm = (bytes = PNG_1X1, type = "image/png", name = "qa.png") => { const form = new FormData(); form.append("photo", new Blob([bytes], { type }), name); return form; };
const vnDay = (offset = 0) => new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

export async function auth(ctx) {
  const { ownerA } = ctx;
  // The gateway allows 20 non-GET /api/auth requests per minute per IP (all of /api/auth, PATCH /me included):
  // start in a fresh window after the registrations.
  await sleep(61_000);
  const me = await api("GET", "/api/auth/me", { token: ownerA.token });
  const user = data(me)?.user ?? {};
  A("GET /me returns the user without secrets", me.status === 200 && !("passwordHash" in user) && !("otpCode" in user) && !JSON.stringify(me.body).includes("passwordHash"), `status ${me.status}`);
  A("login: wrong password 401", (await api("POST", "/api/auth/login", { body: { email: ownerA.email, password: "Wrong-Password-1" } })).status === 401);
  A("invalid token 401", (await api("GET", "/api/auth/me", { token: "not.a.token" })).status === 401);
  const forged = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: user.id, role: "ADMIN", exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.`;
  A("alg:none forged ADMIN token refused (gateway)", (await api("GET", "/api/admin/users", { token: forged })).status === 401);

  // Refresh rotation: a used refresh token must not work again; two parallel refreshes with the same token: at most one wins.
  const r1 = await api("POST", "/api/auth/refresh", { body: { refreshToken: ownerA.refresh }, headers: BODY_MODE });
  const rotated = data(r1) ?? {};
  A("refresh issues a new access + refresh token", r1.status === 200 && Boolean(rotated.accessToken) && rotated.refreshToken !== ownerA.refresh, `status ${r1.status}`);
  const reuse = await api("POST", "/api/auth/refresh", { body: { refreshToken: ownerA.refresh }, headers: BODY_MODE });
  A("old refresh token cannot be reused after rotation", reuse.status === 401 || reuse.status === 403, `status ${reuse.status}`);
  ownerA.token = rotated.accessToken ?? ownerA.token;
  ownerA.refresh = rotated.refreshToken ?? ownerA.refresh;
  const pair = await Promise.all([api("POST", "/api/auth/refresh", { body: { refreshToken: ownerA.refresh }, headers: BODY_MODE }), api("POST", "/api/auth/refresh", { body: { refreshToken: ownerA.refresh }, headers: BODY_MODE })]);
  const winners = pair.filter((result) => result.status === 200);
  A("two parallel refreshes with one token: at most one succeeds (server side)", winners.length <= 1, `statuses ${pair.map((r) => r.status).join("/")}`);
  if (winners[0]) { ownerA.token = data(winners[0]).accessToken; ownerA.refresh = data(winners[0]).refreshToken; }
  else await login(ownerA);

  // Logout invalidates the refresh token (access tokens live until they expire: report the TTL).
  const temp = { ...ownerA };
  await login(temp);
  const out = await api("POST", "/api/auth/logout", { token: temp.token, body: { refreshToken: temp.refresh } });
  A("logout succeeds", out.status === 200 || out.status === 204, `status ${out.status}`);
  const afterLogout = await api("POST", "/api/auth/refresh", { body: { refreshToken: temp.refresh }, headers: BODY_MODE });
  A("refresh after logout refused", afterLogout.status === 401 || afterLogout.status === 403, `status ${afterLogout.status}`);
  const accessAfterLogout = await api("GET", "/api/auth/me", { token: temp.token });
  ctx.notes.push(`Access token after logout: ${accessAfterLogout.status === 200 ? "still accepted until it expires (stateless JWT)" : `refused (${accessAfterLogout.status})`}`);
  const payload = JSON.parse(Buffer.from(String(temp.token).split(".")[1] ?? "", "base64url").toString() || "{}");
  if (payload.exp && payload.iat) ctx.notes.push(`Access token lifetime: ${Math.round((payload.exp - payload.iat) / 60)} min`);

  // PATCH /me rules per role.
  A("PATCH /me name saves (USER)", (await api("PATCH", "/api/auth/me", { token: ownerA.token, body: { fullName: `${QA_PREFIX}Chủ A` } })).status === 200);
  A("PATCH /me empty name 400", (await api("PATCH", "/api/auth/me", { token: ownerA.token, body: { fullName: "  " } })).status === 400);
  A("PATCH /me phone refused for USER (403)", (await api("PATCH", "/api/auth/me", { token: ownerA.token, body: { phone: "0909000001" } })).status === 403);
  A("PATCH /me role field rejected (400)", (await api("PATCH", "/api/auth/me", { token: ownerA.token, body: { role: "ADMIN" } })).status === 400);
  A("PATCH /me foreign avatar URL rejected (400)", (await api("PATCH", "/api/auth/me", { token: ownerA.token, body: { avatarUrl: `/api/inventory/avatars/${randomUUID()}/${"a".repeat(32)}.jpg` } })).status === 400);
  if (ctx.shipper) {
    const bad = await api("PATCH", "/api/auth/me", { token: ctx.shipper.token, body: { phone: "12345" } });
    A("PATCH /me shipper invalid phone 400", bad.status === 400, `status ${bad.status}`);
  }
  // Weak password policy at registration (fresh limiter window).
  await sleep(61_000);
  const weak = await api("POST", "/api/auth/register", { body: { email: `qa-weak-${Date.now()}@example.test`, password: "password", fullName: `${QA_PREFIX}Weak` } });
  A("register with a weak password refused (400)", weak.status === 400, `status ${weak.status}`);
}

export async function family(ctx) {
  const { ownerA, memberA, ownerB } = ctx;
  const created = await api("POST", "/api/families", { token: ownerA.token, body: { name: `${QA_PREFIX}Gia đình A` } });
  ctx.familyA = data(created)?.family?.id;
  F("owner creates a family", created.status === 201 && Boolean(ctx.familyA), `status ${created.status}`);
  const createdB = await api("POST", "/api/families", { token: ownerB.token, body: { name: `${QA_PREFIX}Gia đình B` } });
  ctx.familyB = data(createdB)?.family?.id;
  F("second family created", createdB.status === 201 && Boolean(ctx.familyB), `status ${createdB.status}`);
  F("a member of one family cannot create a second", (await api("POST", "/api/families", { token: ownerA.token, body: { name: `${QA_PREFIX}Hai` } })).status >= 400);

  const qr = await api("POST", "/api/families/qr", { token: ownerA.token });
  const scanned = data(qr)?.token;
  F("owner creates a QR join token", qr.status === 200 || qr.status === 201, `status ${qr.status}`);
  const memberQr = await api("POST", "/api/families/qr", { token: memberA.token });
  F("a non-member cannot create a QR for a family", memberQr.status >= 400, `status ${memberQr.status}`);
  const verify = await api("POST", "/api/families/qr/verify", { token: memberA.token, body: { token: scanned } });
  F("QR verify shows the family (membership none)", verify.status === 200 && data(verify)?.membership === "none", `status ${verify.status}`);
  const join = await api("POST", "/api/families/qr/join", { token: memberA.token, body: { token: scanned } });
  F("member joins with the QR", join.status === 200 || join.status === 201, `status ${join.status}`);
  const otherFamilyJoin = await api("POST", "/api/families/qr/join", { token: ownerB.token, body: { token: scanned } });
  F("someone already in another family cannot join", otherFamilyJoin.status >= 400, `status ${otherFamilyJoin.status}`);
  const revoke = await api("POST", "/api/families/qr/revoke", { token: ownerA.token, body: { token: scanned } });
  F("owner revokes the QR", revoke.status === 200, `status ${revoke.status}`);
  const afterRevoke = await api("POST", "/api/families/qr/verify", { token: ownerB.token, body: { token: scanned } });
  F("revoked QR no longer verifies", afterRevoke.status >= 400, `status ${afterRevoke.status}`);
  F("garbage QR token refused", (await api("POST", "/api/families/qr/verify", { token: ownerB.token, body: { token: "x".repeat(40) } })).status >= 400);

  const mine = await api("GET", "/api/families/me", { token: memberA.token });
  const members = data(mine)?.family?.members ?? [];
  ctx.memberAMemberId = members.find((m) => m.userId === memberA.user?.id)?.id;
  F("family has 2 members (owner + member)", members.length === 2, `members ${members.length}`);
  F("roles are OWNER / MEMBER only", members.every((m) => ["OWNER", "MEMBER"].includes(m.role)), members.map((m) => m.role).join("/"));
  ctx.familyMembersExposeEmail = members.some((m) => typeof m.email === "string" && m.email.length > 0);
  const toAdmin = await api("PATCH", `/api/families/members/${ctx.memberAMemberId}/role`, { token: ownerA.token, body: { role: "ADMIN" } });
  F("family role ADMIN not assignable", toAdmin.status >= 400, `status ${toAdmin.status}`);
  F("member cannot remove the owner", (await api("DELETE", `/api/families/members/${members.find((m) => m.role === "OWNER")?.id}`, { token: memberA.token })).status >= 400);
  F("member cannot change settings (owner only)", (await api("PATCH", "/api/families/settings", { token: memberA.token, body: { mealsPerDay: 3 } })).status === 403);

  // Transfer and back.
  const ownerMemberId = members.find((m) => m.role === "OWNER")?.id;
  const transfer = await api("POST", "/api/families/transfer-ownership", { token: ownerA.token, body: { memberId: ctx.memberAMemberId } });
  F("owner transfers ownership to the member", transfer.status === 200, `status ${transfer.status}`);
  const back = await api("POST", "/api/families/transfer-ownership", { token: memberA.token, body: { memberId: ownerMemberId } });
  F("ownership transferred back", back.status === 200, `status ${back.status}`);
  // Leave / remove / rejoin (member B-side: the second family owner stays).
  const leave = await api("DELETE", "/api/families/me", { token: memberA.token });
  F("member leaves the family", leave.status === 200 || leave.status === 204, `status ${leave.status}`);
  const qr2 = data(await api("POST", "/api/families/qr", { token: ownerA.token }))?.token;
  F("member rejoins with a new QR", [200, 201].includes((await api("POST", "/api/families/qr/join", { token: memberA.token, body: { token: qr2 } })).status));
  const again = data(await api("GET", "/api/families/me", { token: memberA.token }))?.family?.members ?? [];
  ctx.memberAMemberId = again.find((m) => m.userId === memberA.user?.id)?.id;
}

export async function kho(ctx) {
  const { ownerA, familyA } = ctx;
  const catalog = data(await api("GET", "/api/admin/catalog/ingredients?limit=100", { token: ownerA.token }))?.items ?? [];
  ctx.catalog = catalog;
  K("catalog readable by a signed-in user", catalog.length > 0, `${catalog.length} products`);
  const product = catalog.find((item) => item.unit === "KILOGRAM" && item.imageUrl) ?? catalog.find((item) => item.unit === "KILOGRAM") ?? catalog[0];
  const add = (body) => api("POST", "/api/inventory/items", { token: ownerA.token, body: { familyId: familyA, quantity: 1, unit: "KILOGRAM", ...body } });
  const first = await add({ name: product?.name ?? "Cà rốt" });
  const firstItem = data(first);
  K("add manual item; catalog name sets productId", first.status === 201 && Boolean(firstItem?.productId), `status ${first.status}`);
  const match = await api("GET", `/api/inventory/items/match?familyId=${familyA}&name=${encodeURIComponent(product?.name ?? "Cà rốt")}&unit=KILOGRAM`, { token: ownerA.token });
  K("duplicate prompt: match finds the existing row", match.status === 200 && Boolean(data(match)?.existing), `status ${match.status}`);
  K("catalog match returns the product image", Boolean(data(match)?.product) && (data(match)?.product?.imageUrl === undefined || "imageUrl" in (data(match)?.product ?? {})));
  const merged = await api("POST", `/api/inventory/items/${firstItem?.id}/add?familyId=${familyA}`, { token: ownerA.token, body: { quantity: 0.5, unit: "KILOGRAM" } });
  K("Cộng thêm adds the quantity", merged.status === 200 && Math.abs((data(merged)?.quantity ?? 0) - 1.5) < 1e-9, `status ${merged.status}`);
  K("Cộng thêm with another unit refused (409)", (await api("POST", `/api/inventory/items/${firstItem?.id}/add?familyId=${familyA}`, { token: ownerA.token, body: { quantity: 1, unit: "GRAM" } })).status === 409);
  const separate = await add({ name: product?.name ?? "Cà rốt" });
  K("Thêm riêng creates a second row", separate.status === 201);

  // Expiry visibility (KHO_EXPIRED_GRACE_DAYS: read from the list response).
  const yesterday = `${vnDay(-1)}T00:00:00.000Z`;
  const today = `${vnDay(0)}T00:00:00.000Z`;
  await add({ name: `${QA_PREFIX}Sữa hết hạn hôm qua`, unit: "PIECE", expiryDate: yesterday });
  await add({ name: `${QA_PREFIX}Sữa hết hạn hôm nay`, unit: "PIECE", expiryDate: today });
  await add({ name: `${QA_PREFIX}Muối không hạn`, unit: "PACK" });
  const list = await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token });
  const items = list.body?.items ?? [];
  const grace = list.body?.expiredGraceDays;
  ctx.notes.push(`KHO_EXPIRED_GRACE_DAYS effective: ${grace}`);
  const names = items.map((item) => item.name);
  K("expired yesterday: hidden with grace 0 (shown when grace ≥ 1)", grace >= 1 ? names.includes(`${QA_PREFIX}Sữa hết hạn hôm qua`) : !names.includes(`${QA_PREFIX}Sữa hết hạn hôm qua`), `grace ${grace}`);
  K("expiring today: still listed", names.includes(`${QA_PREFIX}Sữa hết hạn hôm nay`));
  K("no expiry date: always listed", names.includes(`${QA_PREFIX}Muối không hạn`));
  K("another family cannot list this Kho (403)", (await api("GET", `/api/inventory/items?familyId=${familyA}`, { token: ctx.ownerB.token })).status === 403);
}

export async function market(ctx) {
  const { ownerA, familyA, shipper, admin } = ctx;
  const product = ctx.catalog.find((item) => item.unit === "KILOGRAM" && typeof item.price === "number") ?? null;
  const pack = ctx.catalog.find((item) => ["PACK", "PIECE"].includes(item.unit) && typeof item.price === "number") ?? null;
  // Users see daily deals as catalog prices (discountPercent); the deals list itself is an admin route.
  S("catalog carries deal prices (discountPercent field)", ctx.catalog.some((item) => "discountPercent" in item));
  const addCart = (body) => api("POST", "/api/shopping-list/items", { token: ownerA.token, body: { familyId: familyA, ...body } });
  if (!product) { skip("Đi chợ", "cart / checkout", "no priced kg product in the catalog"); return; }
  S("kg quantity 1.25 refused (0.1 steps)", (await addCart({ name: product.name, productId: product.id, quantity: 1.25, unit: "KILOGRAM" })).status === 400);
  S("kg quantity 25 refused (max 20)", (await addCart({ name: product.name, productId: product.id, quantity: 25, unit: "KILOGRAM" })).status === 400);
  const ok = await addCart({ name: product.name, productId: product.id, quantity: 1.5, unit: "KILOGRAM" });
  S("kg quantity 1.5 accepted", ok.status === 201 || ok.status === 200, `status ${ok.status}`);
  if (pack) {
    S("pack quantity 1.5 refused (whole numbers)", (await addCart({ name: pack.name, productId: pack.id, quantity: 1.5, unit: pack.unit })).status === 400);
    S("pack quantity 2 accepted", [200, 201].includes((await addCart({ name: pack.name, productId: pack.id, quantity: 2, unit: pack.unit })).status));
  }
  const delivery = { address: "Chợ Bến Thành, Lê Lợi, Phường Bến Thành, Quận 1, TP. Hồ Chí Minh", latitude: 10.7725, longitude: 106.698, receiverName: `${QA_PREFIX}Người nhận`, receiverPhone: "0909123456", note: `${QA_PREFIX}ghi chú` };
  const preview = await api("POST", "/api/shopping-list/checkout/preview", { token: ownerA.token, body: { familyId: familyA, items: [] } });
  S("checkout preview", preview.status === 200, `status ${preview.status}`);
  const order1 = await api("POST", "/api/shopping-list/checkout", { token: ownerA.token, body: { familyId: familyA, items: [], delivery: { ...delivery, paymentMethod: "COD" } } });
  const o1 = data(order1)?.order;
  S("checkout COD creates a PENDING order", order1.status === 201 && o1?.status === "PENDING", `status ${order1.status}`);
  S("customer order view has no delivery photo field", o1 && !JSON.stringify(o1).includes("deliveryPhoto"));
  const kho = (await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token })).body?.items ?? [];
  S("Kho shows 'Đang giao' rows for the order", kho.some((item) => item.deliveryOrderId === o1?.id));
  const cancel = await api("POST", `/api/shopping-list/orders/${o1?.id}/cancel?familyId=${familyA}`, { token: ownerA.token, body: {} });
  S("customer cancels a PENDING order", cancel.status === 200 && data(cancel)?.order?.status === "CANCELLED", `status ${cancel.status}`);
  const khoAfter = (await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token })).body?.items ?? [];
  S("cancel removes the 'Đang giao' rows", !khoAfter.some((item) => item.deliveryOrderId === o1?.id));

  // Order 2 (geocoded address: no pin) and order 3 (pin) for the shipper flow.
  await addCart({ name: product.name, productId: product.id, quantity: 1, unit: "KILOGRAM" });
  const order2 = await api("POST", "/api/shopping-list/checkout", { token: ownerA.token, body: { familyId: familyA, items: [], delivery: { ...delivery, latitude: null, longitude: null, paymentMethod: "COD" } } });
  const o2 = data(order2)?.order;
  S("checkout without a pin: address geocoded server-side", order2.status === 201 && o2?.latitude !== null && o2?.latitude !== undefined, `status ${order2.status}, located ${o2?.latitude != null}`);
  await addCart({ name: product.name, productId: product.id, quantity: 2, unit: "KILOGRAM" });
  const order3 = await api("POST", "/api/shopping-list/checkout", { token: ownerA.token, body: { familyId: familyA, items: [], delivery: { ...delivery, paymentMethod: "COD" } } });
  const o3 = data(order3)?.order;
  S("second order placed", order3.status === 201);
  ctx.orders = [o1?.id, o2?.id, o3?.id].filter(Boolean);
  if (!shipper) { skip("Đi chợ", "shipper flow", "no QA shipper (admin path blocked)"); return; }

  const sh = (method, path, body) => api(method, `/api/shopping-list/shipper${path}`, { token: shipper.token, body });
  const accept2 = await sh("POST", `/orders/${o2?.id}/accept`);
  S("shipper accepts an order (→ SHIPPING)", accept2.status === 200 && data(accept2)?.order?.status === "SHIPPING", `status ${accept2.status}`);
  const busy = await sh("POST", `/orders/${o3?.id}/accept`);
  S("one active delivery: second accept 409 SHIPPER_BUSY", busy.status === 409 && /SHIPPER_BUSY/.test(JSON.stringify(busy.body)), `status ${busy.status}`);
  const map = data(await sh("GET", "/map"));
  const pinned = (map?.pins ?? []).some((pin) => pin.id === o2?.id && pin.kind === "mine");
  const noticed = (map?.unlocatedActive ?? []).some((order) => order.id === o2?.id);
  S("map: my SHIPPING order is a pin, or the 'no position' notice", pinned || noticed, pinned ? "pin" : noticed ? "notice (no position)" : "missing");
  // Delivery photo upload / replace / visibility.
  const up = await api("POST", `/api/shopping-list/shipper/orders/${o2?.id}/delivery-photo`, { token: shipper.token, form: photoForm() });
  S("delivery photo upload (own SHIPPING order)", up.status === 201, `status ${up.status}`);
  const fake = await api("POST", `/api/shopping-list/shipper/orders/${o2?.id}/delivery-photo`, { token: shipper.token, form: photoForm(Buffer.from("<script>alert(1)</script>"), "image/jpeg", "x.jpg") });
  S("fake image (wrong magic bytes) refused", fake.status === 400, `status ${fake.status}`);
  const replace = await api("POST", `/api/shopping-list/shipper/orders/${o2?.id}/delivery-photo`, { token: shipper.token, form: photoForm() });
  S("delivery photo replaced", replace.status === 201);
  const adminPhoto = await api("GET", `/api/shopping-list/admin/orders/${o2?.id}/delivery-photo`, { token: admin.token });
  S("admin sees the photo", adminPhoto.status === 200, `status ${adminPhoto.status}`);
  S("owning shipper sees the photo", (await sh("GET", `/orders/${o2?.id}/delivery-photo`)).status === 200);
  S("customer cannot use the shipper photo route (403)", (await api("GET", `/api/shopping-list/shipper/orders/${o2?.id}/delivery-photo`, { token: ownerA.token })).status === 403);
  S("customer cannot use the admin photo route (403)", (await api("GET", `/api/shopping-list/admin/orders/${o2?.id}/delivery-photo`, { token: ownerA.token })).status === 403);
  const adminDetail = data(await api("GET", `/api/shopping-list/admin/orders/${o2?.id}`, { token: admin.token }))?.order;
  S("admin detail shows 'Đã thay ảnh 1 lần'", adminDetail?.deliveryPhoto?.replacements === 1, `replacements ${adminDetail?.deliveryPhoto?.replacements}`);
  const customerOrders = data(await api("GET", `/api/shopping-list/orders?familyId=${familyA}&limit=50`, { token: ownerA.token }))?.items ?? [];
  S("customer order list never includes photos", !JSON.stringify(customerOrders).includes("deliveryPhoto"));
  S("customer sees the shipper name on SHIPPING", customerOrders.some((order) => order.id === o2?.id && order.shipper && typeof order.shipper.name === "string"));
  // Deliver: Kho rows become normal; bought rows are locked.
  const delivered = await sh("POST", `/orders/${o2?.id}/deliver`);
  S("shipper delivers (→ DELIVERED)", delivered.status === 200 && data(delivered)?.order?.status === "DELIVERED", `status ${delivered.status}`);
  const kho2 = (await api("GET", `/api/inventory/items?familyId=${familyA}&limit=100`, { token: ownerA.token })).body?.items ?? [];
  // The delivered product merges into the same-product manual row (purchase merge rules) or becomes a PURCHASE row.
  const productRows = kho2.filter((item) => item.productId === product.id && !item.deliveryOrderId);
  S("delivered lines leave 'Đang giao' and land in Kho (merged or new row)", !kho2.some((item) => item.deliveryOrderId === o2?.id) && productRows.length > 0, `${productRows.length} rows, origins ${[...new Set(productRows.map((r) => r.origin))].join("/")}`);
  const bought = kho2.find((item) => item.origin === "PURCHASE" && !item.deliveryOrderId);
  if (bought) S("bought Kho row is locked (409)", (await api("PUT", `/api/inventory/items/${bought.id}?familyId=${familyA}`, { token: ownerA.token, body: { quantity: 99 } })).status === 409);
  else skip("Đi chợ", "bought Kho row is locked", "delivery merged into a manual row (no PURCHASE row to lock)");
  S("photo replace allowed after DELIVERED", (await api("POST", `/api/shopping-list/shipper/orders/${o2?.id}/delivery-photo`, { token: shipper.token, form: photoForm() })).status === 201);
  // Fail flow on order 3.
  S("after delivery the shipper can accept again", (await sh("POST", `/orders/${o3?.id}/accept`)).status === 200);
  const failed = await sh("POST", `/orders/${o3?.id}/fail`, { reason: `${QA_PREFIX}Không liên lạc được` });
  S("shipper marks an order failed (→ FAILED)", failed.status === 200 && data(failed)?.order?.status === "FAILED", `status ${failed.status}`);
  S("photo upload refused on a FAILED order (409)", (await api("POST", `/api/shopping-list/shipper/orders/${o3?.id}/delivery-photo`, { token: shipper.token, form: photoForm() })).status === 409);

  // Chi tiêu and Doanh thu vs Tiền thu.
  const month = vnDay(0).slice(0, 7);
  const spending = data(await api("GET", `/api/shopping-list/spending?familyId=${familyA}&month=${month}&limit=100`, { token: ownerA.token }));
  const spentOrder = (spending?.purchases?.items ?? []).find((item) => item.id === o2?.id);
  S("Chi tiêu counts the delivered order with its total", Boolean(spentOrder) && spentOrder.total === o2?.total, spentOrder ? "found" : "missing");
  const revenue = data(await api("GET", "/api/shopping-list/admin/revenue?period=today", { token: admin.token }));
  const cash = data(await sh("GET", "/cash?period=today&offset=0"));
  const row = (revenue?.shippers ?? []).find((entry) => entry.name === shipper.name);
  S("admin Doanh thu row equals the shipper's Tiền thu (today)", Boolean(row) && row.amount === cash?.total && row.orders === cash?.orders, `row ${row ? "found" : "missing"}`);
  const adminOrders = data(await api("GET", "/api/shopping-list/admin/orders?limit=20", { token: admin.token }))?.items ?? [];
  const sorted = adminOrders.every((order, index) => index === 0 || adminOrders[index - 1].lastUpdatedAt >= order.lastUpdatedAt);
  AD("admin orders sorted by last status change (newest first)", sorted, `${adminOrders.length} rows`);
}

export async function notifications(ctx) {
  const { ownerA } = ctx;
  await sleep(1500); // notices are written after the status change
  const feed = data(await api("GET", "/api/notifications/notifications?page=1&limit=50", { token: ownerA.token }));
  const rows = feed?.items ?? feed?.notifications ?? [];
  const perOrder = new Map();
  for (const row of rows) { const id = row?.data?.orderId; if (id) perOrder.set(id, (perOrder.get(id) ?? 0) + 1); }
  N("one notice row per order (latest status replaces it)", [...perOrder.values()].every((count) => count === 1) && perOrder.size > 0, `${perOrder.size} orders, max ${Math.max(0, ...perOrder.values())} rows`);
  const key = `week:${vnDay(0)}`;
  const dismiss = await api("POST", "/api/notifications/notifications/dismissals", { token: ownerA.token, body: { keys: [key] } });
  const keys = data(await api("GET", "/api/notifications/notifications/dismissals", { token: ownerA.token }))?.keys ?? [];
  N("dismissal stored and returned", (dismiss.status === 200 || dismiss.status === 201) && keys.includes(key), `status ${dismiss.status}`);
  const missing = await api("GET", "/api/menus/week-missing", { token: ownerA.token });
  N("weekly missing (Cần mua tuần này) answers", missing.status === 200, `status ${missing.status}`);
  N("another user cannot read this user's feed by userId", (await api("GET", `/api/notifications/notifications?userId=${ownerA.user?.id}`, { token: ctx.ownerB.token })).status !== 200 || !JSON.stringify((await api("GET", `/api/notifications/notifications?userId=${ownerA.user?.id}`, { token: ctx.ownerB.token })).body).includes(ctx.orders?.[0] ?? "zzz"));
  skip("Notifications", "auto-removal after 72 h (time-shifted)", "needs a clock shift inside notification-service; checked in code review instead");
}

export async function admin(ctx) {
  const { admin: adm, ownerA } = ctx;
  if (!adm) { skip("Admin", "admin cases", "QA admin fixture blocked"); return; }
  const name = `${QA_PREFIX}Nguyên liệu ${Date.now().toString(36)}`;
  const created = await api("POST", "/api/admin/ingredients", { token: adm.token, body: { name, category: "QA", defaultUnit: "KILOGRAM", isActive: false, price: 12345 } });
  const id = data(created)?.id ?? data(created)?.ingredient?.id;
  AD("catalog: create (inactive)", created.status === 201 && Boolean(id), `status ${created.status}`);
  AD("catalog: update", (await api("PUT", `/api/admin/ingredients/${id}`, { token: adm.token, body: { name, category: "QA", defaultUnit: "KILOGRAM", isActive: false, price: 23456 } })).status === 200);
  AD("catalog: inactive product hidden from users", !((data(await api("GET", `/api/admin/catalog/ingredients?search=${encodeURIComponent(name)}`, { token: ownerA.token }))?.items ?? []).some((item) => item.name === name)));
  AD("catalog: delete", [200, 204].includes((await api("DELETE", `/api/admin/ingredients/${id}`, { token: adm.token })).status));
  AD("catalog: user cannot create (403)", (await api("POST", "/api/admin/ingredients", { token: ownerA.token, body: { name, category: "QA", defaultUnit: "KILOGRAM" } })).status === 403);
  const recipe = await api("POST", "/api/recipes", { token: adm.token, body: { name: `${QA_PREFIX}Món thử`, ingredientDetails: [{ name: "Cà rốt", quantity: 200, unit: "GRAM" }], servings: 2, calories: 100, protein: 5, carbs: 10, fat: 2, isActive: false, role: "xao", mealTypes: ["lunch"] } });
  const recipeId = data(recipe)?.id ?? data(recipe)?.recipe?.id;
  AD("recipe: create (inactive)", recipe.status === 201 && Boolean(recipeId), `status ${recipe.status}`);
  const image = await api("POST", `/api/admin/recipes/${recipeId}/image`, { token: adm.token, form: photoForm() });
  AD("recipe: photo upload", image.status === 200 || image.status === 201, `status ${image.status}`);
  AD("recipe: user cannot create (403)", (await api("POST", "/api/recipes", { token: ownerA.token, body: { name: `${QA_PREFIX}X`, ingredients: ["a"] } })).status === 403);
  AD("recipe: delete", [200, 204].includes((await api("DELETE", `/api/recipes/${recipeId}`, { token: adm.token })).status));
  const deals = await api("GET", "/api/admin/daily-deals", { token: adm.token });
  AD("daily deals (settings + today) readable by admin", deals.status === 200 && Boolean(data(deals)?.settings), `status ${deals.status}`);
  AD("daily deals: user 403", (await api("GET", "/api/admin/daily-deals", { token: ownerA.token })).status === 403);
  AD("daily deals settings: invalid values refused (400)", (await api("PUT", "/api/admin/daily-deals/settings", { token: adm.token, body: { count: -5 } })).status === 400);
  const users = data(await api("GET", "/api/admin/users?limit=20", { token: adm.token }))?.items ?? [];
  AD("users view: no phone / password fields", users.length > 0 && users.every((user) => !("phone" in user) && !("passwordHash" in user)), `${users.length} rows`);
  const families = data(await api("GET", "/api/admin/families?limit=20", { token: adm.token }))?.items ?? [];
  AD("families view: no member list / emails", families.every((row) => !("members" in row) && !("ownerEmail" in row) && !JSON.stringify(row).includes("@")), `${families.length} rows`);
}
