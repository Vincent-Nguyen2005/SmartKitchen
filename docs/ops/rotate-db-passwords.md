# Rotate the PostgreSQL passwords

All 11 SmartKitchen databases used the default password `postgres`, and their ports were published on the host (QA report 2026-11, finding H1). The ports are now closed: only the gateway is published, on `127.0.0.1:4000`. The compose files read the database password from `.env`:

| Variable | Used by |
|---|---|
| `POSTGRES_PASSWORD` | every `*-db` container (`POSTGRES_PASSWORD`) and every service's `DATABASE_URL` (`postgresql://postgres:${POSTGRES_PASSWORD}@<db>:5432/<name>`) in `docker-compose.yml` and `docker-compose.prod.yml` |

**Why one shared password:**
- It is the same model `docker-compose.prod.yml` already uses, so there is one variable and one rotation.
- The databases are no longer reachable from outside the compose network, which removes the main risk.
- Separate passwords per database would mean 11 secrets and 11 URLs to keep in sync. They can be added later by giving each `*-db` its own variable.

A database keeps the password it had when its volume was created. Changing `.env` alone does **not** change it; the rotation script does.

## Steps (Huy)

Run the commands from **PowerShell**: Windows PowerShell 5.1 or pwsh 7, opened in the repository root. `.ps1` scripts don't run from `cmd.exe`. If the execution policy blocks the script, run it as `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\ops\rotate-db-passwords.ps1 -Check`. On Linux / macOS / Git Bash, use the `.sh` version.

Allow about 5 minutes. Data and volumes are kept. Never use `docker compose down -v`.

1. **Create the password yourself** (hex only; it goes into the URLs):

   ```powershell
   -join (1..48 | % { [char]((48..57)+(97..102) | Get-Random) })
   ```

   or `openssl rand -hex 24`. Put it in the root `.env`, which is git-ignored:

   ```
   POSTGRES_PASSWORD=<the value>
   ```

   Don't paste it anywhere else, and don't commit `.env`.

2. **Check** that the stack is running and the value is valid. Nothing is changed:

   ```powershell
   .\scripts\ops\rotate-db-passwords.ps1 -Check
   ```

   or `bash scripts/ops/rotate-db-passwords.sh --check`. You should see `OK <db>: reachable` 11 times.

3. **Rotate:**

   ```powershell
   .\scripts\ops\rotate-db-passwords.ps1
   ```

   For each database it runs `ALTER USER postgres` inside the container. The password is passed by environment variable name only, so it never appears on a command line or in output. It then confirms that the new password logs in over the network and that `postgres` no longer does: `OK <db>: new password works, old default refused`. The script is safe to run again.

4. **Recreate the services** so they use the new `DATABASE_URL`:

   ```powershell
   docker compose -p smartkitchen up -d
   docker compose -p smartkitchen ps        # every container "healthy"
   node scripts/check-infra.mjs
   ```

5. Open the app through ngrok and sign in once to confirm.

**Self-hosted stack** (`docker-compose.prod.yml`): run the same steps with `$env:COMPOSE_FILE = "docker-compose.prod.yml"` (bash: `export COMPOSE_FILE=docker-compose.prod.yml`). The script then uses that file's services.

**Expected errors are handled.** psql prints an authentication error when the script checks that the old default password is refused; that is the success case. The script treats every docker / psql call by its exit code only, so PowerShell never stops on such stderr output (this broke the first version on Windows PowerShell 5.1).

**If a service is unhealthy after step 4:** run step 3 again. A database that was not ready the first time still has the old password. Then run step 4 again.

**Until `POSTGRES_PASSWORD` is set,** `docker compose up` refuses to start and says which variable is missing. That is on purpose: there is no default password any more.

## Ports after this change

| Before | After |
|---|---|
| Postgres `5401`–`5411` on `0.0.0.0` | not published (compose network only) |
| Services `4001`–`4010` on `0.0.0.0`, `4011` on `127.0.0.1` | not published |
| Gateway `4000` on `0.0.0.0` | `127.0.0.1:4000` (ngrok / cloudflared forward it) |

Reaching things now:
- **The app:** `http://localhost:4000` or the ngrok URL.
- **A database shell:**

  ```
  docker compose -p smartkitchen exec <name>-db psql -U postgres -d <name>_db
  ```

- **One service directly:**

  ```
  docker compose -p smartkitchen exec <service> wget -qO- http://127.0.0.1:<port>/health
  ```

- **Data fixes and the QA scripts** already use `docker compose exec`.
- **A phone on the same Wi-Fi** can no longer use `http://<PC-IP>:4000`. Use the ngrok URL, or temporarily publish the gateway on your LAN with a local, uncommitted override file.
