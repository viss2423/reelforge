<#
.SYNOPSIS
  ReelForge self-updater and watchdog: deploys new commits of main (only after CI passed) into
  a release folder, smoke-tests them, switches over when nothing is running and rolls back
  automatically when the new version does not come up healthy.

.DESCRIPTION
  Run every 5 minutes by the scheduled task "ReelForge-Update" (install-autostart.ps1
  -WithUpdater) and on demand from Settings -> "Check for updates now" (-Now).

  Each run:
   0. Watchdog: GET /api/health. Three failed runs in a row -> the process listening on the
      HTTPS port is killed (the launcher restarts it) or the "ReelForge" task is started.
   1. Poll: latest commit of <Branch> through the public GitHub API (no token needed).
      Stops when it is the deployed commit or listed in releases\bad.txt.
   2. CI gate: every check run of that commit completed with success/skipped/neutral. If they
      still run or one failed, the newest commit of <Branch> that did pass is taken, when it is
      newer than the deployed one: merges in quick succession must not hold each other up.
   3. Build out of place: releases\repo.git (bare cache) -> worktree releases\<sha>,
      pnpm install --frozen-lockfile (packages in releases\packages-<lockfile>, shared by
      the releases with that lockfile), web build; the hashed assets of the builds before are
      linked in so open tabs can still lazy-load their chunks (web-files.mjs). Each step leaves
      a mark (.checked-out, .installed, .web-built): a run that was cut off is continued.
   4. Wait for idle (GET /api/admin/status): deferred while jobs or uploads run; after 6 h of
      deferral it goes ahead between 03:00 and 05:00.
   5. Smoke test on spare ports with a throw-away data dir holding a copy of the database
      (this runs the migrations): /api/health reports the new commit, / and /api/projects work.
      Then the question of 4 again.
   6. Back up the database (VACUUM INTO backups\pre-<sha>.sqlite).
   7. Switch the junction <data>\app -> releases\<sha> and POST /api/admin/restart. The running
      version starts the new one next to itself and answers until that is ready
      (apps/server/src/keeper.ts); one from before the keeper exits with 75 and the launcher
      starts the new release.
   8. Verify /api/health reports the new commit within 5 min of the last sign of progress, else
      roll back: junction back, the commit added to bad.txt and, unless the old version still
      answers (or does again: the keeper brings it back within seconds, with the database), the
      new one ended and the database restored when its schema changed.
   9. AI model: `setup.mjs --llm-only` in the new release, so a changed default model (or
      llama.cpp pin) is downloaded; a model chosen with --llm-model is kept.
  10. Log (logs\update.log, one JSON object per line), state (releases\state.json, shown in
      Settings), optional ntfy notification.
  11. With the lock free again, keep 3 releases and 14 backups: a minute of every run at most
      (tidy.mjs), and only while nobody uses the app.

  Nothing here needs administrator rights. It never touches the development checkout.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\update.ps1 -Now

.EXAMPLE
  # Build + smoke-test a given commit and point <data>\app at it without restarting
  # (used by migrate-to-releases.ps1):
  .\update.ps1 -Prepare -Sha 0123abcd...
#>
[CmdletBinding()]
param(
  [string]$DataDir = $(if ($env:REELFORGE_DATA) { $env:REELFORGE_DATA } else { Join-Path $env:USERPROFILE '.reelforge' }),
  [string]$Repo = 'viss2423/reelforge',
  # (Another address only in tests.)
  [string]$GitHubApi = 'https://api.github.com',
  [string]$Branch = 'main',
  [ValidateRange(1, 65535)][int]$HttpsPort = 8443,
  [ValidateRange(1, 65535)][int]$SmokeHttpsPort = 38443,
  [ValidateRange(1, 65535)][int]$SmokeHttpPort = 38080,
  [string]$NodePath,
  [string]$NtfyTopic = $env:REELFORGE_NTFY_TOPIC,
  # Run now regardless of the Settings toggle (Check for updates now).
  [switch]$Now,
  # Only the watchdog part.
  [switch]$Watchdog,
  # Build + smoke-test -Sha (default: latest green commit) and switch the junction, no restart.
  [switch]$Prepare,
  [string]$Sha,
  [switch]$SkipCi
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Releases = Join-Path $DataDir 'releases'
$Backups = Join-Path $DataDir 'backups'
$Logs = Join-Path $DataDir 'logs'
$AppLink = Join-Path $DataDir 'app'
$StateFile = Join-Path $Releases 'state.json'
$BadFile = Join-Path $Releases 'bad.txt'
$LockFile = Join-Path $Releases 'update.lock'
$Db = Join-Path $DataDir 'reelforge.sqlite'
$KeepReleases = 3
$KeepBackups = 14
New-Item -ItemType Directory -Force -Path $Releases, $Backups, $Logs | Out-Null

# A look takes seconds of the processor. Below normal, as the task scheduler starts this, it once
# took minutes beside other work. The long steps choose for themselves (Set-Priority).
try { [Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'Normal' } catch { }

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Helpers = @'
using System;
using System.Net;
using System.Net.Security;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
public static class RfUpdater {
  // Loopback HTTPS with the server's own CA: accept its certificate for 127.0.0.1 only.
  public static void TrustLoopback() {
    ServicePointManager.ServerCertificateValidationCallback = delegate (object s, X509Certificate c, X509Chain ch, SslPolicyErrors e) {
      var r = s as HttpWebRequest;
      return e == SslPolicyErrors.None || (r != null && r.RequestUri.IsLoopback);
    };
  }
  [DllImport("ntdll.dll")] static extern int NtSetInformationProcess(IntPtr h, int what, ref int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  // 33: disk (1 low, 2 normal), 39: memory (2 low, 5 normal)
  public static void Disk(bool low) {
    int disk = low ? 1 : 2, memory = low ? 2 : 5;
    NtSetInformationProcess(GetCurrentProcess(), 33, ref disk, 4);
    NtSetInformationProcess(GetCurrentProcess(), 39, ref memory, 4);
  }
}
'@
# Compiled once and kept: the compiler would be most of what a look costs. (The name says of what
# it is made; a file that cannot be written or read only means compiling again.)
if (-not ([System.Management.Automation.PSTypeName]'RfUpdater').Type) {
  $sum = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($Helpers))
  $dll = Join-Path $Releases ('updater-' + [BitConverter]::ToString($sum, 0, 6).Replace('-', '').ToLower() + '.dll')
  try {
    if (-not (Test-Path $dll)) {
      $new = "$dll.$PID"
      Add-Type $Helpers -OutputAssembly $new -OutputType Library
      Move-Item $new $dll
    }
    Add-Type -Path $dll
  } catch { Add-Type $Helpers }
}
[RfUpdater]::TrustLoopback()

# True while the app works, or was used in the last minutes. (Versions before `seen` only say the first.)
function Test-InUse($Status) {
  if (-not $Status) { return $false }
  if (-not $Status.idle) { return $true }
  $seen = if ($Status.PSObject.Properties['seen']) { $Status.seen } else { $null }
  return $null -ne $seen -and [double]$seen -lt 600
}

# Before each long step, for this and the programs it starts from here on. The task scheduler gives
# them a low disk priority: next to other work, taking away an old release then went at 110 file
# operations a second instead of 1700. While somebody uses the app, disk and processor are theirs.
function Set-Priority {
  $status = try { Invoke-Local GET '/api/admin/status' } catch { $null }
  $low = Test-InUse $status
  try {
    [RfUpdater]::Disk($low)
    [Diagnostics.Process]::GetCurrentProcess().PriorityClass = $(if ($low) { 'BelowNormal' } else { 'Normal' })
  } catch { }
}

function Write-Log([string]$Step, [hashtable]$Data = @{}) {
  $entry = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o'); step = $Step }
  foreach ($k in $Data.Keys) { $entry[$k] = $Data[$k] }
  $line = $entry | ConvertTo-Json -Compress -Depth 5
  Add-Content -Path (Join-Path $Logs 'update.log') -Value $line -Encoding UTF8
  Write-Verbose $line
}

function Get-State {
  if (Test-Path $StateFile) {
    try { return Get-Content $StateFile -Raw | ConvertFrom-Json } catch { }
  }
  return [pscustomobject]@{}
}

function Save-State([hashtable]$Patch) {
  $state = Get-State
  $h = [ordered]@{}
  foreach ($p in $state.PSObject.Properties) { $h[$p.Name] = $p.Value }
  foreach ($k in $Patch.Keys) { $h[$k] = $Patch[$k] }
  $h['lastCheckAt'] = (Get-Date).ToUniversalTime().ToString('o')
  ($h | ConvertTo-Json -Depth 5) | Set-Content -Path $StateFile -Encoding UTF8
}

function Send-Notice([string]$Message) {
  if (-not $NtfyTopic) { return }
  try {
    Invoke-RestMethod -Method Post -Uri "https://ntfy.sh/$NtfyTopic" -Body $Message -TimeoutSec 10 | Out-Null
  } catch { Write-Log 'notify-failed' @{ error = "$_" } }
}

function Invoke-Local([string]$Method, [string]$Path, [int]$Port = $HttpsPort, $Body = $null, [int]$TimeoutSec = 5) {
  $req = @{ Method = $Method; Uri = "https://127.0.0.1:$Port$Path"; TimeoutSec = $TimeoutSec; UseBasicParsing = $true }
  if ($null -ne $Body) { $req.Body = ($Body | ConvertTo-Json -Compress); $req.ContentType = 'application/json' }
  return Invoke-RestMethod @req
}

function Get-Health([int]$Port = $HttpsPort) {
  try { return Invoke-Local GET '/api/health' $Port } catch { return $null }
}

function Find-Node {
  if ($NodePath) { return $NodePath }
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { throw 'node.exe not found on PATH (pass -NodePath)' }
  return $cmd.Source
}

function Invoke-Checked([string]$Exe, [string[]]$Arguments, [string]$Cwd) {
  Push-Location $Cwd
  try {
    # Windows PowerShell 5.1 turns each stderr line of a native command into an error record
    # under 'Stop' ("Cloning into bare repository..." aborted every deploy); the exit code
    # is what tells success here.
    $ErrorActionPreference = 'Continue'
    & $Exe @Arguments 2>&1 | ForEach-Object { Write-Verbose "$_" }
    if ($LASTEXITCODE -ne 0) { throw "$Exe $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
  } finally { Pop-Location }
}

# VACUUM INTO through Node's built-in SQLite: a consistent copy while the server runs (WAL).
$CopyDbJs = @'
const { DatabaseSync } = require('node:sqlite')
const d = new DatabaseSync(process.argv[2])
d.exec("VACUUM INTO '" + process.argv[3].replace(/'/g, "''") + "'")
d.close()
'@
# The applied migrations (src/db/migrations.ts keeps them in the migrations table): all of them, one
# with a lower number may come later.
$SchemaJs = @'
const { DatabaseSync } = require('node:sqlite')
const d = new DatabaseSync(process.argv[2], { readOnly: true })
try { console.log(d.prepare('SELECT version FROM migrations ORDER BY version').all().map((r) => r.version).join(',') || 0) } catch { console.log(0) }
d.close()
'@

# Ends the server and puts the database back before the next one can open it: that starts within
# seconds, and waits for this lock (src/lock.ts). First in line, or a busy computer lets it overtake.
$RestoreJs = @'
const { copyFileSync, renameSync, rmSync } = require('node:fs')
const { DatabaseSync } = require('node:sqlite')
const os = require('node:os')
const [, , pid, backup, file, lock] = process.argv
try { os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL) } catch {}
copyFileSync(backup, file + '.back')
const d = new DatabaseSync(lock)
d.exec('PRAGMA busy_timeout = 20000')
if (Number(pid)) try { process.kill(Number(pid), 'SIGKILL') } catch {}
d.exec('BEGIN EXCLUSIVE')
const put = (tries) => {
  try {
    for (const f of ['-wal', '-shm']) rmSync(file + f, { force: true })
    renameSync(file + '.back', file)
  } catch (err) {
    // The process that just ended may hold the file for a moment.
    if (!tries) throw err
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250)
    put(tries - 1)
  }
}
put(20)
d.close()
'@

function Restore-Database([int]$ServerPid, [string]$From) {
  $script = Join-Path $Releases 'restore-db.cjs'
  Set-Content -Path $script -Value $RestoreJs -Encoding ASCII
  & { $ErrorActionPreference = 'Continue'; & (Find-Node) $script $ServerPid $From $Db (Join-Path $DataDir 'library.lock') 2>&1 | ForEach-Object { Write-Verbose "$_" } }
  if ($LASTEXITCODE -ne 0) { throw "restoring the database failed ($From)" }
}

function Copy-Database([string]$From, [string]$To) {
  if (-not (Test-Path $From)) { return $false }
  if (Test-Path $To) { Remove-Item -Force $To }
  # scripts go through files: Windows PowerShell 5.1 mangles quotes in native arguments
  $script = Join-Path $Releases 'copy-db.cjs'
  Set-Content -Path $script -Value $CopyDbJs -Encoding ASCII
  & { $ErrorActionPreference = 'Continue'; & (Find-Node) $script $From $To 2>&1 | ForEach-Object { Write-Verbose "$_" } }
  if ($LASTEXITCODE -ne 0) { throw "database copy failed ($From -> $To)" }
  return $true
}

function Get-SchemaVersion([string]$File) {
  $script = Join-Path $Releases 'schema-version.cjs'
  Set-Content -Path $script -Value $SchemaJs -Encoding ASCII
  return ("$(& (Find-Node) $script $File)").Trim()
}

function Get-JunctionTarget {
  if (-not (Test-Path $AppLink)) { return $null }
  $item = Get-Item $AppLink -Force
  if ($item.LinkType -eq 'Junction') { return [string]($item.Target | Select-Object -First 1) }
  return $null
}

function Set-Junction([string]$Target) {
  if (Test-Path $AppLink) {
    $item = Get-Item $AppLink -Force
    if ($item.LinkType -ne 'Junction') { throw "$AppLink exists and is not a junction" }
    # rmdir removes the link only, never the release behind it
    cmd /c rmdir "$AppLink" | Out-Null
  }
  cmd /c mklink /J "$AppLink" "$Target" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "mklink /J $AppLink $Target failed" }
}

function Test-Bad([string]$Commit) {
  return (Test-Path $BadFile) -and ((Get-Content $BadFile) -contains $Commit)
}

# --- GitHub (public API, unauthenticated: 60 requests/hour, a 5-minute poll uses <= 36) ----
function Invoke-GitHub([string]$Path) {
  $headers = @{ 'User-Agent' = 'reelforge-updater'; Accept = 'application/vnd.github+json' }
  if ($env:GITHUB_TOKEN) { $headers.Authorization = "Bearer $env:GITHUB_TOKEN" }
  return Invoke-RestMethod -Uri "$GitHubApi/repos/$Repo$Path" -Headers $headers -TimeoutSec 20
}

function Get-CiStatus([string]$Commit) {
  $runs = @((Invoke-GitHub "/commits/$Commit/check-runs?per_page=100").check_runs)
  if ($runs.Count -eq 0) { return 'pending' }
  if (@($runs | Where-Object { $_.status -ne 'completed' }).Count -gt 0) { return 'pending' }
  $bad = @($runs | Where-Object { @('success', 'skipped', 'neutral') -notcontains $_.conclusion })
  if ($bad.Count -gt 0) { return 'failed' }
  return 'success'
}

# The newest commit of the branch that passed, or '' when it is the deployed one, was rolled back,
# or does not lie between the deployed one and the head: this must never go back.
function Get-LastGreen([string]$Head, [string]$Current) {
  if ($Current -notmatch '^[0-9a-f]{12}$') { return '' }
  # (`push` only: a pull request from a branch of the same name in a fork is none of ours.)
  $runs = @((Invoke-GitHub "/actions/workflows/ci.yml/runs?branch=$Branch&event=push&status=success&per_page=1").workflow_runs)
  if ($runs.Count -eq 0) { return '' }
  $green = ([string]$runs[0].head_sha).ToLower()
  if ($green -notmatch '^[0-9a-f]{40}$' -or $green -eq $Head) { return '' }
  $name = $green.Substring(0, 12)
  if ($name -eq $Current -or (Test-Bad $name)) { return '' }
  $bare = Get-Repository
  foreach ($pair in @(@($Current, $green), @($green, $Head))) {
    & { $ErrorActionPreference = 'Continue'; & git -C $bare merge-base --is-ancestor $pair[0] $pair[1] 2>&1 | Out-Null }
    if ($LASTEXITCODE -ne 0) { return '' }
  }
  return $green
}

# --- Watchdog -------------------------------------------------------------------------------
function Invoke-Watchdog {
  $health = Get-Health
  $state = Get-State
  $fails = if ($state.PSObject.Properties['watchdogFails']) { [int]$state.watchdogFails } else { 0 }
  if ($health) {
    if ($fails -ge 3) { Send-Notice 'ReelForge is back up.'; Write-Log 'watchdog-recovered' }
    if ($fails -ne 0) { Save-State @{ watchdogFails = 0 } }
    return $true
  }
  $fails++
  Save-State @{ watchdogFails = $fails }
  Write-Log 'watchdog-unhealthy' @{ fails = $fails }
  if ($fails -eq 3) {
    $listener = Get-NetTCPConnection -LocalPort $HttpsPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
      # hung but listening: kill it, the launcher restarts it
      Write-Log 'watchdog-kill' @{ pid = $listener.OwningProcess }
      Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue
    } else {
      Write-Log 'watchdog-start-task'
      Start-ScheduledTask -TaskName 'ReelForge' -ErrorAction SilentlyContinue
    }
    Send-Notice 'ReelForge stopped answering; restarting it.'
  }
  return $false
}

# How long a new version may take to answer. Normally it takes 10 s; on a computer at 100% CPU a
# good version once needed 140 s and was rolled back, and a rollback is never tried again. A
# version that cannot start at all does not get this far: the smoke test sees it exit.
$StartSeconds = 300
# The next version is made ready while the old one still answers, and work that began meanwhile may
# finish: longer than the server itself waits for either (keeper.ts, restart.ts).
$PrepareSeconds = 1800

# --- Build + smoke test ---------------------------------------------------------------------
function Test-Step([string]$Dir, [string]$Step, [string]$Commit) {
  $file = Join-Path $Dir ".$Step"
  return (Test-Path $file) -and ([string](Get-Content $file -Raw)).Trim() -eq $Commit
}
function Complete-Step([string]$Dir, [string]$Step, [string]$Commit) {
  Set-Content (Join-Path $Dir ".$Step") $Commit -Encoding ASCII
}

# Its name is what decides about the packages. One whose install was cut off is not built upon: a
# release only links to it once `.complete` is there, so nothing needs it. It is put aside for
# tidy.mjs, and the install starts afresh. `.packages` in a release says which one it needs; that
# is written first, so that tidy.mjs leaves the folder alone.
function Get-PackagesFolder([string]$Dir) {
  $lock = (Get-FileHash (Join-Path $Dir 'pnpm-lock.yaml') -Algorithm SHA256).Hash
  $rules = (Get-FileHash (Join-Path $Dir 'pnpm-workspace.yaml') -Algorithm SHA256).Hash
  $name = 'packages-' + ($lock.Substring(0, 12) + $rules.Substring(0, 6)).ToLower()
  Set-Content (Join-Path $Dir '.packages') $name -Encoding ASCII
  $folder = Join-Path $Releases $name
  if ((Test-Path $folder) -and -not (Test-Path (Join-Path $folder '.complete'))) {
    Rename-Item $folder ('old-' + $name + '-' + (Get-Date).ToString('yyyyMMddHHmmss'))
  }
  return $folder
}

# The bare copy of the repository, with the newest commits of the branch.
function Get-Repository {
  $bare = Join-Path $Releases 'repo.git'
  if (-not (Test-Path $bare)) {
    Invoke-Checked git @('clone', '--bare', '--filter=blob:none', "https://github.com/$Repo.git", $bare) $Releases
  }
  Invoke-Checked git @('fetch', '--force', 'origin', "+refs/heads/${Branch}:refs/heads/$Branch") $bare
  return $bare
}

function Get-Release([string]$Commit) {
  $short = $Commit.Substring(0, 12)
  $dir = Join-Path $Releases $short
  Set-Priority
  $bare = Get-Repository
  if (-not (Test-Path (Join-Path $dir 'package.json'))) {
    if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
    Invoke-Checked git @('worktree', 'prune') $bare
    Invoke-Checked git @('worktree', 'add', '--detach', $dir, $Commit) $bare
  } elseif (-not (Test-Step $dir 'checked-out' $Commit)) {
    # cut off while the files were being written
    Remove-Item (Join-Path $bare "worktrees\$short\index.lock") -ErrorAction SilentlyContinue
    Invoke-Checked git @('reset', '--hard', $Commit) $dir
  }
  Complete-Step $dir 'checked-out' $Commit
  $date = (& git -C $dir log -1 --format=%cI).Trim()
  (@{ sha = $short; date = $date } | ConvertTo-Json -Compress) | Set-Content (Join-Path $dir 'build.json') -Encoding ASCII
  $env:REELFORGE_BUILD_SHA = $short
  $env:REELFORGE_BUILD_DATE = $date
  # Each step says when it is complete, so that a run that was cut off (the task may take an hour)
  # or that has to wait for the user's work goes on from there instead of doing it all again.
  if (-not (Test-Step $dir 'installed' $Commit)) {
    Set-Priority
    Write-Log 'install' @{ sha = $short }
    # The packages lie in a folder that all releases with the same lockfile link to: the install
    # then takes seconds instead of minutes.
    $packages = Get-PackagesFolder $dir
    Invoke-Checked pnpm.cmd @('install', '--frozen-lockfile', '--prefer-offline',
      '--config.enableGlobalVirtualStore=true', "--config.virtualStoreDir=$packages") $dir
    Set-Content (Join-Path $packages '.complete') $Commit -Encoding ASCII
    Complete-Step $dir 'installed' $Commit
  }
  if (-not (Test-Step $dir 'web-built' $Commit)) {
    Set-Priority
    Write-Log 'build' @{ sha = $short }
    Invoke-Checked pnpm.cmd @('--filter', '@reelforge/web', 'build') $dir
    # tabs that have not reloaded still need the files of the builds before
    $prev = [string](Get-JunctionTarget)
    if (-not $prev -or $prev -eq $dir) { $prev = 'none' }
    Invoke-Checked (Find-Node) @((Join-Path $PSScriptRoot 'web-files.mjs'), $dir, $prev, $short) $dir
    Complete-Step $dir 'web-built' $Commit
  }
  return $dir
}

function Test-Release([string]$Dir, [string]$Short) {
  Set-Priority
  $smokeData = Join-Path $Releases "smoke-$Short"
  if (Test-Path $smokeData) { Remove-Item -Recurse -Force $smokeData }
  New-Item -ItemType Directory -Force -Path $smokeData | Out-Null
  [void](Copy-Database $Db (Join-Path $smokeData 'reelforge.sqlite'))
  $node = Find-Node
  $env:NODE_ENV = 'production'
  $env:REELFORGE_DATA = $smokeData
  $env:REELFORGE_HTTPS_PORT = "$SmokeHttpsPort"
  $env:REELFORGE_HTTP_PORT = "$SmokeHttpPort"
  $env:REELFORGE_PACKS_SYNC = '0'
  $env:REELFORGE_MUSIC_ONLINE = '0'
  $env:REELFORGE_TRENDS = '0'
  $env:SKIP_ENCODER_PROBE = '1'
  $env:MDNS = '0'
  $proc = Start-Process -FilePath $node -ArgumentList 'src\index.ts' -WorkingDirectory (Join-Path $Dir 'apps\server') `
    -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $smokeData 'smoke.log') -RedirectStandardError (Join-Path $smokeData 'smoke.err')
  try {
    $deadline = (Get-Date).AddSeconds($StartSeconds)
    $health = $null
    while ((Get-Date) -lt $deadline -and -not $proc.HasExited) {
      $health = Get-Health $SmokeHttpsPort
      if ($health) { break }
      Start-Sleep -Milliseconds 500
    }
    if (-not $health) { throw 'smoke: the new release did not answer /api/health' }
    if ($health.build.sha -ne $Short) { throw "smoke: health reports build $($health.build.sha), expected $Short" }
    $page = Invoke-WebRequest -Uri "https://127.0.0.1:$SmokeHttpsPort/" -UseBasicParsing -TimeoutSec 10
    if ($page.StatusCode -ne 200 -or $page.Content -notmatch '<div id="root"') { throw 'smoke: the app shell did not load' }
    $pair = Invoke-Local POST '/api/pair/local' $SmokeHttpsPort @{ deviceName = 'update smoke test' }
    $projects = Invoke-RestMethod -Uri "https://127.0.0.1:$SmokeHttpsPort/api/projects" `
      -Headers @{ Authorization = "Bearer $($pair.token)" } -TimeoutSec 10 -UseBasicParsing
    Write-Log 'smoke-ok' @{ sha = $Short; projects = @($projects).Count }
  } finally {
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    foreach ($k in 'NODE_ENV', 'REELFORGE_DATA', 'REELFORGE_HTTPS_PORT', 'REELFORGE_HTTP_PORT', 'REELFORGE_PACKS_SYNC',
      'REELFORGE_MUSIC_ONLINE', 'REELFORGE_TRENDS', 'SKIP_ENCODER_PROBE', 'MDNS') { Remove-Item "env:$k" -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 500
    Remove-Item -Recurse -Force $smokeData -ErrorAction SilentlyContinue
  }
}

# After the lock is free, and for a minute at most: the next run goes on with it, so a version that
# is waiting never waits for this. (Once it took 40 minutes, and no update could begin.)
$TidySeconds = 60
function Remove-OldReleases {
  # Most looks find nothing to do, and need no other program to know it.
  $folders = @(Get-ChildItem $Releases -Directory | ForEach-Object { $_.Name })
  $needed = @($folders -match '^[0-9a-f]{12}$' | ForEach-Object {
      $file = Join-Path $Releases "$_\.packages"
      if (Test-Path $file) { ([string](Get-Content $file -Raw)).Trim() }
    })
  $old = @($folders | Where-Object { $_ -like 'old-*' -or ($_ -like 'packages-*' -and $needed -notcontains $_) })
  if ($old.Count -eq 0 -and @($folders -match '^[0-9a-f]{12}$').Count -le $KeepReleases) { return }
  $status = try { Invoke-Local GET '/api/admin/status' } catch { $null }
  if (Test-InUse $status) { return }
  Set-Priority
  $tidy = Join-Path $PSScriptRoot 'tidy.mjs'
  # (Windows PowerShell leaves out an empty argument.)
  $current = Get-JunctionTarget
  if (-not $current) { $current = 'none' }
  & (Find-Node) $tidy $Releases $current $KeepReleases $TidySeconds | ForEach-Object {
    $said = $_ | ConvertFrom-Json
    $data = @{}
    foreach ($p in $said.PSObject.Properties) { if ($p.Name -ne 'step') { $data[$p.Name] = $p.Value } }
    Write-Log $said.step $data
  }
  Get-ChildItem $Backups -Filter 'pre-*.sqlite' | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $KeepBackups | Remove-Item -Force -ErrorAction SilentlyContinue
}

# --- Waiting for the user's work ------------------------------------------------------------
# Deferred runs come back every 5 minutes. After 6 h, between 3 and 5 in the morning, it goes ahead.
function Test-Force([string]$Short) {
  $state = Get-State
  # The 6 h count is for THIS commit: a deferral left over from an earlier one (since
  # deployed, rolled back or replaced by a newer commit) must not force a restart mid-job.
  $same = $state.PSObject.Properties['deferredSha'] -and $state.deferredSha -eq $Short
  if (-not $same -or -not $state.PSObject.Properties['deferredSince'] -or -not $state.deferredSince) { return $false }
  $now = Get-Date
  return ($now - [datetime]$state.deferredSince).TotalHours -ge 6 -and $now.Hour -ge 3 -and $now.Hour -lt 5
}

function Test-MayRestart([string]$Short) {
  $status = Invoke-Local GET '/api/admin/status'
  if ($status.idle -or (Test-Force $Short)) { return $true }
  $state = Get-State
  $same = $state.PSObject.Properties['deferredSha'] -and $state.deferredSha -eq $Short
  if (-not $same -or -not $state.PSObject.Properties['deferredSince'] -or -not $state.deferredSince) {
    Save-State @{ deferredSince = (Get-Date).ToString('o'); deferredSha = $Short }
  }
  Save-State @{ result = 'deferred'; message = "waiting: $($status.jobs) job(s), $($status.uploads) upload(s) running" }
  Write-Log 'deferred' @{ jobs = $status.jobs; uploads = $status.uploads }
  return $false
}

# --- Main -----------------------------------------------------------------------------------
$lock = $null
try {
  $lock = [IO.File]::Open($LockFile, 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
  Write-Verbose 'another update run is in progress'
  exit 0
}

try {
  if ($Watchdog) { [void](Invoke-Watchdog); exit 0 }
  $healthy = if ($Prepare) { $true } else { Invoke-Watchdog }
  if (-not $healthy) { exit 0 }

  $status = $null
  if (-not $Prepare) {
    $status = Invoke-Local GET '/api/admin/status'
    if (-not $Now -and -not $status.updates.enabled) { Save-State @{ result = 'disabled'; message = '' }; exit 0 }
  }

  if (-not $Sha) { $Sha = [string](Invoke-GitHub "/commits/$Branch").sha }
  $short = $Sha.Substring(0, 12).ToLower()
  $current = if ($status -and $status.build) { [string]$status.build.sha } else { '' }
  if ($short -eq $current) { Save-State @{ result = 'up-to-date'; currentSha = $current; message = '' }; exit 0 }
  if (Test-Bad $short) {
    Save-State @{ result = 'up-to-date'; currentSha = $current; availableSha = $short; message = "$short was rolled back earlier and is skipped" }
    exit 0
  }
  if (-not $SkipCi) {
    $ci = Get-CiStatus $Sha
    # Merges in quick succession: what passed before this one does not wait for it.
    $green = ''
    if ($ci -ne 'success') {
      try { $green = Get-LastGreen $Sha $current } catch { Write-Log 'last-green-unknown' @{ error = "$_" } }
    }
    if ($green) {
      Write-Log 'last-green' @{ head = $short; ci = $ci; sha = $green.Substring(0, 12) }
      $Sha = $green
      $short = $Sha.Substring(0, 12)
    } elseif ($ci -ne 'success') {
      Save-State @{ result = $(if ($ci -eq 'failed') { 'failed' } else { 'waiting-ci' }); availableSha = $short; currentSha = $current
        message = $(if ($ci -eq 'failed') { "CI failed for $short; waiting for a fixed commit" } else { "CI is still running for $short" }) }
      exit 0
    }
  }

  # idle check before the (slow) build only decides whether to bother deploying soon
  Save-State @{ result = 'checking'; availableSha = $short; currentSha = $current; message = "building $short" }
  Write-Log 'deploy-start' @{ sha = $short; from = $current }
  $dir = Get-Release $Sha
  # The self test runs only when the switch can follow: every five minutes it would slow down the
  # very work the update waits for.
  if (-not $Prepare -and -not (Test-MayRestart $short)) { exit 0 }
  Test-Release $dir $short

  if ($Prepare) {
    Set-Junction $dir
    Save-State @{ result = 'deployed'; currentSha = $short; deployedAt = (Get-Date).ToUniversalTime().ToString('o'); message = 'prepared (no restart)' }
    Write-Log 'prepared' @{ sha = $short; dir = $dir }
    exit 0
  }

  # The test took a while, and somebody may have begun something.
  if (-not (Test-MayRestart $short)) { exit 0 }
  $force = Test-Force $short

  $backup = Join-Path $Backups "pre-$short.sqlite"
  [void](Copy-Database $Db $backup)
  $schemaBefore = if (Test-Path $backup) { Get-SchemaVersion $backup } else { '' }
  $previous = Get-JunctionTarget
  Set-Junction $dir
  Write-Log 'switch' @{ sha = $short; previous = $previous }
  try {
    [void](Invoke-Local POST '/api/admin/restart' $HttpsPort @{ ifIdle = (-not $force) })
  } catch {
    # 409: something started meanwhile -> undo the switch and try again next run
    if ($previous) { Set-Junction $previous }
    Save-State @{ result = 'deferred'; message = 'work started just before the restart' }
    Write-Log 'restart-refused' @{ error = "$_" }
    exit 0
  }

  $t0 = Get-Date
  $ok = $false
  # The old version answers, still or again, because the new one could not start.
  $stayed = $false
  $lastSeen = $t0
  $deadline = $t0.AddSeconds($StartSeconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    $h = Get-Health
    if (-not $h) { continue }
    $seen = Get-Date
    if ($h.build -and $h.build.sha -eq $short) { $ok = $true; break }
    $lastSeen = $seen
    $restart = ''
    try {
      $s = Invoke-Local GET '/api/admin/status'
      if ($s.PSObject.Properties['restart']) { $restart = [string]$s.restart }
    } catch { }
    if ($restart -eq 'failed') { $stayed = $true; break }
    if ($restart -and ($seen - $t0).TotalSeconds -lt $PrepareSeconds) { $deadline = $seen.AddSeconds($StartSeconds) }
  }
  # Only what a phone notices: from the last answer of the old version to the first of the new one.
  $downtime = [math]::Round(((Get-Date) - $lastSeen).TotalSeconds, 1)
  if ($ok) {
    Save-State @{ result = 'deployed'; currentSha = $short; deployedAt = (Get-Date).ToUniversalTime().ToString('o'); deferredSince = $null; message = "not reachable for $downtime s" }
    Write-Log 'deployed' @{ sha = $short; seconds = $downtime; total = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1) }
    Send-Notice "ReelForge updated to $short (not reachable for $downtime s)."
    # The AI model: a release that changes the recommended model (or the llama.cpp pin)
    # downloads it now; a model the owner picked with --llm-model is kept. Verified and
    # resumable; the server loads it on its next AI request. A failure only gets logged.
    try {
      Write-Log 'llm-check' @{ sha = $short }
      Invoke-Checked (Find-Node) @('scripts\setup.mjs', '--llm-only', '--data', $DataDir) $dir
      Write-Log 'llm-ok' @{ sha = $short }
    } catch {
      Write-Log 'llm-failed' @{ sha = $short; error = "$_" }
    }
  } else {
    Write-Log 'rollback' @{ sha = $short }
    Add-Content -Path $BadFile -Value $short
    if ($previous) { Set-Junction $previous }
    if ($stayed) {
      # It never stopped, or the keeper has brought it back, with the database as it was.
      Write-Log 'stayed' @{ sha = $current }
    } else {
      $schemaNow = if (Test-Path $Db) { Get-SchemaVersion $Db } else { '' }
      $listener = Get-NetTCPConnection -LocalPort $HttpsPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
      $serverPid = if ($listener) { $listener.OwningProcess } else { 0 }
      if ($schemaBefore -and $schemaNow -ne $schemaBefore) {
        # The new version's own copy has what was changed after the backup, while it loaded.
        foreach ($name in 'last-migration.sqlite', 'before-migration.sqlite') {
          $copy = Join-Path $Backups $name
          if ((Test-Path $copy) -and (Get-Item $copy).LastWriteTime -gt $t0) { $backup = $copy }
        }
        Restore-Database $serverPid $backup
        Write-Log 'db-restored' @{ from = $backup }
      } elseif ($serverPid) {
        Stop-Process -Id $serverPid -Force -ErrorAction SilentlyContinue
      }
    }
    Save-State @{ result = 'rolled-back'; currentSha = $current; deferredSince = $null; message = "$short did not come up healthy; back on $current" }
    Send-Notice "ReelForge update to $short failed and was rolled back."
  }
} catch {
  Write-Log 'error' @{ error = "$_" }
  Save-State @{ result = 'failed'; message = "$_" }
  exit 1
} finally {
  if ($lock) { $lock.Close() }
  if (-not $Watchdog -and -not $Prepare) {
    try { Remove-OldReleases } catch { Write-Log 'tidy-failed' @{ error = "$_" } }
  }
}
