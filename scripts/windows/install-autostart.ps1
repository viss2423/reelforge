<#
.SYNOPSIS
  Starts the ReelForge server automatically (at logon, or at boot with -AtStartup), keeps it
  updated and healthy (-WithUpdater) and opens the firewall for it on Private networks only.

.DESCRIPTION
  - Writes a launcher (<data>\autostart\reelforge.cmd) that sets the environment, runs the server
    with Node and restarts it: at once after a planned restart (exit 75, self-update), after
    3 s after a crash; a clean exit (Ctrl+C, shutdown) stops it. It runs the release that the
    junction <data>\app points to when it exists (see update.ps1), else -RepoRoot.
  - -AtStartup: the task starts at boot "whether the user is logged on or not" (S4U), so an
    overnight Windows Update reboot does not leave the server down until someone logs on.
  - -WithUpdater: task "ReelForge-Update" runs update.ps1 every 5 minutes (watchdog + automatic
    deploys of green commits), task "ReelForge-Backup" runs backup.ps1 nightly at 03:30.
  - Registers the Scheduled Task "ReelForge" for the current user, triggered at logon, running
    without a console window (conhost --headless), with restart-on-failure, no time limit and
    no battery restrictions (the host is usually a laptop).
  - Adds inbound firewall rules (group "ReelForge") for the HTTP and HTTPS ports on the Private
    profile only, plus UDP 5353 when -Mdns is given.
  - Prints the LAN URLs phones should open.

  Run from an elevated PowerShell (firewall rules need administrator rights). -WhatIf shows what
  would happen without changing anything (and works without elevation).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -StartNow

.EXAMPLE
  .\install-autostart.ps1 -DataDir D:\ReelForge -HttpsPort 9443 -Mdns
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$DataDir = $(if ($env:REELFORGE_DATA) { $env:REELFORGE_DATA } else { Join-Path $env:USERPROFILE '.reelforge' }),
  [ValidateRange(1, 65535)][int]$HttpPort = 8080,
  [ValidateRange(1, 65535)][int]$HttpsPort = 8443,
  [string]$NodePath,
  # Resolved below: Windows PowerShell 5.1 leaves $PSScriptRoot empty in parameter defaults.
  [string]$RepoRoot,
  [switch]$Mdns,
  [switch]$StartNow,
  [switch]$AtStartup,
  [switch]$WithUpdater,
  [string]$NtfyTopic,
  # Account the tasks run as (DOMAIN\user). Default: the current user. Needed when a standard
  # user's install is elevated with another account's credentials (the elevated shell then runs
  # as that administrator, not as the user whose data dir this is).
  [string]$User,
  # Leave the firewall rules alone (they need administrator rights): a standard user can then
  # install the logon task, updater and backups for their own account without elevation.
  [switch]$SkipFirewall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = 'ReelForge'
$RuleGroup = 'ReelForge'
$MinNodeMajor = 26
if (-not $RepoRoot) {
  $here = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
  $RepoRoot = (Resolve-Path (Join-Path $here '..\..')).Path
}

function Test-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $identity).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-LanAddresses {
  # Interfaces with a default gateway are the real LAN (what a phone on the same Wi-Fi can
  # reach); host-only adapters (VirtualBox, Hyper-V, WSL) have none.
  $routed = @(Get-NetIPConfiguration -ErrorAction SilentlyContinue |
      Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } |
      ForEach-Object { $_.IPv4Address.IPAddress })
  if ($routed.Count -gt 0) { return $routed }
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
      $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and
      $_.InterfaceAlias -notmatch 'vEthernet|VirtualBox|VMware|Loopback|WSL|Docker'
    } |
    Select-Object -ExpandProperty IPAddress
}

# --- Preconditions --------------------------------------------------------------------------
if (-not $WhatIfPreference -and -not $SkipFirewall -and -not (Test-Administrator)) {
  throw 'Run this script from an elevated PowerShell (Run as administrator): firewall rules need it.'
}

$serverDir = Join-Path $RepoRoot 'apps\server'
$entry = Join-Path $serverDir 'src\index.ts'
if (-not (Test-Path $entry)) { throw "ReelForge server not found at $entry (use -RepoRoot)." }

if (-not $NodePath) {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { throw 'node.exe not found on PATH. Install Node.js 26 LTS or pass -NodePath.' }
  $NodePath = $cmd.Source
}
if (-not (Test-Path $NodePath)) { throw "Node not found at $NodePath" }
$nodeVersion = (& $NodePath --version).Trim()
if ([int]($nodeVersion.TrimStart('v').Split('.')[0]) -lt $MinNodeMajor) {
  throw "ReelForge needs Node.js $MinNodeMajor+ (found $nodeVersion at $NodePath)."
}

$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$cmdExe = Join-Path $env:SystemRoot 'System32\cmd.exe'

# Installing for another account (-User, e.g. from an admin's elevated shell): the default data
# folder is that account's profile, not the profile of whoever runs the script.
if ($User -and -not $PSBoundParameters.ContainsKey('DataDir') -and -not $env:REELFORGE_DATA) {
  $profilePath = $null
  try {
    $sid = ([System.Security.Principal.NTAccount]$User).Translate([System.Security.Principal.SecurityIdentifier]).Value
    $profilePath = (Get-CimInstance Win32_UserProfile -Filter "SID='$sid'" -ErrorAction Stop).LocalPath
  } catch { $profilePath = $null }
  if (-not $profilePath) { throw "Cannot find the profile folder of $User (has it logged on once?); pass -DataDir." }
  $DataDir = Join-Path $profilePath '.reelforge'
}

# --- Launcher -------------------------------------------------------------------------------
$autostartDir = Join-Path $DataDir 'autostart'
$logDir = Join-Path $DataDir 'logs'
$launcher = Join-Path $autostartDir 'reelforge.cmd'
$mdnsValue = if ($Mdns) { '1' } else { '0' }

# Exit 75 = planned restart (self-update): relaunch at once. Other non-zero exits = crash: a
# 3 s back-off. A clean exit (0) ends the loop. The release behind <data>\app is re-resolved on
# every start, so a switched junction takes effect with the restart.
$appServerDir = Join-Path $DataDir 'app\apps\server'
$launcherBody = @"
@echo off
rem Generated by scripts\windows\install-autostart.ps1 - re-run that script to change settings.
setlocal
set "NODE_ENV=production"
set "REELFORGE_DATA=$DataDir"
set "HTTP_PORT=$HttpPort"
set "HTTPS_PORT=$HttpsPort"
set "MDNS=$mdnsValue"
:run
if exist "$appServerDir\src\index.ts" (cd /d "$appServerDir") else (cd /d "$serverDir")
rem Keep one 10 MB generation of history so an always-on host never fills the disk with logs.
for %%F in ("$logDir\server.log") do if %%~zF GTR 10485760 move /y "%%~F" "%%~F.1" > nul
"$NodePath" "src\index.ts" >> "$logDir\server.log" 2>&1
set "RC=%ERRORLEVEL%"
if "%RC%"=="0" goto :eof
if "%RC%"=="75" (
  echo [%DATE% %TIME%] planned restart >> "$logDir\server.log"
  goto run
)
echo [%DATE% %TIME%] server exited with %RC%, restarting in 3 s >> "$logDir\server.log"
rem ping as a sleep: unlike timeout.exe it works without an interactive console.
ping -n 4 127.0.0.1 > nul
goto run
"@

if ($PSCmdlet.ShouldProcess($launcher, 'Write launcher')) {
  New-Item -ItemType Directory -Force -Path $autostartDir, $logDir | Out-Null
  # cmd.exe reads batch files in the OEM code page; ASCII keeps paths intact for typical installs.
  Set-Content -Path $launcher -Value $launcherBody -Encoding ASCII
}

# --- Scheduled Task -------------------------------------------------------------------------
$user = if ($User) { $User } else { "$env:USERDOMAIN\$env:USERNAME" }
$action = New-ScheduledTaskAction -Execute $conhost `
  -Argument "--headless `"$cmdExe`" /d /c `"$launcher`"" -WorkingDirectory $serverDir
if ($AtStartup) {
  # At boot, whether or not anyone is logged on (S4U: no stored password, local resources
  # only - all ReelForge needs). Check after the first reboot that Settings -> Diagnostics
  # still lists the GPU encoders (AMF/Vulkan in session 0); if not, use the logon trigger
  # with Sysinternals Autologon + lock instead (docs: scripts/windows/README.md).
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
} else {
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
}
# Priority 5: normal, like any program. The default (7) is below that, and on a computer busy with
# other work the server then takes minutes to start.
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 5 `
  -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)

$when = if ($AtStartup) { 'at startup, logged on or not' } else { 'at logon' }
if ($PSCmdlet.ShouldProcess($TaskName, "Register scheduled task ($when, hidden)")) {
  $task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'ReelForge video editor server (installed by scripts\windows\install-autostart.ps1).'
  # -ErrorAction Stop: CIM errors are not terminating by default, and an "Access is denied"
  # (a managed device's policy) used to scroll past while the summary said "installed".
  Register-ScheduledTask -TaskName $TaskName -InputObject $task -Force -ErrorAction Stop | Out-Null
}

# --- Updater, watchdog and backups ----------------------------------------------------------
if ($WithUpdater) {
  $powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $scripts = Join-Path $RepoRoot 'scripts\windows'
  # Run the copies inside the active release when it exists, so updates update the updater.
  $appScripts = Join-Path $DataDir 'app\scripts\windows'
  $ntfy = if ($NtfyTopic) { " -NtfyTopic $NtfyTopic" } else { '' }
  $updateCmd = "if (Test-Path '$appScripts\update.ps1') { & '$appScripts\update.ps1' -DataDir '$DataDir' -HttpsPort $HttpsPort$ntfy } else { & '$scripts\update.ps1' -DataDir '$DataDir' -HttpsPort $HttpsPort$ntfy }"
  $backupCmd = "if (Test-Path '$appScripts\backup.ps1') { & '$appScripts\backup.ps1' -DataDir '$DataDir' } else { & '$scripts\backup.ps1' -DataDir '$DataDir' }"
  $bgPrincipal = if ($AtStartup) {
    New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
  } else {
    New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  }
  $bgSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
  $jobs = @(
    @{ Name = 'ReelForge-Update'; Cmd = $updateCmd; Description = 'ReelForge watchdog + automatic updates (scripts\windows\update.ps1)'
      Trigger = (New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)) },
    @{ Name = 'ReelForge-Backup'; Cmd = $backupCmd; Description = 'ReelForge nightly database/settings backup (scripts\windows\backup.ps1)'
      Trigger = (New-ScheduledTaskTrigger -Daily -At '03:30') }
  )
  foreach ($j in $jobs) {
    if ($PSCmdlet.ShouldProcess($j.Name, 'Register scheduled task')) {
      $act = New-ScheduledTaskAction -Execute $powershell `
        -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"$($j.Cmd)`""
      $t = New-ScheduledTask -Action $act -Trigger $j.Trigger -Principal $bgPrincipal -Settings $bgSettings -Description $j.Description
      Register-ScheduledTask -TaskName $j.Name -InputObject $t -Force -ErrorAction Stop | Out-Null
    }
  }
}

# --- Firewall (Private profile only) --------------------------------------------------------
$rules = @(
  @{ Name = 'ReelForge-HTTP'; Display = "ReelForge HTTP ($HttpPort)"; Protocol = 'TCP'; Port = $HttpPort },
  @{ Name = 'ReelForge-HTTPS'; Display = "ReelForge HTTPS ($HttpsPort)"; Protocol = 'TCP'; Port = $HttpsPort }
)
if ($Mdns) { $rules += @{ Name = 'ReelForge-mDNS'; Display = 'ReelForge mDNS (5353)'; Protocol = 'UDP'; Port = 5353 } }

if (-not $SkipFirewall -and $PSCmdlet.ShouldProcess("firewall group $RuleGroup", 'Replace inbound rules (Private profile)')) {
  # CIM cmdlets: errors are non-terminating unless asked, so a refused rule would go unnoticed.
  Get-NetFirewallRule -Group $RuleGroup -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction Stop
  foreach ($r in $rules) {
    New-NetFirewallRule -Name $r.Name -DisplayName $r.Display -Group $RuleGroup `
      -Direction Inbound -Action Allow -Protocol $r.Protocol -LocalPort $r.Port `
      -Profile Private -ErrorAction Stop | Out-Null
  }
}

if ($StartNow -and $PSCmdlet.ShouldProcess($TaskName, 'Start now')) {
  Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
}

# --- Summary --------------------------------------------------------------------------------
Write-Host ''
$verb = if ($WhatIfPreference) { 'would be installed (dry run)' } else { 'installed' }
Write-Host "ReelForge autostart $verb (task '$TaskName', user $user)." -ForegroundColor Green
Write-Host "  Node:     $NodePath ($nodeVersion)"
Write-Host "  Data:     $DataDir"
Write-Host "  Logs:     $logDir\server.log"
Write-Host "  Starts:   $when"
if ($WithUpdater) { Write-Host "  Updates:  every 5 min (ReelForge-Update), backups nightly (ReelForge-Backup)" }
if ($AtStartup) {
  Write-Host ''
  Write-Host 'Also turn on Tailscale "Run unattended" (tray icon -> Preferences), otherwise Tailscale' -ForegroundColor Yellow
  Write-Host 'disconnects while nobody is logged on and phones cannot reach the server away from home.' -ForegroundColor Yellow
}
Write-Host ''
$addresses = @(Get-LanAddresses)
if ($addresses.Count -gt 0) {
  Write-Host 'On your phone (same Wi-Fi), open:' -ForegroundColor Cyan
  Write-Host "  http://$($addresses[0]):$HttpPort   (first time: install the certificate, then pair)"
  foreach ($ip in $addresses) { Write-Host "  https://${ip}:$HttpsPort" }
} else {
  Write-Host "No LAN IPv4 address found; connect to a network and check http://<this-pc-ip>:$HttpPort" -ForegroundColor Yellow
}
if ($SkipFirewall) {
  $existing = @(Get-NetFirewallRule -Group $RuleGroup -ErrorAction SilentlyContinue)
  if ($existing.Count -eq 0) {
    Write-Host ''
    Write-Host 'No firewall rules were added (-SkipFirewall), so Windows may block phones on Wi-Fi.' -ForegroundColor Yellow
    Write-Host 'An administrator can add them once by running this script elevated without -SkipFirewall.' -ForegroundColor Yellow
  }
}

$public = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' })
if ($public.Count -gt 0) {
  Write-Host ''
  Write-Host "Note: '$($public[0].Name)' is a Public network, so the firewall rules do not apply there." -ForegroundColor Yellow
  Write-Host "      If it is your home network: Set-NetConnectionProfile -Name '$($public[0].Name)' -NetworkCategory Private"
}
