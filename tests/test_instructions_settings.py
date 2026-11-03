"""Run the offline settings behavior checks during normal test discovery."""
import pathlib
import subprocess
import unittest


class InstructionsSettingsTests(unittest.TestCase):
    def test_settings_handlers(self):
        script = pathlib.Path(__file__).with_name("instructions_settings.mjs")
        result = subprocess.run(["node", "--test", str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
