import unittest
from text import normalize
from app import key

class RefactorTest(unittest.TestCase):
    def test_normalize(self):
        self.assertEqual(normalize("  A "), "a")
        self.assertEqual(key("  B "), "b")

if __name__ == "__main__":
    unittest.main()
