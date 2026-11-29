<#
  SmartKitchen: back up the local stack (Windows, Docker Desktop, compose project "smartkitchen") for the Azure move.
  PowerShell 5.1 compatible. Reads only; it never stops or changes the running stack.

    powershell -ExecutionPolicy Bypass -File scripts\deploy\backup-pc.ps1
    powershell -ExecutionPolicy Bypass -File scripts\deploy\backup-pc.ps1 -OutDir D:\backups

  Writes a timestamped folder OUTSIDE the repo (default %USERPROFILE%\smartkitchen-backups\<yyyyMMdd-HHmmss>):
    <db>.dump            pg_dump -Fc of each of the 11 databases
    inventory-uploads.tar.gz, admin-uploads.tar.gz   uploaded photos (avatars, Kho, delivery, ingredient and dish
                         images); the map tile cache is NOT included
    counts.txt           "<db> <table> <rows>" for every table (counts only), used by restore-server.sh --verify
  Prints counts and sizes only: no data, no e-mail, no secret.
  Dumps are written inside each container and copied out with docker cp (PowerShell 5.1 would corrupt binary output
  piped through it).
#>
param(
  [string]$OutDir = (Join-Path $env:USERPROFILE "smartkitchen-backups"),
  [string]$Project = "smartkitchen"
)
$ErrorActionPreference = "Stop"

$Databases = @(
  @{ Service = "auth-db"; Db = "auth_db" },
  @{ Service = "family-db"; Db = "family_db" },
  @{ Service = "inventory-db"; Db = "inventory_db" },
  @{ Service = "nutrition-db"; Db = "nutrition_db" },
  @{ Service = "meal-diary-db"; Db = "meal_diary_db" },
  @{ Service = "recipe-db"; Db = "recipe_db" },
  @{ Service = "menu-db"; Db = "menu_db" },
  @{ Service = "shopping-list-db"; Db = "shopping_list_db" },
  @{ Service = "payment-db"; Db = "payment_db" },
  @{ Service = "notification-db"; Db = "notification_db" },
  @{ Service = "admin-db"; Db = "admin_db" }
)
$UploadVolumes = @("inventory-uploads", "admin-uploads")

function Get-ServiceContainer([string]$Service) {
  $id = (docker ps --filter "label=com.docker.compose.project=$Project" --filter "label=com.docker.compose.service=$Service" -q | Select-Object -First 1)
  if (-not $id) { throw "Container for '$Service' is not running (start the local stack first)." }
  return $id.Trim()
}

function Format-Size([long]$Bytes) {
  if ($Bytes -ge 1MB) { return ("{0:N1} MB" -f ($Bytes / 1MB)) }
  return ("{0:N0} KB" -f [math]::Max(1, $Bytes / 1KB))
}

$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$full = [System.IO.Path]::GetFullPath($OutDir)
if ($full.StartsWith($repo, [System.StringComparison]::OrdinalIgnoreCase)) { throw "OutDir must be outside the repository ($repo)." }
$target = Join-Path $full (Get-Date -Format "yyyyMMdd-HHmmss")
New-Item -ItemType Directory -Force -Path $target | Out-Null
Write-Host "Backup folder: $target"

$countsFile = Join-Path $target "counts.txt"
$countLines = New-Object System.Collections.Generic.List[string]
$tableQuery = "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"

foreach ($entry in $Databases) {
  $container = Get-ServiceContainer $entry.Service
  $db = $entry.Db
  $tmp = "/tmp/$db.dump"
  docker exec $container pg_dump -U postgres -Fc -d $db -f $tmp
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed for $db" }
  docker cp "${container}:$tmp" (Join-Path $target "$db.dump") | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "docker cp failed for $db" }
  docker exec $container rm -f $tmp | Out-Null

  $rows = 0
  $tables = @(docker exec $container psql -U postgres -d $db -At -c $tableQuery | Where-Object { $_ -ne "" })
  foreach ($table in $tables) {
    # The query goes in on stdin: PowerShell 5.1 strips the double quotes of "Table" from native arguments.
    $output = @("SELECT count(*) FROM `"$table`";" | docker exec -i $container psql -U postgres -d $db -At)
    if ($LASTEXITCODE -ne 0 -or $output.Count -lt 1) { throw "Counting $db.$table failed" }
    $count = "$($output[0])".Trim()
    $countLines.Add("$db $table $count")
    $rows += [long]$count
  }
  $size = (Get-Item (Join-Path $target "$db.dump")).Length
  Write-Host ("  {0,-18} {1,3} tables {2,8} rows  {3}" -f $db, $tables.Count, $rows, (Format-Size $size))
}
# LF line endings and no BOM, for restore-server.sh on Linux.
[System.IO.File]::WriteAllText($countsFile, (($countLines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))

foreach ($volume in $UploadVolumes) {
  $name = "${Project}_$volume"
  docker volume inspect $name | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Volume $name not found." }
  docker run --rm -v "${name}:/data:ro" -v "${target}:/backup" alpine:3.20 tar -czf "/backup/$volume.tar.gz" -C /data .
  if ($LASTEXITCODE -ne 0) { throw "Archiving $name failed." }
  $files = (docker run --rm -v "${name}:/data:ro" alpine:3.20 sh -c "find /data -type f | wc -l").Trim()
  $size = (Get-Item (Join-Path $target "$volume.tar.gz")).Length
  Write-Host ("  {0,-18} {1,8} files {2}" -f $volume, $files, (Format-Size $size))
}

$total = (Get-ChildItem $target | Measure-Object -Property Length -Sum).Sum
Write-Host ("Done: {0} files, {1} total." -f (Get-ChildItem $target).Count, (Format-Size $total))
Write-Host "Copy to the server (see docs/deploy/azure.md, step 7):"
Write-Host ("  scp -r `"{0}`" azureuser@<HOST>:~/smartkitchen-restore/" -f $target)
