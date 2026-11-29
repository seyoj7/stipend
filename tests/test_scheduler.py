import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import Mock, patch


class SchedulerDecisionsTest(unittest.TestCase):
    def setUp(self):
        requests = types.ModuleType("requests")
        requests.post = Mock()
        for name in ("Timeout", "ConnectionError", "RequestException", "JSONDecodeError"):
            setattr(requests, name, type(name, (Exception,), {}))
        dotenv = types.ModuleType("dotenv")
        dotenv.load_dotenv = Mock()
        filename = Path(__file__).parents[1] / "stipend-scheduler" / "scheduler.py"
        spec = importlib.util.spec_from_file_location("scheduler_under_test", filename)
        self.scheduler = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, {"requests": requests, "dotenv": dotenv}):
            spec.loader.exec_module(self.scheduler)
        self.scheduler.log = Mock()
        self.requests = requests

    def response(self, status, decisions):
        self.requests.post.return_value = types.SimpleNamespace(
            status_code=status, json=lambda: {"decisions": decisions}
        )
        return self.scheduler.run_once("https://example.invalid/api?action=run", "test-token")

    def test_skip_and_flag_are_successful_reviews(self):
        result = self.response(200, [{"decision": decision} for decision in ("paid", "blocked", "skipped", "flagged")])
        self.assertEqual(result, "success")
        self.assertIn("skipped=1, flagged=1", self.scheduler.log.call_args_list[0].args[0])

    def test_failed_model_review_is_a_failure_without_immediate_retry(self):
        self.assertEqual(self.response(200, [{"decision": "error", "reason": "llm_review_failed"}]), "failure")
        self.assertEqual(self.requests.post.call_count, 1)

    def test_existing_auth_and_busy_handling_is_preserved(self):
        self.assertEqual(self.response(401, []), "unauthorized")
        self.assertEqual(self.response(409, []), "skipped")

    def test_unknown_outcome_is_rejected(self):
        self.assertEqual(self.response(200, [{"decision": "approve"}]), "failure")


if __name__ == "__main__":
    unittest.main()
