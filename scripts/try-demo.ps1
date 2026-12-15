param()
. (Join-Path $PSScriptRoot 'tester-common.ps1')

Push-Location (Join-Path $PSScriptRoot '..')
try {
    Initialize-TesterWorkspace
    Write-Host 'Starting synthetic demo. Press Ctrl+C to stop.'
    $opened = $false
    & npm.cmd run demo:agent | ForEach-Object {
        if ($_ -like 'Synthetic state directory:*') {
            Write-Host 'Synthetic demo uses a temporary workspace.'
        } else { Write-Host $_ }
        if (-not $opened -and $_ -match '^Open (http://127\.0\.0\.1:\d+/#/close)$') {
            $url = $Matches[1]
            $opened = $true
            try { Start-Process $url } catch { Write-Host 'Copy the URL above into your browser.' }
            Write-Host '1. Review the three blockers on the Firm Close Board.'
            Write-Host '2. Open supplier case and inspect the draft before approving.'
            Write-Host '3. Process queued actions, simulate a reply, then load the unchanged and corrected statements.'
        }
    }
    if ($LASTEXITCODE -ne 0) { throw 'Demo stopped with an error. Copy the error above.' }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally { Pop-Location }

