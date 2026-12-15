public final class Slugger {
  private Slugger() {}

  public static String toSlug(String input) {
    if (input == null) {
      return "";
    }
    return input.toLowerCase().replace(' ', '-');
  }
}
