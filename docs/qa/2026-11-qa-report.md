# SmartKitchen QA report — 2026-11-29

Full functional, menu, load and security check of the running stack (compose project `smartkitchen`, `main` at PR #113), through the local gateway `http://localhost:4000` only. It was done with throwaway QA accounts and families, and no app or service code was changed. The scripts are in `scripts/qa/` (see their README) and can be rerun; they create and delete their own data.

## Summary

| Area | Cases | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| Auth | 30 | 30 | 0 | 0 |
| Family | 20 | 20 | 0 | 0 |
| Kho | 11 | 11 | 0 | 0 |
| Đi chợ (cart, orders, shipper, photos, money) | 36 | 34 | 1 | 1 |
| Notifications | 5 | 4 | 0 | 1 |
| Admin | 18 | 18 | 0 | 0 |
| Menus (PART B) | 17 | 17 | 0 | 0 |
| Load (PART C) | 3 | 2 | 1 | 0 |
| Security (PART D) | 47 | 43 | 4 | 0 |
| **Total** | **187** | **179** | **6** | **2** |

Skipped:
- **"Bought Kho row is locked":** in this run the delivered product merged into the family's existing manual row, so there was no PURCHASE row to lock. The rule itself is covered by unit tests.
- **"Order notices disappear after 72 h":** this needs a clock shift inside notification-service. It was checked in code instead: `services/order-notice-expiry.ts`, TTL 72 h, rows are filtered and deleted when the feed is read.

The test setup needed one workaround. Registration sends a real OTP e-mail; for the reserved QA domain it bounces back to the SMTP account (13 such messages over the whole QA session). The script therefore read each QA account's own OTP from the auth database and verified it through the API. The QA admin is a QA account promoted in the auth database; QA shippers were created through the admin API.

## Findings (by severity)

### High

**H1. Every service and database port is published on all host interfaces (22 containers).**
- **Steps:** `docker ps` shows `0.0.0.0:<port>` for all services and all Postgres databases (e.g. `5404:5432`). In `docker-compose.yml` the database password is the default `postgres`.
- **Impact:** anyone on the same network can connect to every database with the default password and read or alter all data. They can also call services directly, bypassing the gateway: no rate limits, and services that trust `x-user-id` headers can be impersonated. `docker-compose.remote.yml` removes the ports on the shared host, but any machine running the base file is exposed.
- **Fix:** bind published ports to `127.0.0.1` (e.g. `"127.0.0.1:5404:5432"`) or publish only the gateway; use non-default database passwords from `.env`.
- **Files:** `docker-compose.yml`.

**H2. `pnpm audit --prod`: 2 critical, 21 high, 11 moderate advisories.** The most relevant ones:

| Package | Severity | Issue | Fixed in |
|---|---|---|---|
| `proxy-addr` 2.0.7 | critical | IP spoofing via IPv4-mapped IPv6 trust subnet (affects `trust proxy` and IP-based rate limits) | ≥ 2.0.8 |
| `tar` 6.2.1 | critical / high | parse DoS, path traversal, symlink poisoning (build / tooling path) | ≥ 7.5.21 |
| `sharp` 0.34.5 | high | libvips / libheif / librsvg CVEs; **user uploads go through sharp** | ≥ 0.35.5 |
| `body-parser` 1.20.8 | high | DoS via trailing bytes after a compressed body | ≥ 1.20.9 |
| `follow-redirects` 1.16.0 | high | credential headers can leak across redirects (axios) | ≥ 1.16.2 |
| `zod` 3.25.76 | high | memory exhaustion on oversized constrained collections | ≥ 4.6.6 (or a size cap before parsing) |
| `brace-expansion`, `qs`, `uuid`, `minimatch`, `glob` | high / moderate | DoS-class issues | see audit |

- **Fix:** upgrade sharp first (it handles untrusted uploads), then express / body-parser / proxy-addr and axios; use `pnpm.overrides` for transitive ones.
- **Files:** root `package.json`, `pnpm-lock.yaml`, the services' package files.

### Medium

**M1. Saved menus don't follow family changes until "Tạo lại tuần".**
- **Steps (PART B):** the member's weight changed 52 → 75 kg, then the member was removed and re-added. Each time the saved menus were byte-for-byte unchanged (same dishes, servings, rice). Only the owner's "Tạo lại tuần" (generate-days with replace) applied the new inputs.
- **How days are created:** days are generated **only by the app**. Opening Theo tuần posts `/api/menu/generate-days` for today and the later days of the shown week that have no menu; there is no server job.
- **Impact:**
  - Portions and "Cần mua tuần này" amounts stay at the old family size after someone joins or leaves.
  - By the same mechanism (not tested separately), an allergy added later is not removed from menus already saved.
  - A member's app never fills days: if no one opens Theo tuần, no menu exists.
- **Fix:** when the family health context changes (member set, allergies, targets), regenerate today's and future days automatically. At minimum, drop dishes that hit a new allergy and show a banner "Gia đình đã thay đổi — tạo lại thực đơn?". Consider a light server job, or generation on GET, so days exist without opening the screen.
- **Files:** `services/menu-service/src/services/family-context.ts`, `menu.service.ts` (generateDays), `apps/mobile/src/screens/menu/MenuScreen.tsx`.

**M2. Server geocoding fails for full Vietnamese addresses.**
- **Steps:** checkout without a pin, address "Chợ Bến Thành, Lê Lợi, Phường Bến Thành, Quận 1, TP. Hồ Chí Minh". The order is saved without coordinates. The same place without the street and ward is found.
- **Impact:** orders from typed addresses often have no map position, so the shipper sees the "chưa có vị trí" notice instead of a pin and route.
- **Fix:** retry with shorter forms (drop the leading parts / "Phường …"), try a structured query (street, city), or cache successful lookups. Keep the rate limit.
- **Files:** `services/shopping-list-service/src/services/geocode.service.ts`.

**M3. The e-mail OTP is stored in plain text and has no per-account attempt limit.**
- **Code:** `User.otpCode` holds the 6-digit code itself; the password-reset code, by contrast, is hashed. verify-otp is protected only by the gateway's 20 requests / min / IP limiter.
- **Impact:** a database read reveals live codes. An attacker rotating IPs can try many codes within the OTP lifetime.
- **Fix:** store an HMAC of the OTP (like `hashResetCode`), count failed attempts per account (e.g. invalidate after 5), and key the limiter by email + IP.
- **Files:** `services/auth-service/src/services/auth.service.ts`.

**M4. The auth rate limiter covers every non-GET under `/api/auth` per IP.**
- **Steps:** after registering 4 accounts and a few calls, PATCH `/me`, logout and refresh returned 429 for a minute (seen in the first QA run).
- **Impact:** a family or office behind one IP shares 20 requests per minute. A failed token refresh logs the user out, and editing Hồ sơ can block a family member's login.
- **Fix:** apply the strict limiter only to login, register, verify-otp, resend-otp and password reset, keyed by IP + email. Give refresh, logout and PATCH `/me` the per-user limiter.
- **Files:** `apps/gateway/src/middleware/rate-limit.ts`, `apps/gateway/src/app.ts`.

**M5. Under load, requests queue while the services sit idle (see PART C).**
- **Observed:** at 10 → 50 connections, successful responses took seconds (p50 0.8–9.8 s) while every container stayed below 8 % CPU. There were no 5xx, no Prisma pool errors and no upstream timeouts in the logs. The shipper list hit client timeouts (9.3 %), so the test stopped before 100 connections.
- **Likely cause:** queuing in front of the services: the Docker Desktop port forwarder on this Windows host, or the gateway proxy.
- **Fix / next step:** rerun from inside the compose network (e.g. a k6 container on the same network) to separate the host network path. If it persists, profile the gateway proxy (keep-alive agent, compression on proxied responses, `morgan`).
- **Files:** `apps/gateway/src/app.ts`.

### Low

- **L1. CORS reflects any origin.** `CORS_ORIGINS` is unset in `docker-compose.yml`, so the default is `*` and the gateway echoes `https://evil.example`. No `Access-Control-Allow-Credentials` and Bearer tokens keep the impact low. Set `CORS_ORIGINS` explicitly everywhere (prod already does). File: `docker-compose.yml`, `apps/gateway/src/app.ts`.
- **L2. `X-Powered-By: Express` leaks from the upstream services.** helmet only strips the gateway's own header. Fix with `app.disable("x-powered-by")` in each service, or remove it in the proxy's response hook.
- **L3. Kho quantity has no upper bound.** `quantity: 1e12` is accepted; the cart caps at 1 000 000. Add a max to the inventory item validator. File: `services/inventory-service/src/validators/items.validator.ts`.
- **L4. Deleting a recipe leaves its image row and file.** Found during cleanup (2 orphan `recipe_images` rows from QA, removed). Delete the image when the recipe is deleted. Files: recipe-service delete, admin-service `recipe-image.route.ts`.
- **L5. `Session` rows grow on every token refresh** (396 sessions for 6 real users). Prune expired sessions. File: `services/auth-service/src/services/auth.service.ts`.
- **L6. Family members see each other's e-mail addresses** in `GET /api/families/me`. That may be intended; if not, return display name and avatar only. File: family-service member view.
- **L7. On Sundays "Cần mua tuần này" covers only Sunday** (range is today → Sunday), so Sunday shopping for the coming week shows almost nothing. Consider "next 7 days" or including next week on Sundays. File: `services/menu-service/src/services/week-missing.ts`.
- **L8. Access tokens stay valid for up to 15 minutes after logout** (stateless JWT). Locking a shipper is enforced on shipper routes within the 30 s status cache, but other routes accept the token until it expires. Acceptable with a 15-minute TTL; document it, or add a token version check for locked accounts.
- **L9. The gateway logs full URLs** (`morgan combined`), including search terms typed by users. The log scan found no e-mails, phones, tokens or passwords in the last 3 hours of 10 services. Consider dropping query strings from access logs.

## PART A — functional notes

All 30 auth cases passed:
- **Tokens:** login, refresh rotation, reuse of a rotated token refused, at most one winner for parallel refreshes with one token, logout invalidates refresh, `alg:none` forged token refused, access token lifetime 15 min.
- **PATCH `/me`:** USER cannot set a phone; role and foreign avatar URLs are refused.
- **Passwords:** weak passwords refused at registration.

Family:
- QR join, revoke and expiry work; owner / member roles only; transfer and back; leave and rejoin.

Kho:
- Catalog match and image, Cộng thêm / Thêm riêng, unit mismatch 409.
- The `KHO_EXPIRED_GRACE_DAYS` effective value is 0: yesterday's expiry is hidden, today's is listed, no date always listed.

Đi chợ:
- **Cart:** kg in 0.1 steps (max 20), packs as whole numbers.
- **Orders:** COD checkout; Kho "Đang giao" rows created, removed on cancel, and turned into normal rows on delivery.
- **Shipper:** one active delivery (409 SHIPPER_BUSY), accept / deliver / fail.
- **Delivery photos:**
  - upload and replace work, including after delivery; refused on FAILED orders;
  - the image check refuses fake files (wrong magic bytes);
  - visible to the admin and the owning shipper only, never in customer views;
  - "Đã thay ảnh 1 lần" shown to the admin.
- **Money:** Chi tiêu counts the delivered order; admin Doanh thu equals the shipper's Tiền thu for the same day.

Notifications and admin:
- One notice row per order; dismissals stored; weekly missing answers.
- Admin catalog and recipe CRUD (inactive QA rows) with photo; daily deals admin-only with validation; users view without phone or password; families view without members or e-mails.

## PART B — menu correctness

- **QA family:** 2 members. Owner 35 y, 170 cm, 68 kg, moderately active; member 30 y, 158 cm, 52 kg, lightly active, allergic to hải sản.
- **Family targets used by the planner:** breakfast 1 020, lunch 1 633, dinner 1 429 kcal.
- **Generation:** as the app does it, for today (Sunday 29/11) and the next week, 8 days and 24 meals. No menu existed before the request.

| Day | Bữa sáng | Bữa trưa | Bữa tối |
|---|---|---|---|
| 29/11 | sang 102 % | man+rau 97 % + cơm | man+canh 101 % + cơm |
| 30/11 | mot_mon 104 % | man+khai_vi 97 % (foreign main, no rice) | man+canh 95 % + cơm |
| 01/12 | mot_mon 98 % | man+canh 96 % + cơm | man+canh 97 % + cơm |
| 02/12 | sang 110 % | man+rau 93 % + cơm | man+canh 94 % + cơm |
| 03/12 | sang 102 % | man+canh 102 % + cơm | man+canh 98 % + cơm |
| 04/12 | mot_mon 104 % | man+canh 95 % + cơm | man+rau+xao 99 % + cơm |
| 05/12 | mot_mon 98 % | man+rau+xao 97 % + cơm | man+canh 96 % + cơm |
| 06/12 | sang 110 % | man+canh 94 % + cơm | man+canh 101 % + cơm |

| Check | Result |
|---|---|
| kcal per meal vs family target | 93–110 % (all within 85–115 %) |
| Dishes per meal | 1–3 |
| Foreign main with Vietnamese canh / rice | 0 |
| Món mặn as a side | 0 |
| Một món with more than one light side | 0 |
| Vietnamese món mặn meal without rice (Gạo) | 0 |
| Variety windows (mains 7 d, canh/rau 3 d, breakfast 4 d) | 0 repeats |
| Weekly caps (one-plate ≤ 1/day ≤ 3/week, foreign ≤ 3/week) | 0 violations |
| Allergy exclusion (hải sản) | 0 dishes |

**Input changes:**

| Change | Saved menus changed by themselves? | Notes |
|---|---|---|
| Member weight 52 → 75 kg | no | applied only after regeneration |
| Member removed | no | portions stay for 2 people |
| Member added back | no | |
| Kho items added (expiring tomorrow) | no | Cần mua tuần này 16 → 14 items (Kho is read live) |
| Cooked today's main ("Đã ăn") | no | Kho deducted (FEFO); Cần mua tuần này updated |
| "Tạo lại tuần" (owner) | yes | member gets 403 |

The behaviour is consistent: menus are a saved plan, and only Kho-dependent views (Cần mua tuần này, Kho) update live. Not following family changes is the issue in M1.

**"Cần mua tuần này" vs an independent recomputation** (today → Sunday, by ingredient, minus Kho): 11 expected, 12 reported, 0 missing from the server list, 0 unexpected names. The extra reported line is a Kho product matched by catalog id rather than by name. No mismatch.

## PART C — load test (bounded)

- **Tool:** autocannon (temporary install), all scenarios at once with connections split between them, 40 s per step.
- **Excluded:** AI and photo-recognition endpoints.
- **Accounts:** 3 QA users, 1 shipper, 1 admin; each user has its own 600 / min budget, so most traffic hits the per-user limiter by design.

| Step | Scenario | Conn. | req/s | p50 ms | p97.5 ms | p99 ms | 200 | 429 | other / timeouts |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 | browse: catalog | 2 | 117 | 4 411 | 8 438 | 8 772 | 438 | 2 607 | 0.1 % |
| 10 | browse: Kho list | 2 | 97 | 4 637 | 10 728 | 10 949 | 427 | 2 095 | 0.3 % |
| 10 | browse: menus | 2 | 133 | 3 815 | 8 651 | 9 505 | 351 | 3 097 | 0.1 % |
| 10 | browse: notifications + badge | 2 | 124 | 4 219 | 7 977 | 8 042 | 410 | 2 808 | 0.2 % |
| 10 | checkout: cart + preview | 1 | 103 | 782 | 3 019 | 3 039 | 82 | 2 591 | 0 % |
| 10 | shipper: orders list | 1 | 15 | 9 825 | 25 125 | 25 412 | 393 | 0 | 2 % |
| 10 | admin: orders refresh | 2 | 60 | 8 951 | 18 466 | 18 608 | 586 | 986 | 0.7 % |
| 50 | browse: catalog | 10 | 125 | 1 974 | 13 853 | 14 219 | 496 | 2 743 | 0.6 % |
| 50 | browse: Kho list | 8 | 153 | 752 | 10 088 | 12 730 | 352 | 3 626 | 0.7 % |
| 50 | browse: menus | 8 | 98 | 1 933 | 15 093 | 15 419 | 397 | 2 163 | 1.5 % |
| 50 | browse: notifications + badge | 8 | 102 | 2 606 | 10 479 | 10 814 | 399 | 2 245 | 0.8 % |
| 50 | checkout: cart + preview | 5 | 188 | 287 | 4 000 | 4 840 | 94 | 4 743 | 1.5 % (62 × 409) |
| 50 | shipper: orders list | 5 | 15 | 5 831 | 25 187 | 27 665 | 381 | 0 | **9.3 %** |
| 50 | admin: orders refresh | 8 | 73 | 42 | 19 675 | 21 320 | 473 | 1 421 | 2.9 % |

- **Early stop:** after the 50-connection step, because shipper-list client timeouts exceeded 5 %.
- **429s:** 62–97 % of requests per scenario were rate-limited (expected per-user limit).
- **Container peaks:** family-service 7.6 % CPU / 102 MiB, shopping-list-service 3.7 %, notification-service 3.2 %, gateway 3.1 % / 149 MiB. Every other container stayed below 3.1 %.
- **Server side:** no Prisma pool errors, no 5xx, no 502 / 504 in the logs.
- **Sequential checkout during and after load:** 10 / 10 succeeded, 37–52 ms each.
- **Health:** all containers healthy afterwards.
- **First bottleneck:** requests wait before reaching the services. See M5; rerun from inside the compose network to confirm.

## PART D — security checklist

| Item | Result |
|---|---|
| IDOR: another family's Kho, expiry alerts, cart, orders, spending, menus by id, cook, order cancel | refused (403 / 404) |
| IDOR: another user's notification read / delete / preferences | refused, no effect |
| Another shipper: open my order, view / upload my delivery photo | 404 |
| Customer on shipper routes / admin photo route | 403 |
| Non-admin on 15 admin GET routes and 6 admin write routes | 403 / 404 |
| Internal routes through the gateway (11 variants incl. encoded / case) | 404 |
| Oversized upload (6 MB) | 413 |
| Fake image (wrong magic bytes), SVG | 400 |
| Path traversal in avatar / catalog / recipe / item photo routes | refused |
| HTML / script in names | stored as plain text; rendered as text (no HTML sink found) |
| Very long strings (10 000 chars), invalid numbers, unknown units | 400 |
| Kho quantity 1e12 | **accepted (L3)** |
| SQL-like payloads in search | no 5xx |
| Password policy at registration | weak password refused |
| Login brute force | 20 × 401 then 429 (per IP) |
| OTP brute force | IP limiter only, OTP stored in plain text **(M3)** |
| Refresh rotation / reuse / logout invalidation | pass |
| Locked shipper | API 403 within the 30 s cache; login refused |
| JWT secret length | 64 (≥ 32) |
| CORS | **reflects any origin in dev compose (L1)** |
| Security headers | nosniff, X-Frame-Options, HSTS, CSP, Referrer-Policy set; **X-Powered-By leaks (L2)** |
| Per-user rate limit 600 / min | 429 beyond the limit |
| Data exposure: shipper views (no family / buyer ids), admin users (no phone / hash), admin families (no members / e-mails) | pass |
| Family members see each other's e-mails | yes **(L6)** |
| Container logs, last 3 h, 10 services: e-mails / phones / JWT / Bearer / passwords | 0 / 0 / 0 / 0 / 0 |
| `.env` tracked in any commit | none |
| Private keys / API-key patterns in git history (6 patterns) | none |
| `.gitignore` covers `.env` and dumps | yes |
| `pnpm audit --prod` | **2 critical, 21 high (H2)** |
| Dockerfiles run as non-root `USER` | all |
| `/app/.env` inside running containers | none |
| `PURCHASE_SYNC_API_KEY`, `GEMINI_API_KEY`, `INTERNAL_API_KEY`: placeholder or a value seen in git history | no (all set, none match) |
| Host exposure | **22 containers published on 0.0.0.0 incl. databases (H1)** |
| ngrok / public routes | only the gateway is meant to be public; everything goes through its auth and rate limits. Service ports bypass it on the LAN (H1) |

## Cleanup proof

**QA rows deleted at the end of the final run:**

| Service | Rows |
|---|---:|
| shopping-list | 44 |
| menu | 62 |
| auth | 20 |
| inventory | 16 (rows and uploaded files) |
| notification | 14 |
| family | 8 |
| admin | 7 |
| nutrition | 4 |
| recipe-service orphan photos | 2 (afterwards) |

After cleanup, every service reported 0 QA rows.

**Real (non-QA) row counts, before → after:**

| Service | Tables (before → after) |
|---|---|
| auth | user 6 → 6, refreshToken 61 → 61, **session 396 → 397** |
| family | familyGroup 1 → 1, familyMember 4 → 4, familySettings 1 → 1 |
| inventory | foodItem 12 → 12, inventoryLog 12 → 12, purchaseApplication 12 → 12 |
| shopping-list | purchase 2 → 2, shoppingItem 12 → 12, shoppingList 4 → 4, purchaseHistory 12 → 12, deliveryPhotoLog 2 → 2 |
| menu | menu 10 → 10, menuItem 114 → 114, removedDish 3 → 3, familyHealthContext 1 → 1, aiSuggestion 1 → 1 |
| notification | notification 5 → 5, deviceToken 1 → 1, notificationPreference 4 → 4 |
| nutrition | nutritionProfile 3 → 3, userHealthCustom 3 → 3 |
| recipe | recipe 85 → 85 |
| admin | masterIngredient 140 → 140, auditLog 913 → 913, accountReport 8 → 8, recipe_images 1 → 1 |

The single difference (+1 auth session) is a real user's own token refresh during the run: the 4 sessions created in that hour all belong to one real account, none to a QA account. No real data was changed by QA.
