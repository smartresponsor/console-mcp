# Owner-managed release worktrees

Use the guarded Git worktree creator for writable linked worktrees. Raw Git
creation under a parent with a default ACL can produce unsafe Git metadata
even if the caller's umask is restrictive. The creator refuses a shared-writable
or default-ACL common Git directory or registration parent before Git creates a
branch. It checks the generated gitfile and its linked registration before
reporting success.

If a historical registration fails admission, inspect the exact checkout,
gitfile, common directory, registration and reciprocal pointers. Preserve ACLs
before a narrowly scoped repair; do not recursively change the shared checkout
or enable wildcard Git trust. A contaminated shared registration parent needs
separate maintenance before creating further linked worktrees there. If a
release build only needs an independent source copy, use an approved isolated
clone rather than an unadmitted linked checkout.

On Ubuntu Gold as the canonical owner, run:

    npm run build
    CONSOLE_GOLD_OWNER_WORKTREE_TEST=1 node --test tool/git-worktree-regression.mjs

The Gold test verifies refusal before refs or registrations change, then
verifies creation and Git-mutation admission after correcting the fixture ACL.
