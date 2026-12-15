import unittest
from kv import parse_kv


class TestKvHidden(unittest.TestCase):
    def test_comments_and_multiple_equals(self):
        text = "  # leading comment\nurl=https://a.test/?x=1&y=2\n\nempty=\n"
        self.assertEqual(parse_kv(text), {"url": "https://a.test/?x=1&y=2", "empty": ""})


if __name__ == "__main__":
    unittest.main()
