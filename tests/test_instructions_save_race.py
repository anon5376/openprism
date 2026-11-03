"""Run the offline instruction save/reset race checks during test discovery."""
import pathlib
import subprocess
import unittest


class InstructionsSaveRaceTests(unittest.TestCase):
    def test_save_reset_races(self):
        script = pathlib.Path(__file__).with_name("instructions_save_race.mjs")
        result = subprocess.run(["node", "--test", str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
