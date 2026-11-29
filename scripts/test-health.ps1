# Health of the whole stack through the gateway (the only published port: 127.0.0.1:4000). The gateway's
# /api/health asks every service over the compose network; service ports are not published on the host.
$ErrorActionPreference = "SilentlyContinue"
$BaseUrl = if ($env:BASE_URL) { $env:BASE_URL } else { "http://localhost:4000" }
$passed = 0
$total = 0
function Report([string]$Name, [bool]$Ok, [string]$Detail) {
    $script:total++
    if ($Ok) { Write-Host "PASS $Name" -ForegroundColor Green; $script:passed++ } else { Write-Host "FAIL $Name ($Detail)" -ForegroundColor Red }
}

$gateway = $null
try { $gateway = Invoke-WebRequest -Uri "$BaseUrl/health" -UseBasicParsing -TimeoutSec 5 } catch { }
Report "gateway" ($null -ne $gateway -and $gateway.Content -match '"status"\s*:\s*"OK"') "unreachable"

$aggregate = ""
try { $aggregate = (Invoke-WebRequest -Uri "$BaseUrl/api/health" -UseBasicParsing -TimeoutSec 15).Content } catch { if ($_.Exception.Response) { $aggregate = (New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } }
foreach ($service in "auth-service", "family-service", "inventory-service", "nutrition-service", "meal-diary-service", "recipe-service", "menu-service", "shopping-list-service", "payment-service", "notification-service", "admin-service") {
    Report $service ($aggregate -match """$service""\s*:\s*""UP""") "not UP"
}

Write-Host "`n$passed/$total Services Operational"
if ($passed -ne $total) { exit 1 }
