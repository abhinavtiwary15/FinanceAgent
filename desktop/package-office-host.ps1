[CmdletBinding()]
param([switch]$StageOnly, [string]$PythonArchive, [string]$NodeRuntime,
    [ValidatePattern('^[a-z0-9-]*$')][string]$BuildLabel = '')

$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Build the x64 office host on Windows x64 using PowerShell 7.'
}
function RequireSuccess($step) {
    if ($LASTEXITCODE -ne 0) { throw "$step failed (exit $LASTEXITCODE)." }
}
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
if ($manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'A numeric major.minor.patch version is required.' }
if (-not (Test-Path -LiteralPath (Join-Path $root 'dist/index.html') -PathType Leaf)) {
    throw 'Build the FinAgent frontend first with npm run build.'
}
$node = if ($NodeRuntime) { (Resolve-Path -LiteralPath $NodeRuntime).Path } else {
    (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
}
$signature = Get-AuthenticodeSignature -LiteralPath $node
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=OpenJS Foundation(?:,|$)') {
    throw 'Use a Windows Node.js runtime signed by OpenJS Foundation.'
}
$nodeVersion = & $node -p "process.arch === 'x64' && process.versions.node.startsWith('24.') ? process.versions.node : ''"
RequireSuccess 'Node version check'
if ($nodeVersion -notmatch '^24\.\d+\.\d+$') { throw 'The office host requires Node.js 24 x64.' }

# python.org/downloads/release/python-31317/ publishes this x64 embedded archive checksum.
$pythonVersion = '3.13.17'
$pythonSha = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
$output = Join-Path $root 'dist-desktop'
$null = New-Item -ItemType Directory -Force -Path $output
$stage = Join-Path $output ('host-' + [guid]::NewGuid().ToString('N'))
$label = if ($BuildLabel) { "-$BuildLabel" } else { '' }
$archive = Join-Path $output "FinAgentOfficeHost-$($manifest.version)$label-win-x64.zip"
if (-not $StageOnly -and (Test-Path -LiteralPath $archive)) { throw "Archive already exists: $archive" }
$null = New-Item -ItemType Directory -Path $stage
$app = Join-Path $stage 'app'
$python = Join-Path $stage 'runtime/python'
$nodeDir = Join-Path $stage 'runtime/node'
$keep = $false
try {
    $null = New-Item -ItemType Directory -Force -Path $app,$python,$nodeDir
    Copy-Item -LiteralPath $node -Destination (Join-Path $nodeDir 'node.exe')
    Invoke-WebRequest -Uri "https://raw.githubusercontent.com/nodejs/node/v$nodeVersion/LICENSE" -OutFile (Join-Path $nodeDir 'LICENSE')
    if (-not $PythonArchive) {
        $PythonArchive = Join-Path $stage 'python-embed.zip'
        Invoke-WebRequest -Uri "https://www.python.org/ftp/python/$pythonVersion/python-$pythonVersion-embed-amd64.zip" -OutFile $PythonArchive
    }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $PythonArchive).Hash -ine $pythonSha) {
        throw 'The Python archive does not match the published checksum.'
    }
    Expand-Archive -LiteralPath $PythonArchive -DestinationPath $python
    $downloaded = Join-Path $stage 'python-embed.zip'
    if (Test-Path -LiteralPath $downloaded) { Remove-Item -LiteralPath $downloaded }
    $pipArgs = @('-m','pip','install','--disable-pip-version-check','--only-binary=:all:','--no-deps','--require-hashes',
        '--target',(Join-Path $python 'packages'),'-r',(Join-Path $PSScriptRoot 'host-python-requirements.txt'))
    & python @pipArgs
    RequireSuccess 'Bundled Python dependency install'
    Add-Content -LiteralPath (Join-Path $python 'python313._pth') -Value 'packages' -Encoding ascii
    & (Join-Path $python 'python.exe') -c 'import openpyxl, xlrd, defusedxml; print("Embedded Python workbook dependencies available.")'
    RequireSuccess 'Embedded Python smoke check'

    foreach ($file in 'server.js', 'package.json', 'package-lock.json', 'LICENSE') {
        Copy-Item -LiteralPath (Join-Path $root $file) -Destination $app
    }
    foreach ($folder in 'server', 'dist') {
        Copy-Item -LiteralPath (Join-Path $root $folder) -Destination $app -Recurse
    }
    $null = New-Item -ItemType Directory -Path (Join-Path $app 'pipeline'), (Join-Path $app 'scripts')
    foreach ($name in 'import_worker.py', 'risk_scorer.py', 'ingest_gstr2b.py', 'gstr2b_adjustments.py', 'ingest_purchase_register.py', 'ingest_tally.py', 'validators.py', 'workbook_input.py') {
        Copy-Item -LiteralPath (Join-Path $root "pipeline/$name") -Destination (Join-Path $app 'pipeline')
    }
    foreach ($name in 'office-users.cjs', 'local-state.cjs', 'office-vault.cjs') {
        Copy-Item -LiteralPath (Join-Path $root "scripts/$name") -Destination (Join-Path $app 'scripts')
    }
    foreach ($name in 'office-host.cjs', 'office-run-lock.cjs') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $app 'scripts')
    }
    foreach ($name in 'office.cmd', 'office-task.ps1') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $stage
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'office-host-readme.md') -Destination (Join-Path $stage 'OFFICE-SETUP.md')
    Push-Location -LiteralPath $app
    try {
        & npm ci --omit=dev --ignore-scripts --no-audit --no-fund
        RequireSuccess 'Locked office Node dependencies'
    } finally { Pop-Location }
    & (Join-Path $stage 'office.cmd') help
    RequireSuccess 'Staged office command'
    if ($StageOnly) {
        $keep = $true
        Write-Output "Staged office host: $stage"
        return
    }
    & tar.exe -a -cf $archive -C $stage .
    RequireSuccess 'Office host archive creation'
    Write-Output ("Office host SHA-256: " + (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash)
    Write-Output $archive
} finally {
    if (-not $keep) {
        $directory = (Resolve-Path -LiteralPath $stage).Path
        $base = (Resolve-Path -LiteralPath $output).Path
        if ((Split-Path -Parent $directory) -eq $base -and (Split-Path -Leaf $directory) -match '^host-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $directory -Recurse -Force
        }
    }
}
