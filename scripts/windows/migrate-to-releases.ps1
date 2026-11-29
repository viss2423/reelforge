<#
.SYNOPSIS
  One-time move of a live ReelForge install from the development checkout to release folders
  (<data>\releases\<sha>, selected by the junction <data>\app), so self-updates and local
  `pnpm build` runs in the checkout can never break the running app again.

.DESCRIPTION
  1. Builds and smoke-tests the latest green commit of main (or -Sha) into
     <data>\releases\<sha> with update.ps1 -Prepare, and points <data>\app at it.
  2. Re-installs autostart (install-autostart.ps1) with the new launcher (runs <data>\app,
     instant restart on exit 75), -AtStartup (start at boot) and -WithUpdater (update/watchdog
     every 5 min, nightly backups). Needs an elevated PowerShell (firewall + S4U task).
  3. Backs up the database, then restarts the server: one short downtime (~3 s).
  Data (projects, media, models, certificates) stays where it is. Roll back with
  install-autostart.ps1 -RepoRoot <checkout> (and rmdir <data>\app).

  Run it by hand once; afterwards everything is automatic. -WhatIf prints the plan.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\migrate-to-releases.ps1
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$DataDir = $(if ($env:REELFORGE_DATA) { $env:REELFORGE_DATA } else { Join-Path $env:USERPROFILE '.reelforge' }),
  [ValidateRange(1, 65535)][int]$HttpPort = 8080,
  [ValidateRange(1, 65535)][int]$HttpsPort = 8443,
  [string]$Sha,
  [switch]$NoStartup,
  [string]$NtfyTopic
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

Write-Host "1/3  Build + smoke-test a release into $DataDir\releases" -ForegroundColor Cyan
if ($PSCmdlet.ShouldProcess("$DataDir\app", 'Build, smoke-test and link a release')) {
  $prep = @{ DataDir = $DataDir; HttpsPort = $HttpsPort; Prepare = $true }
  if ($Sha) { $prep.Sha = $Sha }
  & (Join-Path $here 'update.ps1') @prep
  if ($LASTEXITCODE -ne 0) { throw 'update.ps1 -Prepare failed: see <data>\logs\update.log' }
}

$app = Join-Path $DataDir 'app'
Write-Host '2/3  Re-install autostart from the release' -ForegroundColor Cyan
$install = @{ DataDir = $DataDir; HttpPort = $HttpPort; HttpsPort = $HttpsPort; RepoRoot = $app; WithUpdater = $true }
if (-not $NoStartup) { $install.AtStartup = $true }
if ($NtfyTopic) { $install.NtfyTopic = $NtfyTopic }
if ($WhatIfPreference) { $install.WhatIf = $true }
& (Join-Path $here 'install-autostart.ps1') @install

Write-Host '3/3  Restart into the release' -ForegroundColor Cyan
if ($PSCmdlet.ShouldProcess('ReelForge server', 'Back up the database and restart')) {
  & (Join-Path $here 'backup.ps1') -DataDir $DataDir
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  [Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
  $restarted = $false
  try {
    Invoke-RestMethod -Method Post -Uri "https://127.0.0.1:$HttpsPort/api/admin/restart" -TimeoutSec 5 | Out-Null
    $restarted = $true
  } catch {
    # an old server without the admin route: restart the task instead
    Stop-ScheduledTask -TaskName 'ReelForge' -ErrorAction SilentlyContinue
    Get-NetTCPConnection -LocalPort $HttpsPort -State Listen -ErrorAction SilentlyContinue |
      ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
    Start-ScheduledTask -TaskName 'ReelForge'
  }
  $deadline = (Get-Date).AddSeconds(90)
  $health = $null
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    try { $health = Invoke-RestMethod -Uri "https://127.0.0.1:$HttpsPort/api/health" -TimeoutSec 3 } catch { $health = $null }
    if ($health -and $health.PSObject.Properties['build']) { break }
  }
  if (-not $health) { throw 'the server did not come back within 90 s: check <data>\logs\server.log' }
  Write-Host "ReelForge now runs release $($health.build.sha) from $app (restart via $(if ($restarted) { 'admin route' } else { 'task' }))." -ForegroundColor Green
}
