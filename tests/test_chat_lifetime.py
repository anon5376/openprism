"""Run the offline chat lifetime behavior checks during test discovery."""
import pathlib
import subprocess
import unittest


class ChatLifetimeTests(unittest.TestCase):
    def test_chat_lifetime(self):
        script = pathlib.Path(__file__).with_name("chat_lifetime.mjs")
        result = subprocess.run(["node", "--test", str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
