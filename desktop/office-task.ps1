[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidateSet('Register','Inspect','Start','Status','Stop','Remove')][string]$Action,
    [string]$ConfigPath = $(if ($env:FINAGENT_OFFICE_CONFIG) { $env:FINAGENT_OFFICE_CONFIG }
        else { Join-Path $env:LOCALAPPDATA 'FinAgentOffice\host.json' }),
    [string]$Operator = [Security.Principal.WindowsIdentity]::GetCurrent().Name
)

$ErrorActionPreference = 'Stop'
$profile = (Resolve-Path -LiteralPath $ConfigPath).Path
$node = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'runtime\node\node.exe')).Path
$entry = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'app\scripts\office-host.cjs')).Path
$digest = [Security.Cryptography.SHA256]::Create()
try {
    $hash = [BitConverter]::ToString($digest.ComputeHash([Text.Encoding]::UTF8.GetBytes($profile.ToLowerInvariant())))
    $task = 'FinAgent Office ' + $hash.Replace('-', '').Substring(0, 16)
} finally { $digest.Dispose() }

function Invoke-OfficeCommand($command) {
    $old = $env:FINAGENT_OFFICE_CONFIG
    try {
        $env:FINAGENT_OFFICE_CONFIG = $profile
        & $node $entry $command
        if ($LASTEXITCODE -ne 0) { throw "Office $command returned exit $LASTEXITCODE." }
    } finally { $env:FINAGENT_OFFICE_CONFIG = $old }
}

function New-OfficeStartupDefinition {
    $launch = New-ScheduledTaskAction -Execute $node -Argument ('"{0}" background "{1}"' -f $entry, $profile) -WorkingDirectory $PSScriptRoot
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $trigger.Delay = 'PT30S'
    $principal = New-ScheduledTaskPrincipal -UserId $Operator -LogonType S4U -RunLevel Limited
    $policy = @{
        MultipleInstances = 'IgnoreNew'; StartWhenAvailable = $true; RestartCount = 3
        RestartInterval = (New-TimeSpan -Minutes 1); ExecutionTimeLimit = (New-TimeSpan -Seconds 0)
        AllowStartIfOnBatteries = $true
        DontStopIfGoingOnBatteries = $true
    }
    return @{
        TaskName = $task; Action = $launch; Trigger = $trigger; Principal = $principal
        Settings = (New-ScheduledTaskSettingsSet @policy)
        Description = 'Runs the configured FinAgent office host at Windows startup.'
    }
}

function Show-PowerSettings($settings) {
    $settings | Select-Object DisallowStartIfOnBatteries,StopIfGoingOnBatteries
}

if ($Action -eq 'Inspect') {
    $definition = New-OfficeStartupDefinition
    Show-PowerSettings $definition.Settings | ConvertTo-Json -Compress
    return
}

$registered = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
switch ($Action) {
    'Register' {
        if ($registered) { throw "This office auto-start task already exists: $task" }
        $definition = New-OfficeStartupDefinition
        if ($PSCmdlet.ShouldProcess($task, "Register startup task for $Operator")) {
            try {
                Register-ScheduledTask @definition | Out-Null
            } catch {
                if ($_.CategoryInfo.Category -eq 'PermissionDenied') {
                    throw 'Windows denied startup task registration. Run this command from an administrator PowerShell.'
                }
                throw
            }
            Write-Output "Registered $task"
        }
    }
    'Start' {
        if (-not $registered) { throw "No startup task exists for this office: $task" }
        if ($PSCmdlet.ShouldProcess($task, 'Start office task')) { Start-ScheduledTask -TaskName $task }
    }
    'Status' {
        if ($registered) {
            $registered | Select-Object TaskName,State
            Show-PowerSettings $registered.Settings | Format-List
            Get-ScheduledTaskInfo -TaskName $task | Select-Object LastRunTime,LastTaskResult
        } else { Write-Output "No startup task exists for this office: $task" }
        Invoke-OfficeCommand 'status'
    }
    'Stop' {
        if ($PSCmdlet.ShouldProcess($task, 'Request graceful office shutdown')) { Invoke-OfficeCommand 'stop' }
    }
    'Remove' {
        if (-not $registered) { throw "No startup task exists for this office: $task" }
        if ($registered.State -eq 'Running') { throw 'Stop the office before removing its startup task.' }
        if ($PSCmdlet.ShouldProcess($task, 'Remove office startup task')) {
            Unregister-ScheduledTask -TaskName $task -Confirm:$false
        }
    }
}
