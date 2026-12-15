import unittest
from kv import parse_kv


class TestKv(unittest.TestCase):
    def test_basic_and_equals_in_value(self):
        text = "# comment\n\nhost = localhost\ntoken = abc=123==\n"
        self.assertEqual(parse_kv(text), {"host": "localhost", "token": "abc=123=="})


if __name__ == "__main__":
    unittest.main()
