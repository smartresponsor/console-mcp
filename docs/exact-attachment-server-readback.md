# Exact attachment server receipt boundary

The existing Draft tool (#675) proves browser-selected File bytes and composer
identity. It intentionally reports server_upload_verified=false. This change
adds an internal verifier for a future independently qualified Console CDP
upload-acknowledgement/readback observer. It requires a fresh same-target,
chat, frame, loader and selection-bound authenticated network exchange,
server-issued file identity, complete successful upload acknowledgement,
then a distinct noncached, nonredirected, complete server readback whose bytes
hash exactly to the selected SHA-256 and length. It returns metadata only.

No public MCP input accepts these observations. The normalized structures
must come from a trusted executor-side observer, never an uploaded file, UI
chip, echoed request hash, user-provided JSON, or Loop model. The test uses
synthetic contract URLs, not real ChatGPT API claims. No production endpoint
or server response schema has been established in the current source, so no
production adapter is wired. Existing exact attachment Submit remains denied.
No live upload, auto-retry, additional public tool, or server interaction is
performed by this verifier. Only integrate after observing and qualifying
the actual authenticated server response/readback contract; if the service
cannot expose independently verified bytes or checksum, stay fail-closed.
