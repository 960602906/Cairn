public final class SluggerTest {
  public static void main(String[] args) {
    assertEq("", Slugger.toSlug(null));
    assertEq("", Slugger.toSlug("   ---  "));
    assertEq("hello-world-2", Slugger.toSlug("  Hello, World!! 2 "));
    assertEq("foo-bar", Slugger.toSlug("foo___bar---"));
  }

  private static void assertEq(String expected, String actual) {
    if (!expected.equals(actual)) {
      throw new AssertionError("expected=" + expected + " actual=" + actual);
    }
  }
}
