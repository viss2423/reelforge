<#
.SYNOPSIS
  Nightly backup of what cannot be regenerated: the ReelForge database, settings and the
  certificate authority phones trust. Rotated (14 nights by default).

.DESCRIPTION
  Run by the scheduled task "ReelForge-Backup" (install-autostart.ps1 -WithUpdater) at 03:30.
  - <data>\backups\reelforge-YYYYMMDD.sqlite: a consistent VACUUM INTO copy (safe while the
    server runs; projects, assets, devices, settings and jobs all live in this one file).
  - <data>\backups\config-YYYYMMDD.zip: certs\ (the CA, so phones stay trusted after a
    restore) and models\llm\default.json.
  - -MediaDest <dir>: also mirror the original media (robocopy original.*), e.g. to OneDrive or
    an external disk. Proxies, thumbnails, waveforms, models, binaries and exports are left
    out: they are regenerated or re-downloaded.

  Restore: stop the "ReelForge" task, copy a reelforge-*.sqlite over <data>\reelforge.sqlite
  (delete reelforge.sqlite-wal / -shm), unzip config-*.zip into <data>, start the task.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\backup.ps1 -MediaDest D:\ReelForgeMedia
#>
[CmdletBinding()]
param(
  [string]$DataDir = $(if ($env:REELFORGE_DATA) { $env:REELFORGE_DATA } else { Join-Path $env:USERPROFILE '.reelforge' }),
  [ValidateRange(1, 365)][int]$Keep = 14,
  [string]$MediaDest,
  [string]$NodePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Backups = Join-Path $DataDir 'backups'
$Logs = Join-Path $DataDir 'logs'
New-Item -ItemType Directory -Force -Path $Backups, $Logs | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd'

function Write-Log([string]$Step, [hashtable]$Data = @{}) {
  $entry = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o'); step = $Step }
  foreach ($k in $Data.Keys) { $entry[$k] = $Data[$k] }
  Add-Content -Path (Join-Path $Logs 'backup.log') -Value ($entry | ConvertTo-Json -Compress) -Encoding UTF8
}

try {
  if (-not $NodePath) { $NodePath = (Get-Command node.exe -ErrorAction Stop).Source }
  $db = Join-Path $DataDir 'reelforge.sqlite'
  if (Test-Path $db) {
    $out = Join-Path $Backups "reelforge-$stamp.sqlite"
    if (Test-Path $out) { Remove-Item -Force $out }
    $js = Join-Path $Backups 'vacuum-into.cjs'
    # a file, not -e: Windows PowerShell 5.1 mangles quotes in native arguments
    Set-Content -Path $js -Encoding ASCII -Value @'
const { DatabaseSync } = require('node:sqlite')
const d = new DatabaseSync(process.argv[2])
d.exec("VACUUM INTO '" + process.argv[3].replace(/'/g, "''") + "'")
d.close()
// A library of its own: after a restore, devices ask for all of it, not for "what changed".
const copy = new DatabaseSync(process.argv[3])
copy.exec("UPDATE settings SET value = json_quote(lower(hex(randomblob(6)))) WHERE key = 'library.id'")
copy.close()
'@
    & $NodePath $js $db $out
    if ($LASTEXITCODE -ne 0) { throw 'VACUUM INTO failed' }
    Write-Log 'db' @{ file = $out; bytes = (Get-Item $out).Length }
  }

  $items = @(
    (Join-Path $DataDir 'certs'),
    (Join-Path $DataDir 'models\llm\default.json')
  ) | Where-Object { Test-Path $_ }
  if ($items.Count -gt 0) {
    $zip = Join-Path $Backups "config-$stamp.zip"
    Compress-Archive -Path $items -DestinationPath $zip -Force
    Write-Log 'config' @{ file = $zip }
  }

  if ($MediaDest) {
    robocopy (Join-Path $DataDir 'media') $MediaDest 'original.*' /S /XO /R:1 /W:5 /NP /NFL /NDL | Out-Null
    # robocopy: 0-7 = success (files copied / nothing to do), 8+ = failure
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed with $LASTEXITCODE" }
    Write-Log 'media' @{ dest = $MediaDest }
  }

  foreach ($pattern in 'reelforge-*.sqlite', 'config-*.zip') {
    Get-ChildItem $Backups -Filter $pattern | Sort-Object Name -Descending |
      Select-Object -Skip $Keep | Remove-Item -Force
  }
} catch {
  Write-Log 'error' @{ error = "$_" }
  exit 1
}
