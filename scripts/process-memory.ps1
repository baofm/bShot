param([Parameter(Mandatory=$true)][int]$RootProcessId)
$ErrorActionPreference = 'Stop'
$processes = @(Get-CimInstance Win32_Process)
. "$PSScriptRoot/lib/process-tree.ps1"
$ids = Get-DescendantProcessIds -ProcessSnapshot $processes -RootProcessId $RootProcessId
$memory = @{}
Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object { $memory[[int]$_.IDProcess] = $_ }
$result = @(foreach ($process in $processes) {
    if (-not $ids.Contains([int]$process.ProcessId)) { continue }
    $usage = $memory[[int]$process.ProcessId]
    if ($null -eq $usage) { continue }
    $role = if ($process.ProcessId -eq $RootProcessId) { 'host' } else { 'browser' }
    if ($process.CommandLine -match '--type=([^\s]+)') { $role = $Matches[1] }
    [pscustomobject]@{
        pid = [int]$process.ProcessId
        role = $role
        workingSet = [long]$usage.WorkingSet
        privateWorkingSet = [long]$usage.WorkingSetPrivate
        privateBytes = [long]$usage.PrivateBytes
        cpuSeconds = ([long]$process.KernelModeTime + [long]$process.UserModeTime) / 10000000
    }
})
ConvertTo-Json -InputObject $result -Compress
