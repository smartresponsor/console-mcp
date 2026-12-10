# Retained paired configuration after terminal rollback

Console MCP issue #392. The first-rollout contract (plan schema 1) still
requires no existing shared lease root or paired environment/drop-ins.

Plan schema 2 is available only to an authenticated guarded successor. It
covers the observed terminal-rollback layout: five of the six paired files
match the predecessor plan byte for byte; the Watchdog paired drop-in is
absent. Absence of the other files, foreign bytes, a replacement inode, an
active worker/watchdog, or a mismatched incumbent namespace reject preparation.
The new generation binds the exact predecessor journal, six file observations
and the incumbent's existing lease directory identity. The protected rollback
checkpoint stores the five original byte strings and the absent entry separately
from the generic Console override snapshot.

No publication takes place during the baseline observation. Prepare and
validate repeat the read-only check; validate uses the authenticated predecessor
archive rather than treating the newly prepared registry as its own predecessor.
The independent approval for the exact new candidate is still mandatory.

Under the existing cutover lock, journal intent, external fence and exact
runtime absence, the controller holds the existing kernel lock members
exclusively through each scoped publication. It refuses occupied members,
foreign members and unresolved barriers. The shared directory and lock members
are never removed or renamed on this route. Forward/rollback reconciliation
accepts only the exact old or new bytes, preflights the whole inventory before
effects, and supports retry after partial progress. Rollback restores the
five original files (and the absent Watchdog drop-in) before starting the
previous runtime. The replay hold and separate activation ticket still govern
all execution; this baseline does not grant activation authority.

## Qualification

Run `python3 -I -B tool/browsing-pair-retained-baseline-regression.py` in an
isolated checkout, plus the existing runtime, publication, checkpoint,
admission, terminal successor and recovery fixture suites. The new fixture
checks all six install and restore interruptions, foreign bytes, checkpoint
drift, lock contention, lock inode replacement, and a preserved recovery
barrier. No service or system configuration is modified by these fixtures.

Before merging, independently qualify the exact candidate on Linux with
authentic filesystem ACL and kernel semantics. The deployment owner should
later use a fresh admission and authorization bound to the new canonical SHA
and verify the real retained baseline and recovery in the separate deployment
stage. Do not reuse a previous approval or apply the fixture to the active
production unit.
