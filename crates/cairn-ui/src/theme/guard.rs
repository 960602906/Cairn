//! 守卫测试：`crates/cairn-ui/src` 里，十六进制颜色只能写在主题模块。

use std::fs;
use std::path::Path;

/// 找出一行里写死的颜色：`0x` 后面 6 或 8 位、`#` 后面 6 或 8 位，
/// 以及带引号的 `"#fff"` 这种短写。不带引号的三四位多半是问题编号，不算。
fn hex_color(line: &str) -> Option<&str> {
    let starts = line.char_indices().filter_map(|(at, c)| match c {
        '#' => Some((at, at + 1)),
        '0' if line[at..].starts_with("0x") => Some((at, at + 2)),
        _ => None,
    });
    starts.into_iter().find_map(|(at, digits)| {
        // `0x6BFF_B8` 也要认出来；0x 常量后面还可以跟类型，例如 `0x6BFFB8u32`
        let number = line[at..].starts_with("0x");
        let rest = &line[digits..];
        let body = |c: char| c.is_ascii_hexdigit() || (number && c == '_');
        let end = rest.find(|c| !body(c)).unwrap_or(rest.len());
        let count = rest[..end].chars().filter(|c| *c != '_').count();
        let next = rest[end..].chars().next();
        let ends = number || !next.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '-');
        let quoted = line[..at].ends_with('"') && next == Some('"');
        let color = matches!(count, 6 | 8) || (!number && quoted && matches!(count, 3 | 4));
        (ends && color).then(|| &line[at..digits + end])
    })
}

fn scan(dir: &Path, found: &mut Vec<String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            scan(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            let source = fs::read_to_string(&path).unwrap();
            for (index, line) in source.lines().enumerate() {
                if let Some(color) = hex_color(line) {
                    found.push(format!("{}:{}: {color}", path.display(), index + 1));
                }
            }
        }
    }
}

#[test]
fn hex_colors_live_only_in_the_theme_module() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = Vec::new();
    scan(&src, &mut found);
    let theme = src.join("theme").display().to_string();
    let (inside, outside): (Vec<_>, Vec<_>) =
        found.into_iter().partition(|line| line.starts_with(&theme));
    // 主题模块里一处都没找到，说明扫描本身坏了
    assert!(inside.len() > 30, "只找到 {} 处", inside.len());
    assert!(
        outside.is_empty(),
        "颜色要写成主题令牌，不要写在组件里：\n{}",
        outside.join("\n")
    );
}

#[test]
fn recognizes_hex_colors() {
    for line in [
        "let color = rgb(0x6BFFB8);",
        "let color = rgb(0x6bff_b8);",
        "let color = rgba(0x6BFFB880);",
        "let color = 0x6BFFB8u32;",
        r##"let color = "#6BFFB8";"##,
        r##"let color = "#6BFFB880";"##,
        r##"let color = "#fff";"##,
    ] {
        assert!(hex_color(line).is_some(), "{line}");
    }
    for line in [
        "#[derive(Clone)]",
        "#[cfg(debug_assertions)]",
        "// gpui-kit 已知问题 #4598",
        "let mask = 0xFF;",
        "let address = 0x7FF6_1234_5678;",
        r##"let text = r#"added"#;"##,
    ] {
        assert!(hex_color(line).is_none(), "{line}");
    }
}
