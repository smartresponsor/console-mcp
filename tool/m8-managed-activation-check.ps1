$ErrorActionPreference='Stop'
$env:TMPDIR='/tmp'
$tests=@('tool/m8-managed-activation-regression.py','ops/ubuntu/deployment/release-policy-cas-regression.py','tool/validation-retirement-regression.py','tool/browsing-pair-activation-admission-regression.py','tool/browsing-pair-deployment-routing-regression.py','tool/browsing-pair-canonical-derive-regression.py','tool/browsing-pair-host-namespace-alias-regression.py')
foreach($t in $tests) {
  Write-Output "TEST: $t"
  & /usr/bin/python3 -I -B $t
  if ($LASTEXITCODE -ne 0) { throw "FAILED: $t" }
}
Write-Output 'M8_MANAGED_ACTIVATION_REGRESSION_WAVE_PASS'
$review=@('ops/ubuntu/deployment/release-broker.py','ops/ubuntu/deployment/release-policy-cas.py','ops/ubuntu/deployment/release-owner-provision.py','ops/ubuntu/deployment/deploy.py','ops/ubuntu/deployment/browsing-pair-root-session.py','ops/ubuntu/deployment/browsing-pair-activation-admission.py','ops/ubuntu/deployment/release-policy-cas-regression.py','tool/validation-retirement-regression.py','tool/m8-managed-activation-regression.py','tool/m8-managed-activation-check.ps1','tool/browsing-pair-activation-admission-regression.py')
& /usr/bin/sha256sum @review
if ($LASTEXITCODE -ne 0) { throw 'REVIEW_HASH_FAILED' }
& /usr/bin/sha256sum ops/ubuntu/deployment/browsing-pair-independent-witness.py tool/browsing-pair-host-namespace-alias-regression.py
if ($LASTEXITCODE -ne 0) { throw 'NATIVE_HASH_FAILED' }
