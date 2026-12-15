# Read-only diagnostics apart from writing the sanitized report to OS temp.
[CmdletBinding()]
param()

$repo = Split-Path -Parent $PSScriptRoot
$lines = New-Object System.Collections.Generic.List[string]

function Safe-Label([string]$value) {
    if ($env:USERPROFILE) {
        $value = $value -replace [regex]::Escape($env:USERPROFILE), '<home>'
    }
    if ($env:USERNAME) {
        $value = $value -replace [regex]::Escape($env:USERNAME), '<home>'
    }
    if ($value -match '(?i)AIza[\w-]{16,}|AQ\.[\w-]{12,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{16,}|AKIA\w{16,}|Bearer\s+\S+|@') {
        return '<redacted>'
    }
    return $value
}

function Read-ProgramLine([string]$program, [string[]]$arguments, [string]$pattern) {
    if (-not (Get-Command $program -CommandType Application -ErrorAction SilentlyContinue)) { return 'unavailable' }
    try {
        $output = @(& $program @arguments 2>$null)
        if ($LASTEXITCODE -eq 0) {
            $matched = @($output | Where-Object { $_ -cmatch $pattern })
            if ($matched.Count -eq 1) { return (Safe-Label $matched[0]) }
        }
    } catch {}
    return 'unavailable'
}

function Port-List([string]$command) {
    try {
        $ports = @(& $command -ErrorAction Stop | Where-Object {
            $_.LocalPort -ge 3000 -and $_.LocalPort -le 3500
        } | Select-Object -ExpandProperty LocalPort -Unique | Sort-Object)
        if ($ports.Count -eq 0) { return 'none' }
        return ($ports -join ', ')
    } catch {
        return 'unavailable'
    }
}

function Blocked-FileNames {
    try {
        $entries = @(Get-WinEvent -FilterHashtable @{
            LogName = 'Microsoft-Windows-CodeIntegrity/Operational'
            Id = @(3033, 3077)
        } -MaxEvents 10 -ErrorAction Stop)
    } catch {
        if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { return 'none' }
        return 'unavailable'
    }
    foreach ($entry in $entries) {
        try {
            $xml = [xml]$entry.ToXml()
            $fileField = $xml.SelectSingleNode("//*[local-name()='EventData']/*[local-name()='Data'][@Name='FileName' or @Name='FilePath' or @Name='File Name' or @Name='FileNameBuffer']")
            if (-not $fileField) { '<file name unavailable>'; continue }
            $basename = ($fileField.InnerText -split '[\\/]')[-1]
            if ($basename -match '^[A-Za-z0-9._ -]{1,120}\.[A-Za-z0-9]{1,12}$') {
                Safe-Label $basename
            } else {
                '<file name redacted>'
            }
        } catch {
            '<file name unavailable>'
        }
    }
}

$osVersion = [Environment]::OSVersion.Version
$build = [string]$osVersion.Build
try {
    $versionKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $registryBuild = Get-ItemPropertyValue -LiteralPath $versionKey -Name CurrentBuildNumber -ErrorAction Stop
    if ($registryBuild -match '^\d+$') { $build = [string]$registryBuild }
    $revision = Get-ItemPropertyValue -LiteralPath $versionKey -Name UBR -ErrorAction Stop
    if ($revision -match '^\d+$') { $build += '.' + $revision }
} catch {}
$lines.Add('Windows build: ' + $build)
$lines.Add('PowerShell: ' + $PSVersionTable.PSVersion.ToString())
$lines.Add('Node: ' + (Read-ProgramLine 'node' @('--version') '^v[0-9]+\.[0-9]+\.[0-9]+$'))
$lines.Add('Python: ' + (Read-ProgramLine 'python' @('-I', '-c', 'import platform;print(platform.python_version())') '^[0-9]+\.[0-9]+\.[0-9]+$'))
$lines.Add('SQLite (Node): ' + (Read-ProgramLine 'node' @('--no-warnings','-e',"const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(':memory:');console.log(db.prepare('select sqlite_version() as version').get().version);db.close()") '^[0-9]+\.[0-9]+\.[0-9]+$'))
$lines.Add('SQLite (Python): ' + (Read-ProgramLine 'python' @('-I','-c','import sqlite3;print(sqlite3.sqlite_version)') '^[0-9]+\.[0-9]+\.[0-9]+$'))
$lines.Add('Git branch: ' + (Read-ProgramLine 'git' @('-C', $repo, 'branch', '--show-current') '^[\w./-]{1,160}$'))
$lines.Add('Git commit: ' + (Read-ProgramLine 'git' @('-C', $repo, 'rev-parse', 'HEAD') '^[a-f0-9]{40,64}$'))
try {
    $drive = New-Object System.IO.DriveInfo ([System.IO.Path]::GetPathRoot($repo))
    $lines.Add('Workspace volume free GiB: ' + [Math]::Round($drive.AvailableFreeSpace / 1GB, 2))
} catch {
    $lines.Add('Workspace volume free GiB: unavailable')
}
$lines.Add('TCP ports in use, 3000-3500: ' + (Port-List 'Get-NetTCPConnection'))
$lines.Add('UDP ports in use, 3000-3500: ' + (Port-List 'Get-NetUDPEndpoint'))
foreach ($directory in @('dist', 'node_modules')) {
    $lines.Add($directory + ' present: ' + (Test-Path -LiteralPath (Join-Path $repo $directory) -PathType Container))
}

$envs = @((Join-Path $repo '.venv-speech'), (Join-Path $repo 'speech-venv'))
$generic = Join-Path $repo '.venv'
if (Test-Path -LiteralPath (Join-Path $generic 'Lib/site-packages/faster_whisper') -PathType Container) { $envs += $generic }
if ($env:VIRTUAL_ENV -and (Test-Path -LiteralPath (Join-Path $env:VIRTUAL_ENV 'Lib/site-packages/faster_whisper') -PathType Container)) {
    $envs += $env:VIRTUAL_ENV
}
$speechVenv = @($envs | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'pyvenv.cfg') -PathType Leaf }).Count -gt 0
$lines.Add('Speech venv detected (recognized locations): ' + $speechVenv)
$lines.Add('Ollama executable detected: ' + [bool](Get-Command ollama -CommandType Application -ErrorAction SilentlyContinue))
$whisper = Read-ProgramLine 'python' @('-I','-c',"import importlib.util;print('present' if importlib.util.find_spec('faster_whisper') else 'absent')") '^(present|absent)$'
$lines.Add('faster-whisper package detection (isolated Python): ' + $whisper)

$adcPaths = @()
if ($env:GOOGLE_APPLICATION_CREDENTIALS) { $adcPaths += $env:GOOGLE_APPLICATION_CREDENTIALS }
if ($env:CLOUDSDK_CONFIG) { $adcPaths += (Join-Path $env:CLOUDSDK_CONFIG 'application_default_credentials.json') }
if ($env:APPDATA) { $adcPaths += (Join-Path $env:APPDATA 'gcloud/application_default_credentials.json') }
$adc = @($adcPaths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf -ErrorAction SilentlyContinue }).Count -gt 0
$lines.Add('BigQuery ADC file present: ' + $adc)

$state = 'unavailable'
try {
    $value = Get-ItemPropertyValue -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction Stop
    if ($value -match '^[0-9]+$') { $state = [string]$value }
} catch {}
$lines.Add('VerifiedAndReputablePolicyState (raw; interpretation UNVERIFIED): ' + $state)
$lines.Add('Code Integrity events 3033/3077 (up to ten file names):')
foreach ($name in @(Blocked-FileNames)) { $lines.Add('  ' + $name) }

$fileName = 'finagent-diagnostics-' + [guid]::NewGuid().ToString('N') + '.txt'
try {
    Set-Content -LiteralPath (Join-Path ([IO.Path]::GetTempPath()) $fileName) -Value $lines -Encoding UTF8 -ErrorAction Stop
} catch {
    Write-Output 'Could not save the sanitized diagnostics report to OS temporary storage.'
    exit 1
}
$lines | Write-Output
Write-Output ('Saved in OS temp: ' + $fileName)
