"""Offline check of persisted schema-v1 open-phase labels, not an operator."""
from pathlib import Path
import runpy
import unittest

producer = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                              "ops/ubuntu/deployment/browsing-pair-producer-transition.py"))
# Persisted journal spellings, independent of the producer's current constants.
historical_open = [
    "console-mcp-visible-worker.service:remove",
    "console-mcp-visible-worker.service:reload",
    "console-mcp-visible-worker.service:restore",
    "console-mcp-grants-web-worker.service:remove",
    "console-mcp-grants-web-worker.service:reload",
    "console-mcp-grants-web-worker.service:restore",
    "openai-repo-tunnel.service:remove",
    "openai-repo-tunnel.service:reload",
    "openai-repo-tunnel.service:restore",
    "console-mcp-watchdog.service:remove",
    "console-mcp-watchdog.service:reload",
    "console-mcp-watchdog.service:restore",
    "console-mcp-watchdog.timer:remove",
    "console-mcp-watchdog.timer:reload",
    "console-mcp-watchdog.timer:restore",
]


class HistoricalJournalTest(unittest.TestCase):
    def test_ordered_schema_v1_completion(self):
        self.assertEqual(list(producer["OPEN"]), historical_open)
        state = {"producerProgress": {"opened": list(historical_open), "openIntent": None}}
        self.assertIsNone(producer["complete"](state, "open"))

    def test_renamed_or_reordered_labels_do_not_count_as_completed(self):
        renamed = [*historical_open[:1], "console-mcp-visible-worker.service:renamed", *historical_open[2:]]
        reordered = [historical_open[1], historical_open[0], *historical_open[2:]]
        for opened in [renamed, reordered, historical_open[:-1]]:
            with self.subTest(opened=opened):
                state = {"producerProgress": {"opened": opened, "openIntent": None}}
                with self.assertRaisesRegex(RuntimeError, r"^PRODUCER_INCOMPLETE:open$"):
                    producer["complete"](state, "open")

    def test_retained_intent_is_not_complete(self):
        state = {"producerProgress": {"opened": list(historical_open), "openIntent": historical_open[-1]}}
        with self.assertRaisesRegex(RuntimeError, r"^PRODUCER_INCOMPLETE:open$"):
            producer["complete"](state, "open")


if __name__ == "__main__":
    unittest.main()
