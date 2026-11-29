# Rotates the password of the "postgres" user in every SmartKitchen PostgreSQL container to POSTGRES_PASSWORD from
# the root .env (docs/ops/rotate-db-passwords.md). The password is never printed and never appears on a command line:
# it is only in this process's environment, forwarded with `docker compose exec -e NEW_PG_PASSWORD` (name only) and
# read inside the container by psql's \getenv.
#
#   .\scripts\ops\rotate-db-passwords.ps1 -Check   # validate .env and reach every database, change nothing
#   .\scripts\ops\rotate-db-passwords.ps1          # rotate, verify, then tell you to recreate the services
param([switch]$Check)
$ErrorActionPreference = "Stop"

# Native commands (docker / psql) report through $LASTEXITCODE only. Some failures are EXPECTED (the old default
# password must be refused), and Windows PowerShell 5.1 turns a native command's stderr into a terminating
# NativeCommandError under "Stop" when it is redirected; pwsh 7.3+ may also throw on a non-zero exit code when
# $PSNativeCommandUseErrorActionPreference is on. Invoke-Native runs one call with both relaxed, discards all output
# and returns the exit code, so the caller decides. Nothing secret is passed as an argument (values travel only as
# environment variables forwarded by name).
function Invoke-Native {
    # -InputText is piped into the command; the scriptblock passes it on with `$input | docker ...` (stdin of docker).
    param([Parameter(Mandatory)][scriptblock]$Command, [string]$InputText = $null)
    $previousPreference = $ErrorActionPreference
    $previousNative = Get-Variable -Name PSNativeCommandUseErrorActionPreference -Scope Global -ValueOnly -ErrorAction SilentlyContinue
    try {
        $ErrorActionPreference = "Continue"
        if ($null -ne $previousNative) { $global:PSNativeCommandUseErrorActionPreference = $false }
        if ($null -ne $InputText -and $InputText -ne "") { $InputText | & $Command 2>&1 | Out-Null }
        else { & $Command 2>&1 | Out-Null }
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
        if ($null -ne $previousNative) { $global:PSNativeCommandUseErrorActionPreference = $previousNative }
    }
}

$Project = "smartkitchen"
$Databases = [ordered]@{
    "auth-db" = "auth_db"; "family-db" = "family_db"; "inventory-db" = "inventory_db"; "nutrition-db" = "nutrition_db"
    "meal-diary-db" = "meal_diary_db"; "recipe-db" = "recipe_db"; "menu-db" = "menu_db"; "shopping-list-db" = "shopping_list_db"
    "payment-db" = "payment_db"; "notification-db" = "notification_db"; "admin-db" = "admin_db"
}
Set-Location (Join-Path $PSScriptRoot "..\..")

function Read-EnvPassword {
    if (-not (Test-Path ".env")) { throw "No .env in the repository root." }
    foreach ($line in Get-Content ".env") {
        if ($line -match '^\s*(export\s+)?POSTGRES_PASSWORD\s*=(.*)$') {
            $value = $Matches[2].Trim()
            if ($value -match '^"(.*)"$' -or $value -match "^'(.*)'$") { $value = $Matches[1] }
            return $value
        }
    }
    return ""
}

$password = Read-EnvPassword
if (-not $password) { Write-Error "POSTGRES_PASSWORD is not set in .env. Generate one: openssl rand -hex 24"; exit 1 }
if ($password -eq "postgres" -or $password -like "replace-*") { Write-Error "POSTGRES_PASSWORD is still a default / placeholder."; exit 1 }
if ($password.Length -lt 24) { Write-Error "POSTGRES_PASSWORD must be at least 24 characters (openssl rand -hex 24 gives 48)."; exit 1 }
if ($password -notmatch '^[A-Za-z0-9._~-]+$') { Write-Error "POSTGRES_PASSWORD may only contain letters, digits and . _ ~ - (it is embedded in DATABASE_URL)."; exit 1 }

$failures = 0
try {
    $env:NEW_PG_PASSWORD = $password
    foreach ($service in $Databases.Keys) {
        $database = $Databases[$service]
        $ready = Invoke-Native { docker compose -p $Project exec -T $service pg_isready -U postgres -d $database }
        if ($ready -ne 0) { Write-Host "FAIL ${service}: not running / not ready" -ForegroundColor Red; $failures++; continue }
        if ($Check) { Write-Host "OK   ${service}: reachable" -ForegroundColor Green; continue }

        # ALTER USER through the local socket (trusted inside the container); the value comes from the environment.
        $sql = "\getenv pw NEW_PG_PASSWORD`nALTER USER postgres WITH PASSWORD :'pw';`n"
        $altered = Invoke-Native -InputText $sql { $input | docker compose -p $Project exec -T -e NEW_PG_PASSWORD $service psql -v ON_ERROR_STOP=1 -q -U postgres -d $database }
        if ($altered -ne 0) { Write-Host "FAIL ${service}: ALTER USER failed" -ForegroundColor Red; $failures++; continue }

        # Verify over the network name (password authentication, not the trusted loopback): new works, old default fails.
        $env:PGPASSWORD = $password
        $newWorks = (Invoke-Native { docker compose -p $Project exec -T -e PGPASSWORD $service psql -h $service -U postgres -d $database -tAc "select 1" }) -eq 0
        $env:PGPASSWORD = "postgres"
        # Expected to FAIL (non-zero exit, error text on stderr): that is the success case here.
        $oldWorks = (Invoke-Native { docker compose -p $Project exec -T -e PGPASSWORD $service psql -h $service -U postgres -d $database -tAc "select 1" }) -eq 0
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
        if (-not $newWorks) { Write-Host "FAIL ${service}: login with the new password failed" -ForegroundColor Red; $failures++ }
        elseif ($oldWorks) { Write-Host "FAIL ${service}: the old default password still works" -ForegroundColor Red; $failures++ }
        else { Write-Host "OK   ${service}: new password works, old default refused" -ForegroundColor Green }
    }
} finally {
    Remove-Item Env:NEW_PG_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    $password = $null
}

if ($failures -gt 0) { Write-Host "`n$failures database(s) failed. Fix them and run the script again (it is safe to repeat)." -ForegroundColor Red; exit 1 }
if ($Check) { Write-Host "`nCheck passed. Run without -Check to rotate."; exit 0 }
Write-Host @"

All databases now use the new password. Recreate the stack so every service gets the new DATABASE_URL
(volumes and data are kept; never use ``down -v``):

  docker compose -p smartkitchen up -d

Then check: docker compose -p smartkitchen ps   (every container "healthy")
"@
