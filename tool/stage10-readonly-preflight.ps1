$ErrorActionPreference='Stop'
$sha='eb5e062023cb40341fc75b56ce26524a9a529f16'
$rollback='df90d4706bf3c476ddcf9ef6ba09f6be039d8fec'
$checkpoint='20261118T220646Z-bde7303509364deaacbf1ed94d5c793e'
$registry='/opt/console-mcp-deploy/registry.json'
$data=Get-Content -LiteralPath $registry -Raw | ConvertFrom-Json
if($data.candidate -ne $sha -or $data.sourceSHA -ne $sha -or $data.rollback -ne $rollback -or $data.checkpoint -ne $checkpoint -or $data.oldPid -ne 715459){throw 'REGISTRY_BINDING_DRIFT'}
$status=@{}
foreach($line in (& systemctl show console-mcp.service -p MainPID -p ActiveState -p NRestarts -p BindReadOnlyPaths --no-pager)){if($line -match '^([^=]+)=(.*)$'){$status[$Matches[1]]=$Matches[2]}}
if($status['MainPID'] -ne '715459' -or $status['ActiveState'] -ne 'active' -or $status['NRestarts'] -ne '0'){throw 'PRODUCTION_RUNTIME_DRIFT'}
$bindings=@($status['BindReadOnlyPaths'] -split ' ' | Where-Object {$_ -match ':\/home\/alex\/smartresponse\/mcp\/console-mcp\/dist(?::[^ ]+)?$'})
Write-Output ('OBSERVED_PRODUCTION_BINDINGS='+($status['BindReadOnlyPaths']))
Write-Output ('MATCHED_DIST_BINDINGS='+($bindings -join ';'))
if($bindings.Count -ne 1 -or -not $bindings[0].StartsWith('/opt/console-mcp-deploy/releases/'+$rollback+'/')){throw 'PRODUCTION_RELEASE_BINDING_DRIFT'}
$verifier=@'
import pathlib, runpy, json
base=pathlib.Path('/opt/console-mcp-deploy')
verify=runpy.run_path(str(base/'deploy.py'),run_name='stage10_readonly')['verify']
sha='eb5e062023cb40341fc75b56ce26524a9a529f16'
old='df90d4706bf3c476ddcf9ef6ba09f6be039d8fec'
result={}
for role,s in (('candidate',sha),('rollback',old)):
    r=verify(base/'releases'/s)
    assert r['sourceCommit']==s
    result[role]={'sha':s,'files':len(r['files']),'fingerprint':r['buildFingerprint']}
print(json.dumps(result,sort_keys=True))
'@
$tmp = & /usr/bin/python3 -I -c $verifier
if($LASTEXITCODE -ne 0){throw 'SEALED_PROVENANCE_FAILED'}
Write-Output ('SEALED_RELEASES='+$tmp)
Write-Output ('REGISTRY_BINDING='+($data | Select-Object candidate,rollback,sourceSHA,oldPid,checkpoint | ConvertTo-Json -Compress))
Write-Output ('PRODUCTION_PID='+$status['MainPID'])
Write-Output ('PRODUCTION_BIND='+$bindings[0])
Write-Output 'STAGE10_READ_ONLY_PREFLIGHT_PASS'
