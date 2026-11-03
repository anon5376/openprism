"""Run PDF fit behavior checks in normal unittest discovery."""
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parent.parent


class PdfFitTests(unittest.TestCase):
    def test_pdf_fit_and_manual_zoom(self):
        result = subprocess.run(["node", "--test", str(ROOT / "tests/pdf_fit.mjs")],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
