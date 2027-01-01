# Private Git facade candidate
The existing Console compiled owner Git runtime is the sole execution location.
Git Facade maps its exact 37 canonical owner tools to Git-prefixed names. The
five historical repo names remain valid only inside the owner runtime, and the
legacy Gold/Silver routes are unchanged. Documentating tools remain excluded.
No generic shell, wildcard dispatch, remote discovery, or retries are added.

Owner deployment requires two dedicated groups, distinct facade/tunnel users,
and a separate credential from all Console and OpenAI Tunnel credentials.
Owner runtime runs as the site owner, with the existing protected site root and
owner routing. The new opt-in GIT_OWNER_PRIVATE_PROFILE=1 requires
NET282_OWNER_ACCESS=1, NET282_SOCKET_PATH=/run/git-owner/mcp.sock and
LoadCredential=git-owner-token:<owner-provisioned source>; raw bearer environment
is rejected. NET282_POLICY_ROOT refers to the immutable Console source release;
NET282_TRANSCRIPT_DIR is a separately owner-writable journal. Socket parent
0710, owner UID and backend group; socket 0660. The facade UID belongs to the
backend group and has primary dedicated frontend group. Its socket parent is
0710, socket 0660; the tunnel UID belongs only to the frontend group. Facade
entrypoint dist/engine/git-facade-main.js receives numeric GIT_BACKEND_GID and
GIT_TUNNEL_GID, LoadCredential=git-owner-token from the same source, and reads
no repository data itself. Tunnel route /mcp/git; no TCP listener. Credentials
are 64 lower-case hex bytes, no newline, exact systemd credential custody.
Tunnel API key is independent and never given to either Git process.
Sandbox facade/tunnel from owner workspace; owner execution service must
retain canonical workspace and Git custody checks and have no other writable
host paths except its runtime and journal.

Control owner native commissioning is not established: observed workspace and
repository directories (including .git) 0775 without required sticky/setgid
or private metadata; setfacl absent. Per-repository owner custody remediation
and verification are separate and must not be replaced with broad chmod/chown
or Git safe.directory trust grants. Existing signing/remote credentials are
unconfigured. Do not activate owner writes until protected synthetic
repository proof and actual per-repository audit are complete.
