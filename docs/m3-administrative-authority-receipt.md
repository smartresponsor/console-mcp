# Exact administrative prepare evidence

Historical v2 authorizers inspected the actual prepare controller receipt, not just a successful status flag. The current broker now validates this receipt before accepting a prepared generation and again at validate admission and predispatch. A mismatch after prepare preserves the controller output and enters review_required. A validate mismatch before dispatch denies the controller; no automatic retry. Durable transaction reads are bounded, reject hardlinks and duplicate/nonfinite JSON, and retain exact transaction ID checks.

This is not administrative policy provisioning. Existing CAS and policy generation checks remain separate. Source provenance against a fresh remote inventory, installed operator/root custody, exact incumbent and sandbox attestation, and historical administrative tip closure still require review. No dated administrative scripts were executed or restored.
