param([ValidateRange(1024, 65535)][int]$Port = 3443)
. (Join-Path $PSScriptRoot 'tester-common.ps1')

function Test-OfficePort {
    $socket = [Net.Sockets.TcpClient]::new()
    try {
        return $socket.ConnectAsync('127.0.0.1', $Port).Wait(200) -and $socket.Connected
    } catch { return $false }
    finally { $socket.Dispose() }
}

Push-Location (Join-Path $PSScriptRoot '..')
$trial = $null
$hostProcess = $null
$savedConfig = $env:FINAGENT_OFFICE_CONFIG
$failed = $false
try {
    if (Test-OfficePort) { throw "Port $Port is in use. Run npm run try:office -- -Port 3444 to pick another port." }
    Initialize-TesterWorkspace

    $tempParent = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName.TrimEnd('\')
    $trial = [IO.Directory]::CreateTempSubdirectory('finagent-tester-')
    $kit = Join-Path $trial.FullName 'acceptance-kit'
    Copy-Item -LiteralPath 'docs/acceptance-kit' -Destination $kit -Recurse
    $count = 0
    foreach ($line in Get-Content (Join-Path $kit 'SHA256SUMS.txt')) {
        if ($line -notmatch '^([A-Fa-f0-9]{64})\s+\*?([\w.-]+)$') { throw 'Invalid acceptance-kit manifest.' }
        if ((Get-FileHash -LiteralPath (Join-Path $kit $Matches[2])).Hash -ine $Matches[1]) {
            throw "Acceptance-kit hash mismatch for $($Matches[2]). Restore the original files and retry."
        }
        $count++
    }
    if ($count -ne 7) { throw 'Expected seven acceptance-kit checksums.' }
    Write-Host 'Acceptance kit verified (7 files).'

    $address = "https://127.0.0.1:$Port"
    $cert = Join-Path $trial.FullName 'trial-cert.pem'
    $key = Join-Path $trial.FullName 'trial-key.pem'
    $data = (New-Item -ItemType Directory (Join-Path $trial.FullName 'data')).FullName
    $rsa = [Security.Cryptography.RSA]::Create(2048)
    try {
        $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
            'CN=FinAgent loopback tester', $rsa, 'SHA256', [Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $san = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
        $san.AddIpAddress([Net.IPAddress]::Loopback)
        $request.CertificateExtensions.Add($san.Build())
        $now = [DateTimeOffset]::UtcNow
        $certificate = $request.CreateSelfSigned($now.AddMinutes(-5), $now.AddDays(1))
        try {
            [IO.File]::WriteAllText($cert, $certificate.ExportCertificatePem())
            [IO.File]::WriteAllText($key, $rsa.ExportPkcs8PrivateKeyPem())
        } finally { $certificate.Dispose() }
    } finally { $rsa.Dispose() }

    $env:FINAGENT_OFFICE_CONFIG = Join-Path $trial.FullName 'host.json'
    $cli = 'desktop/office-host.cjs'
    Invoke-TesterCommand node @($cli,'configure','tester-office',$data,$address,$cert,$key) 'Office configuration failed. Copy the error above.'
    Invoke-TesterCommand node @($cli,'certificate') 'The loopback test certificate is invalid.'
    $client = '29AAAAA0000A1Z5'
    $reviewer = Invoke-TesterCommand node @($cli,'users','enroll','reviewer-1','ca',$client,'--admin') 'Reviewer enrollment failed.'
    $associate = Invoke-TesterCommand node @($cli,'users','enroll','associate-1','associate',$client) 'Associate enrollment failed.'
    $associatePair = Invoke-TesterCommand node @($cli,'users','pair-code','Tester normal window') 'Associate pairing code failed.'
    $reviewerPair = Invoke-TesterCommand node @($cli,'users','pair-code','Tester private window') 'Reviewer pairing code failed.'

    # The packaged start command expects a bundled runtime. Start the same server
    # with the source checkout's checked Python and only disposable Office settings.
    $start = [Diagnostics.ProcessStartInfo]::new((Get-Command node).Source)
    $start.WorkingDirectory = (Get-Location).Path
    $start.ArgumentList.Add('-e')
    $start.ArgumentList.Add("const app = require('./server'); app.locals.checkLocalWorkspace().then(() => app.locals.startServer()).catch(error => { console.error(error.message); process.exit(1); });")
    foreach ($name in @($start.Environment.Keys)) {
        if ($name -notmatch '^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|SYSTEMDRIVE)$') {
            [void]$start.Environment.Remove($name)
        }
    }
    $start.Environment['AUTH_MODE'] = 'office'
    $start.Environment['DECISIONFORGE_SERVE_WEB'] = 'true'
    $start.Environment['DECISIONFORGE_TENANT'] = 'tester-office'
    $start.Environment['DECISIONFORGE_DATA_DIR'] = $data
    $start.Environment['DECISIONFORGE_OFFICE_ORIGIN'] = $address
    $start.Environment['DECISIONFORGE_OFFICE_CERT'] = $cert
    $start.Environment['DECISIONFORGE_OFFICE_KEY'] = $key
    $start.Environment['DECISIONFORGE_PYTHON'] = (Get-Command python).Source
    $hostProcess = [Diagnostics.Process]::Start($start)
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while (-not $hostProcess.HasExited -and [DateTime]::UtcNow -lt $deadline -and -not (Test-OfficePort)) {
        Start-Sleep -Milliseconds 200
    }
    if ($hostProcess.HasExited -or -not (Test-OfficePort)) {
        throw "Office could not start on port $Port. Copy the error above, or try another port if it is in use."
    }

    Write-Host "Open $address/sign-in"
    Write-Host "Normal window, associate-1 pairing code: $associatePair"
    Write-Host "Normal window, associate-1 sign-in key: $associate"
    Write-Host "Incognito or InPrivate window, reviewer-1 pairing code: $reviewerPair"
    Write-Host "Incognito or InPrivate window, reviewer-1 sign-in key: $reviewer"
    Write-Host 'Pair each window within 10 minutes. Keep these codes and keys out of logs and screenshots.'
    Write-Host "Import fixtures from $kit"
    Write-Host 'No administrator rights needed. Use the temporary certificate only for this exact loopback URL.'
    Write-Host 'Press Ctrl+C here to stop and delete this trial.'
    while (-not $hostProcess.WaitForExit(300)) {}
    if ($hostProcess.ExitCode -ne 0) { throw 'Office stopped with an error. Copy the error above.' }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    $failed = $true
} finally {
    if ($hostProcess) {
        if (-not $hostProcess.HasExited) {
            $hostProcess.Kill($true)
            $hostProcess.WaitForExit()
        }
        $hostProcess.Dispose()
    }
    $env:FINAGENT_OFFICE_CONFIG = $savedConfig
    if ($trial -and $trial.Parent.FullName -eq $tempParent -and $trial.Name.StartsWith('finagent-tester-')) {
        try {
            # .NET deletion still executes after PowerShell cancels pipeline output on Ctrl+C.
            [IO.Directory]::Delete($trial.FullName, $true)
            [Console]::WriteLine('Temporary office deleted.')
        } catch {
            [Console]::Error.WriteLine("Could not delete the temporary office at $($trial.FullName). Close the trial and remove that folder.")
            $failed = $true
        }
    }
    Pop-Location
}
if ($failed) { exit 1 }

