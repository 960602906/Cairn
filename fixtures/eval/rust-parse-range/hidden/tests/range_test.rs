use parse_range::parse_range;

#[test]
fn parses_single_and_pair_ranges() {
    assert_eq!(parse_range("7"), Ok((7, 7)));
    assert_eq!(parse_range(" 10 - 20 "), Ok((10, 20)));
    assert_eq!(parse_range("20-10"), Err("invalid range"));
    assert_eq!(parse_range("abc"), Err("invalid range"));
    assert_eq!(parse_range(""), Err("invalid range"));
}
