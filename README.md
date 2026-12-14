# Loop Facade — standalone source seed

Canonical path: `mcp/facade/loop`. Display name: **Loop Facade**. This branch has an independent root tree and retains original Console Git ancestry through extraction parent `acac09fb939d0b7c74a8e6e1cdf01701d65e0ae7`. Do not merge this branch into Console master. No second Console runtime is included in this checkout.

The original seven-tool initial manifest is unchanged (blob `6b49d1f5627a23d16613d1693b63e6fa4f072c52`). The full pinned Console admission snapshot is copied as inert verification evidence, not a live authorization policy (source commit `bf8fd99d1649a05140d4a506891a84f945233a09`, blob `b0adf7e4c3fbe73eda51c03406a89027dc4989cc`). Run `npm test` or `node verify-manifest.mjs` with Node >=22.18.0; no dependency installation required. The test checks the snapshot's Git blob hash, exact names, atomic admission and unpublished boundary.

This is not a registered endpoint or a complete client contract. No server, handler, credential, orchestration, deployment, or Release Broker. Existing /mcp/looping remains unchanged. Production authority remains with Console. #641/#645 govern remaining caller inventory, qualification, transport and rollback.
