# Read-only storage planning for an admitted D: candidate; no install or cleanup.
$ErrorActionPreference='Stop'
$drive=Get-PSDrive -Name D -PSProvider FileSystem
[pscustomobject]@{drive='D';freeBytes=[int64]$drive.Free;freeMiB=[math]::Round($drive.Free/1MB,1)}|ConvertTo-Json -Compress
