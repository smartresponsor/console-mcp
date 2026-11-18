$ErrorActionPreference='Stop'
$h='ops/ubuntu/deployment/stage10-authorize-v2-validate.py'
$t='tool/stage10-v2-validate-fixture.py'
& /usr/bin/python3 -I -c 'import ast,pathlib,sys;[ast.parse(pathlib.Path(p).read_text()) for p in sys.argv[1:]];print("STAGE10_V2_VALIDATE_SYNTAX_PASS")' $h $t
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
& /usr/bin/python3 -I $t
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
$out=& /usr/bin/python3 -I $h --inspect 2>&1
if($LASTEXITCODE -eq 0 -or (($out | Out-String) -notmatch 'ADMIN_ROOT_SESSION_REQUIRED')){throw 'ADMIN_UID_BOUNDARY_FAILED'}
Write-Output 'ADMIN_UID_BOUNDARY_PASS'
Write-Output ('STAGE10_V2_VALIDATE_HELPER_SHA256='+((& sha256sum $h) -split ' ')[0])
Write-Output 'STAGE10_V2_VALIDATE_TEST_PASS'
