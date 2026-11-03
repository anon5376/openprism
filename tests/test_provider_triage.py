"""Run offline provider-settings behavior checks during test discovery."""
import pathlib
import subprocess
import unittest


class ProviderTriageTests(unittest.TestCase):
    def test_provider_settings(self):
        script = pathlib.Path(__file__).with_name("provider_triage.mjs")
        result = subprocess.run(["node", "--test", str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
