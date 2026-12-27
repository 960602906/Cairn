//! 开发命令，用 `cargo xtask <命令>` 运行。

mod icons;
mod layers;

use std::{
    env,
    path::Path,
    process::{Command, ExitCode, Stdio},
    time::Instant,
};

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["check"] => check(),
        ["icons"] => icons(None),
        ["icons", "--sheet", path] => icons(Some(path)),
        _ => {
            eprintln!("用法：cargo xtask check");
            eprintln!("      cargo xtask icons [--sheet 对照图.png]");
            ExitCode::from(2)
        }
    }
}

fn icons(sheet: Option<&str>) -> ExitCode {
    match icons::generate(sheet) {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("生成图标失败：{reason}");
            ExitCode::FAILURE
        }
    }
}

type Step = (&'static str, fn() -> Result<(), String>);

/// 依次执行，前面的失败了也继续，最后一次列全。
const STEPS: &[Step] = &[
    ("格式", || run(&["fmt", "--check"])),
    ("clippy", || {
        run(&[
            "clippy",
            "--workspace",
            "--all-targets",
            "--",
            "-D",
            "warnings",
        ])
    }),
    ("测试", || run(&["test", "--workspace"])),
    ("许可证与安全公告", || run(&["deny", "check"])),
    ("分层检查", check_layers),
];

fn check() -> ExitCode {
    let mut results = Vec::new();
    for (index, (name, step)) in STEPS.iter().enumerate() {
        println!("\n==> [{}/{}] {name}", index + 1, STEPS.len());
        let start = Instant::now();
        let result = step();
        let seconds = start.elapsed().as_secs_f32();
        match &result {
            Ok(()) => println!("<== {name}：通过"),
            Err(reason) => println!("<== {name}：失败，{reason}"),
        }
        results.push((name, result.is_ok(), seconds));
    }

    println!("\n检查结果");
    for (name, ok, seconds) in &results {
        let status = if *ok { "通过" } else { "失败" };
        println!("  {status}  {name}（{seconds:.1} 秒）");
    }
    let failed: Vec<_> = results.iter().filter(|r| !r.1).map(|r| *r.0).collect();
    if failed.is_empty() {
        println!("全部通过");
        ExitCode::SUCCESS
    } else {
        println!("没有通过：{}", failed.join("、"));
        ExitCode::FAILURE
    }
}

fn check_layers() -> Result<(), String> {
    // --no-deps 只读各 crate 的 Cargo.toml，不解析依赖图
    let output = cargo(&["metadata", "--format-version", "1", "--no-deps"])
        .stderr(Stdio::inherit())
        .output()
        .map_err(|error| format!("cargo metadata 启动不了：{error}"))?;
    if !output.status.success() {
        return Err(format!("cargo metadata 出错（{}）", output.status));
    }
    let metadata = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("cargo metadata 的输出读不懂：{error}"))?;
    let violations = layers::violations(&metadata)?;
    for violation in &violations {
        println!("  {violation}");
    }
    match violations.len() {
        0 => Ok(()),
        count => Err(format!(
            "有 {count} 处不符合 docs/roadmap.md 的\"架构原则\""
        )),
    }
}

/// 运行一条 cargo 命令，输出直接显示。
fn run(args: &[&str]) -> Result<(), String> {
    println!("cargo {}", args.join(" "));
    match cargo(args).status() {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("cargo {} 没有通过（{status}）", args[0])),
        Err(error) => Err(format!("cargo {} 启动不了：{error}", args[0])),
    }
}

/// 在仓库根目录运行的 cargo，与启动 xtask 的是同一个。
fn cargo(args: &[&str]) -> Command {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut command = Command::new(env::var_os("CARGO").unwrap_or_else(|| "cargo".into()));
    command.args(args).current_dir(root);
    command
}
