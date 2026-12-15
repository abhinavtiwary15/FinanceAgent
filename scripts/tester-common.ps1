$ErrorActionPreference = 'Stop'

function Invoke-TesterCommand {
    param([string]$Program, [string[]]$Arguments, [string]$Fix)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw $Fix }
}

function Initialize-TesterWorkspace {
    if (-not $IsWindows) { throw 'Run this trial in PowerShell 7 on Windows.' }
    foreach ($tool in 'node', 'npm.cmd', 'python') {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
            throw "Cannot find $tool. Install Node.js 24 LTS and Python 3.12, add them to PATH, and reopen PowerShell."
        }
    }
    $nodeVersion = & node --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v24\.') {
        throw "Node.js 24 is required (found $nodeVersion). Install Node.js 24 LTS and reopen PowerShell."
    }
    $pythonInfo = & python -c "import sys, sqlite3; print('.'.join(map(str, sys.version_info[:3]))); print(sqlite3.sqlite_version)"
    if ($LASTEXITCODE -ne 0 -or $pythonInfo[0] -notmatch '^3\.12\.') {
        throw 'Python 3.12 with sqlite3 is required. Install the official Python 3.12 build, enable PATH, and reopen PowerShell.'
    }
    $nodeSqlite = & node -e "const db = new (require('node:sqlite').DatabaseSync)(':memory:'); console.log(db.prepare('select sqlite_version() as version').get().version)"
    if ($LASTEXITCODE -ne 0 -or -not $nodeSqlite) {
        throw 'Node SQLite is unavailable. Reinstall the official Node.js 24 build.'
    }
    foreach ($version in $nodeSqlite, $pythonInfo[1]) {
        if ([version]$version -lt [version]'3.37.0') {
            throw "SQLite $version is too old. Reinstall the official Node.js 24 and Python 3.12 builds (SQLite 3.37+ required)."
        }
    }
    foreach ($directory in (Get-Location).Path, [IO.Path]::GetTempPath()) {
        $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($directory))
        if ($drive.AvailableFreeSpace -lt 2GB) {
            throw "Free at least 2 GB on $($drive.Name) before trying again."
        }
    }
    Write-Host "Ready. Node $nodeVersion, Python $($pythonInfo[0]), SQLite $nodeSqlite (Node) and $($pythonInfo[1]) (Python), at least 2 GB free."

    $lock = (Get-FileHash package-lock.json).Hash
    $stamp = 'node_modules/.tester-lock'
    if (-not (Test-Path $stamp) -or (Get-Content $stamp -Raw).Trim() -ne $lock) {
        Invoke-TesterCommand npm.cmd @('ci') 'Could not install Node packages. Check internet access and retry.'
        Set-Content -LiteralPath $stamp -Value $lock
    } else {
        & npm.cmd ls --depth=0 --silent *> $null
        if ($LASTEXITCODE -ne 0) {
            Invoke-TesterCommand npm.cmd @('ci') 'Could not repair Node packages. Check internet access and retry.'
            Set-Content -LiteralPath $stamp -Value $lock
        } else { Write-Host 'Node packages already installed.' }
    }

    & python -m pip install --dry-run --no-index --disable-pip-version-check -r pipeline/requirements.txt *> $null
    if ($LASTEXITCODE -ne 0) {
        $pipArgs = @('-m','pip','install','-r','pipeline/requirements.txt')
        $inVenv = & python -c "import sys; print(sys.prefix != sys.base_prefix)"
        if ($inVenv -eq 'False') { $pipArgs += '--user' }
        Invoke-TesterCommand python $pipArgs 'Could not install Python packages. Check internet access and run python -m ensurepip --upgrade if pip is missing.'
    } else { Write-Host 'Python requirements already satisfied.' }

    $inputs = @(Get-ChildItem src,public -Recurse -File)
    $inputs += Get-ChildItem -File -Path index.html,package.json,package-lock.json,vite.config.*
    $buildKey = (Get-FileHash -LiteralPath ($inputs.FullName | Sort-Object) | ForEach-Object {
        $_.Path + '=' + $_.Hash
    }) -join [Environment]::NewLine
    $buildStamp = 'dist/.tester-inputs'
    if (-not (Test-Path dist/index.html) -or -not (Test-Path $buildStamp) -or
        (Get-Content $buildStamp -Raw).TrimEnd() -ne $buildKey) {
        Invoke-TesterCommand npm.cmd @('run','build') 'Frontend build failed. Copy the build error from this terminal.'
        Set-Content -LiteralPath $buildStamp -Value $buildKey
    } else { Write-Host 'Frontend build is current.' }
}

