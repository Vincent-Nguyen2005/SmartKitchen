# QA scripts

Repeatable end-to-end QA against the **local** stack (compose project `smartkitchen`, gateway `http://localhost:4000`). The scripts create their own QA data and delete it at the end. Real users' data is never read for content: only counted, before and after.

| File | What it does |
|---|---|
| `run.mjs` | Full run: QA accounts → PART A (functional) → PART B (menus) → PART C (load) → PART D (security) → cleanup with a before / after count proof. Writes `out/results-<run>.json` (git-ignored; cases, notes, tables, counts; no personal data). |
| `lib.mjs` | Gateway client (refuses non-localhost URLs), case recording, small in-container scripts (`docker compose exec`). |
| `setup.mjs` | QA accounts through the real register / verify-otp API (see "OTP" below), QA admin, QA shippers via the admin API. |
| `partA.mjs` … `partD.mjs` | The four parts. |
| `load-runner.cjs` | PART C's load generator (no dependencies; each request timed with hrtime). Runs in-process from the host and, unchanged, in a container on the compose network. |
| `cleanup.mjs` | Finds QA data by its markers and deletes it in every service; also usable alone. |

## Run

```sh
node scripts/qa/run.mjs                     # full run

QA_PARTS=A,D node scripts/qa/run.mjs        # only some parts
QA_KEEP=1 node scripts/qa/run.mjs           # keep the QA data for debugging, then:
APPLY=1 QA_SINCE=<run start ISO> node scripts/qa/cleanup.mjs
node scripts/qa/cleanup.mjs                 # dry run: QA rows and real row counts per service

# Load only, from the host AND from inside the compose network (a short-lived node:20-alpine container on
# smartkitchen_default hitting http://gateway:4000 directly), short steps, no order burst (~4.5 min: 4 x 20 s load,
# 61 s pauses so every step starts with fresh per-user rate-limit windows):
QA_PARTS=C QA_LOAD_TARGETS=host,network QA_LOAD_STEPS=10,50 LOAD_STEP_SECONDS=20 QA_LOAD_ORDERS=0 node scripts/qa/run.mjs
```

Load rows: `p50 / p95 / p99` over every answer, `servedP50 / servedP95` without 429s (the latency of requests the services
handled), `errorPct` (5xx, network errors, timeouts: the stop condition), `limitedPct` (429), `other4xxPct` (business
answers such as 409 CART_EMPTY for the empty QA cart). The earlier autocannon-based figures (2026-11 report) are not
comparable: its latency histogram did not match its own throughput, and a synchronous `docker stats` sampler stalled the
host process every few seconds.

A full run takes about 12 minutes; most of it is waiting for rate-limit windows and the bounded load steps.

## QA data and safety

- **Markers.** Accounts are `qa-<role>-<run>@example.test` (a reserved domain) with display names starting "QA ". Families, Kho rows, recipes and catalog products also use "QA " names. QA recipes and catalog products are created **inactive**, so they never reach real users' menus or Đi chợ.
- **Secrets.** Passwords are random and kept in memory only. Tokens, e-mails, phones and ids are never printed or written to `out/`. Container scripts receive ids through environment variables and print counts only.
- **OTP.** Registration sends a real OTP e-mail through the configured SMTP account. For a reserved domain it bounces back to that mailbox: 4 messages per run. The script then reads the QA account's own OTP from the auth database (QA rows only) and verifies it through the API.
- **QA admin.** A QA account is promoted to `ADMIN` in the auth database (QA rows only). QA shippers are then created through the admin API like real ones.
- **Cleanup.** At the end every QA row is deleted in every service (accounts, sessions, families, QR tokens, Kho rows and logs, carts, orders, delivery-photo logs, menus, family context, notifications, dismissals, nutrition profiles, uploaded avatar / delivery / recipe photos). The run then compares real-row counts before and after.
- **Concurrent users.** A real user using the app during the run can change a count, for example one more auth `Session` after a token refresh. Such differences are listed in the results.
- **Never.** No AI / Gemini or photo-recognition endpoint is called. Nothing goes through the ngrok domain. No `docker compose down`.
