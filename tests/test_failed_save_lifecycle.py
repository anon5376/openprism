"""Run offline failed-save UI lifecycle checks in normal test discovery."""
import pathlib
import subprocess
import unittest


class FailedSaveLifecycleTests(unittest.TestCase):
    def test_failed_save_lifecycle(self):
        script = pathlib.Path(__file__).with_name("failed_save_lifecycle.mjs")
        result = subprocess.run(["node", "--test", str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
