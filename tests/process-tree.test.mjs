import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

test('Windows process tree excludes older unrelated processes whose parent PID was reused', { skip: process.platform !== 'win32' }, () => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', `
    . './scripts/lib/process-tree.ps1'
    $snapshot = @(
      [pscustomobject]@{ProcessId=40;ParentProcessId=30;CreationDate=[datetime]'2026-01-01T10:02:00'},
      [pscustomobject]@{ProcessId=30;ParentProcessId=20;CreationDate=[datetime]'2026-01-01T10:01:00'},
      [pscustomobject]@{ProcessId=10;ParentProcessId=1;CreationDate=[datetime]'2026-01-01T11:00:00'},
      [pscustomobject]@{ProcessId=50;ParentProcessId=20;CreationDate=[datetime]'2026-01-01T11:02:00'},
      [pscustomobject]@{ProcessId=20;ParentProcessId=10;CreationDate=[datetime]'2026-01-01T11:01:00'}
    )
    $ids = Get-DescendantProcessIds -ProcessSnapshot $snapshot -RootProcessId 10
    ConvertTo-Json -InputObject @($ids | Sort-Object) -Compress
  `], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [10,20,50])
})
