"""Check separator keyboard behavior in normal unittest discovery."""
from html.parser import HTMLParser
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parent.parent


class SeparatorParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.separator = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get("id") == "split":
            self.separator = attrs


class KeyboardSplitterTests(unittest.TestCase):
    def test_separator_is_focusable_and_describes_the_controlled_pane(self):
        parser = SeparatorParser()
        parser.feed((ROOT / "app/web/src/index.html").read_text(encoding="utf-8"))
        self.assertIsNotNone(parser.separator)
        self.assertEqual(parser.separator.get("role"), "separator")
        self.assertEqual(parser.separator.get("aria-orientation"), "vertical")
        self.assertEqual(parser.separator.get("tabindex"), "0")
        self.assertTrue(parser.separator.get("aria-label"))
        self.assertEqual(parser.separator.get("aria-controls"), "right")

    def test_keyboard_and_pointer_behavior(self):
        result = subprocess.run(["node", "--test", str(ROOT / "tests/keyboard_splitter.mjs"),
                                 str(ROOT / "tests/splitter_responsive.mjs")],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
