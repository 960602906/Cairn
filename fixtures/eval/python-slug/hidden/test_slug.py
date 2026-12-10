import unittest
from slug import slugify

class SlugTest(unittest.TestCase):
    def test_slug(self):
        self.assertEqual(slugify("Hello,  World!"), "hello-world")
        self.assertEqual(slugify("--A__b--"), "a-b")

if __name__ == "__main__":
    unittest.main()
