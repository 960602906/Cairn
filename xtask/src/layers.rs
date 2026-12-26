//! 分层检查：工作区的 crate 之间只能有 `docs/roadmap.md`"架构原则"里允许的依赖。

use serde_json::Value;

/// 一个 crate 可以依赖什么。
struct Rule {
    name: &'static str,
    /// 可以依赖的工作区 crate，写在哪种依赖里都行
    deps: &'static [&'static str],
    /// 只能写在 `[dev-dependencies]` 里的工作区 crate
    dev_deps: &'static [&'static str],
    /// 不许直接依赖的外部包，写 crates.io 上的包名
    banned: &'static [&'static str],
}

/// 产品 crate 的默认值：测试时可以用假数据。
const PRODUCT: Rule = Rule {
    name: "",
    deps: &[],
    dev_deps: &["cairn-testkit"],
    banned: &[],
};

/// 最下面两个 crate 和只用于开发的 crate 的默认值。
const PLAIN: Rule = Rule {
    dev_deps: &[],
    ..PRODUCT
};

/// 规则表，从上层到下层排列，每个 crate 只能依赖排在它后面的。
/// 没有登记的 crate 一律失败。改这里之前先改 `docs/roadmap.md`。
const RULES: &[Rule] = &[
    // 只用于开发，不被任何 crate 依赖
    Rule {
        name: "xtask",
        ..PLAIN
    },
    Rule {
        name: "cairn-gallery",
        deps: &[
            "cairn-ui",
            "cairn-testkit",
            "cairn-protocol",
            "cairn-process",
        ],
        ..PLAIN
    },
    Rule {
        name: "cairn-bench",
        deps: &[
            "cairn-ui",
            "cairn-session",
            "cairn-agent",
            "cairn-model",
            "cairn-tools",
            "cairn-mcp",
            "cairn-policy",
            "cairn-changes",
            "cairn-store",
            "cairn-testkit",
            "cairn-protocol",
            "cairn-process",
        ],
        ..PLAIN
    },
    // 产品：组装各层，所以可以跨层
    Rule {
        name: "cairn",
        deps: &[
            "cairn-ui",
            "cairn-session",
            "cairn-agent",
            "cairn-model",
            "cairn-tools",
            "cairn-mcp",
            "cairn-policy",
            "cairn-changes",
            "cairn-store",
            "cairn-protocol",
            "cairn-process",
        ],
        ..PRODUCT
    },
    // 产品：各层，只能依赖图里的下一层
    Rule {
        name: "cairn-ui",
        deps: &["cairn-session", "cairn-protocol"],
        // 界面线程里不能有数据库调用
        banned: &["rusqlite"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-session",
        deps: &["cairn-agent", "cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-agent",
        deps: &[
            "cairn-model",
            "cairn-tools",
            "cairn-mcp",
            "cairn-policy",
            "cairn-changes",
            "cairn-store",
            "cairn-protocol",
            "cairn-process",
        ],
        ..PRODUCT
    },
    // 同一层，互相不依赖
    Rule {
        name: "cairn-model",
        deps: &["cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-tools",
        deps: &["cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-mcp",
        deps: &["cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-policy",
        deps: &["cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-changes",
        deps: &["cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    Rule {
        name: "cairn-store",
        deps: &["cairn-protocol", "cairn-process"],
        ..PRODUCT
    },
    // 只用于开发，供上面各层的测试使用
    Rule {
        name: "cairn-testkit",
        deps: &["cairn-protocol", "cairn-process"],
        ..PLAIN
    },
    // 最下面两个，不依赖任何层
    Rule {
        name: "cairn-protocol",
        ..PLAIN
    },
    Rule {
        name: "cairn-process",
        ..PLAIN
    },
];

/// 检查 `cargo metadata --no-deps` 的输出，返回全部违规；空列表就是通过。
/// 读不懂输出时返回错误，不当作通过。
pub fn violations(metadata: &Value) -> Result<Vec<String>, String> {
    let packages = array(metadata, "packages")?;
    if packages.is_empty() {
        return Err("cargo metadata 里一个 crate 都没有".into());
    }
    let mut found = Vec::new();
    for package in packages {
        let name = string(package, "name")?;
        let Some(rule) = RULES.iter().find(|rule| rule.name == name) else {
            found.push(format!("{name}：没有在规则表里登记"));
            continue;
        };
        for dep in array(package, "dependencies")? {
            if let Some(reason) = violation(rule, dep)? {
                found.push(format!("{name} → {}：{reason}", string(dep, "name")?));
            }
        }
    }
    Ok(found)
}

fn violation(rule: &Rule, dep: &Value) -> Result<Option<&'static str>, String> {
    // 依赖改名后，name 仍是原来的包名
    let name = string(dep, "name")?;
    // 本地目录的依赖没有来源，crates.io 和 git 的都有
    let local = field(dep, "source")?.is_null();
    let dev = field(dep, "kind")?.as_str() == Some("dev");
    Ok(if !local {
        rule.banned
            .contains(&name)
            .then_some("不许直接依赖这个外部包")
    } else if rule.deps.contains(&name) || (dev && rule.dev_deps.contains(&name)) {
        None
    } else if rule.dev_deps.contains(&name) {
        Some("只能写在 [dev-dependencies] 里")
    } else {
        Some("架构图不允许这条依赖")
    })
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a Value, String> {
    value
        .get(key)
        .ok_or_else(|| format!("cargo metadata 里缺少 {key}"))
}

fn string<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    field(value, key)?
        .as_str()
        .ok_or_else(|| format!("cargo metadata 里的 {key} 不是字符串"))
}

fn array<'a>(value: &'a Value, key: &str) -> Result<&'a [Value], String> {
    field(value, key)?
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| format!("cargo metadata 里的 {key} 不是数组"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// 只有一个 crate、一条依赖的工作区
    fn check_one(name: &str, dep: Value) -> Vec<String> {
        let metadata = json!({ "packages": [{ "name": name, "dependencies": [dep] }] });
        violations(&metadata).unwrap()
    }

    fn local(name: &str) -> Value {
        json!({ "name": name, "source": null, "kind": null })
    }

    fn local_dev(name: &str) -> Value {
        json!({ "name": name, "source": null, "kind": "dev" })
    }

    fn external(name: &str) -> Value {
        json!({
            "name": name,
            "source": "registry+https://github.com/rust-lang/crates.io-index",
            "kind": null,
        })
    }

    #[test]
    fn allowed_edges_pass() {
        assert!(check_one("cairn-ui", local("cairn-session")).is_empty());
        assert!(check_one("cairn", local("cairn-store")).is_empty());
        assert!(check_one("cairn-model", local_dev("cairn-testkit")).is_empty());
        assert!(check_one("cairn-store", external("rusqlite")).is_empty());
    }

    #[test]
    fn upward_edge_fails() {
        let expected = ["cairn-protocol → cairn-ui：架构图不允许这条依赖"];
        assert_eq!(check_one("cairn-protocol", local("cairn-ui")), expected);
        // 写成测试依赖也不行
        assert_eq!(check_one("cairn-protocol", local_dev("cairn-ui")), expected);
    }

    #[test]
    fn sibling_and_layer_skipping_edges_fail() {
        assert_eq!(check_one("cairn-tools", local("cairn-policy")).len(), 1);
        assert_eq!(check_one("cairn-ui", local("cairn-store")).len(), 1);
        assert_eq!(check_one("cairn-ui", local("cairn-process")).len(), 1);
    }

    #[test]
    fn unregistered_crate_fails() {
        let metadata = json!({ "packages": [{ "name": "cairn-new", "dependencies": [] }] });
        assert_eq!(
            violations(&metadata).unwrap(),
            ["cairn-new：没有在规则表里登记"]
        );
        // 已登记的 crate 依赖一个没登记的，也不行
        assert_eq!(check_one("cairn", local("cairn-new")).len(), 1);
    }

    #[test]
    fn banned_external_package_fails() {
        assert_eq!(
            check_one("cairn-ui", external("rusqlite")),
            ["cairn-ui → rusqlite：不许直接依赖这个外部包"]
        );
    }

    #[test]
    fn testkit_is_only_for_tests() {
        assert_eq!(
            check_one("cairn-agent", local("cairn-testkit")),
            ["cairn-agent → cairn-testkit：只能写在 [dev-dependencies] 里"]
        );
    }

    #[test]
    fn unreadable_metadata_is_an_error() {
        assert!(violations(&json!({})).is_err());
        assert!(violations(&json!({ "packages": [] })).is_err());
        let no_source =
            json!({ "packages": [{ "name": "cairn", "dependencies": [{ "name": "x" }] }] });
        assert!(violations(&no_source).is_err());
    }

    /// 规则表自己也要守规矩：不重复登记，只允许依赖排在后面的
    #[test]
    fn rules_only_point_downward() {
        for (index, rule) in RULES.iter().enumerate() {
            let below: Vec<_> = RULES[index + 1..].iter().map(|r| r.name).collect();
            assert!(!below.contains(&rule.name), "{} 登记了两次", rule.name);
            for dep in rule.deps.iter().chain(rule.dev_deps) {
                assert!(below.contains(dep), "{} → {dep}", rule.name);
            }
        }
    }
}
