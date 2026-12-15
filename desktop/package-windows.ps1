[CmdletBinding()]
param(
    [switch]$Preview,
    [switch]$StageOnly,
    [string]$Compiler = (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Build the x64 staff installer on Windows x64 using PowerShell 7.'
}
if ($StageOnly -and -not $Preview) {
    throw 'Staging without signing is available only with -Preview.'
}
if (-not $StageOnly -and -not (Test-Path -LiteralPath $Compiler -PathType Leaf)) {
    throw 'Install Inno Setup or provide the full path to ISCC.exe with -Compiler.'
}
$tool = $env:FINAGENT_SIGNTOOL
$thumbprint = $env:FINAGENT_SIGN_THUMBPRINT
if (-not $Preview -and (-not $tool -or -not (Test-Path -LiteralPath $tool -PathType Leaf) -or
        $thumbprint -notmatch '^[a-fA-F0-9]{40}$')) {
    throw 'Set FINAGENT_SIGNTOOL and FINAGENT_SIGN_THUMBPRINT for a signed release.'
}
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
if ($manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'The installer requires a numeric major.minor.patch version.' }
$electronPackage = Join-Path $root 'node_modules\electron'
$runtime = Join-Path $electronPackage 'dist'
if (-not (Test-Path -LiteralPath (Join-Path $runtime 'electron.exe') -PathType Leaf)) {
    $env:ELECTRON_INSTALL_ARCH = 'x64'
    & node (Join-Path $electronPackage 'install.js')
    if ($LASTEXITCODE -ne 0) { throw 'Electron could not be installed.' }
}
$runtimeVersion = (Get-Content -Raw -LiteralPath (Join-Path $runtime 'version')).Trim().TrimStart('v')
if ($runtimeVersion -ne $manifest.devDependencies.electron) { throw 'The installed Electron runtime differs from the version pinned in package.json.' }

$output = Join-Path $root 'dist-desktop'
$null = New-Item -ItemType Directory -Force -Path $output
$stage = Join-Path $output ('staff-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
$appRoot = Join-Path $stage 'resources\app'
try {
    Get-ChildItem -LiteralPath $runtime | Copy-Item -Destination $stage -Recurse
    Rename-Item -LiteralPath (Join-Path $stage 'electron.exe') -NewName 'FinAgent.exe'
    $defaultApp = Join-Path $stage 'resources\default_app.asar'
    if (Test-Path -LiteralPath $defaultApp) { Remove-Item -LiteralPath $defaultApp }
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $appRoot 'desktop'), (Join-Path $appRoot 'server\auth')
    foreach ($file in 'main.cjs', 'launcher-preload.cjs', 'launcher.html', 'launcher.css', 'launcher.js') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination (Join-Path $appRoot 'desktop')
    }
    Copy-Item -LiteralPath (Join-Path $root 'server\auth\office-transport.js') -Destination (Join-Path $appRoot 'server\auth')
    @{
        name = $(if ($Preview) { 'finagent-staff-preview' } else { 'finagent-staff' })
        productName = $(if ($Preview) { 'FinAgent Staff Preview' } else { 'FinAgent Staff' })
        version = $manifest.version
        main = 'desktop/main.cjs'
        private = $true
    } | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $appRoot 'package.json')
    if ($StageOnly) {
        Write-Output "Staged staff preview: $stage"
        return
    }

    $arguments = @('/Qp', "/DStagedApp=$stage", "/DDesktopVersion=$($manifest.version)", "/DOutDirectory=$output")
    if ($Preview) {
        $arguments += '/DPreview'
    } else {
        $timestamp = 'http://timestamp.digicert.com'
        $binaries = Get-ChildItem -LiteralPath $stage -Recurse -File |
            Where-Object { $_.Extension -in '.exe', '.dll' }
        foreach ($binary in $binaries) {
            & $tool sign /sha1 $thumbprint /fd SHA256 /tr $timestamp /td SHA256 $binary.FullName
            if ($LASTEXITCODE -ne 0) { throw "Signing failed for $($binary.Name)." }
            $signature = Get-AuthenticodeSignature -LiteralPath $binary.FullName
            if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ine $thumbprint) {
                throw "The publisher signature on $($binary.Name) could not be verified."
            }
        }
        $arguments += ('/Sfinagent=$q' + $tool + '$q sign /sha1 ' + $thumbprint +
            ' /fd SHA256 /tr ' + $timestamp + ' /td SHA256 $f')
    }
    $product = if ($Preview) { 'FinAgentStaffPreview' } else { 'FinAgentStaff' }
    $installer = Join-Path $output "$product-Setup-$($manifest.version)-win-x64.exe"
    if (Test-Path -LiteralPath $installer) { throw "Installer already exists. Archive it before rebuilding: $installer" }
    & $Compiler @arguments (Join-Path $PSScriptRoot 'installer.iss')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $installer -PathType Leaf)) {
        throw 'Inno Setup did not produce the installer.'
    }
    if (-not $Preview) {
        $signature = Get-AuthenticodeSignature -LiteralPath $installer
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ine $thumbprint) {
            throw 'The publisher signature on the installer could not be verified.'
        }
    }
    Get-FileHash -Algorithm SHA256 -LiteralPath $installer
} finally {
    if (-not $StageOnly) {
        $directory = (Resolve-Path -LiteralPath $stage).Path
        $base = (Resolve-Path -LiteralPath $output).Path
        if ((Split-Path -Parent $directory) -eq $base -and (Split-Path -Leaf $directory) -match '^staff-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $directory -Recurse -Force
        }
    }
}
