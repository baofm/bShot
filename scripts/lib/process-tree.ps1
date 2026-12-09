function Get-DescendantProcessIds {
    param([object[]]$ProcessSnapshot, [int]$RootProcessId)
    $byId = @{}
    foreach ($process in $ProcessSnapshot) { $byId[[int]$process.ProcessId] = $process }
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($RootProcessId)
    do {
        $added = $false
        foreach ($process in $ProcessSnapshot) {
            $parentId = [int]$process.ParentProcessId
            if (-not $ids.Contains($parentId)) { continue }
            $parent = $byId[$parentId]
            # A parent PID can be reused after its original process exits.
            # A child older than that PID's current owner belongs to another tree.
            if ($null -eq $parent -or $process.CreationDate -lt $parent.CreationDate) { continue }
            if ($ids.Add([int]$process.ProcessId)) { $added = $true }
        }
    } while ($added)
    return ,$ids
}
