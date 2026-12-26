# Cairn

Cairn 正在用 GPUI + Rust 从零重写。

这是一个全新的项目，与旧版不兼容。旧的 Electron 版代码保存在 [`legacy-electron`](https://github.com/960602906/Cairn/tree/legacy-electron) 分支。

## 环境要求

- Windows 11，64 位
- Visual Studio 2022 Build Tools，勾选"使用 C++ 的桌面开发"，并带上 Windows 11 SDK（release 构建要用其中的 `fxc.exe`）
- [rustup](https://rustup.rs) 和 Rust 1.101.0 的 MSVC 工具链

Rust 版本由 `rust-toolchain.toml` 固定，但 rustup 不会自动安装它，第一次要手动装：

```powershell
rustup toolchain install 1.101.0-x86_64-pc-windows-msvc --profile minimal --component clippy,rustfmt
```

没装时，`cargo` 会报 `target tuple in channel name`。这条命令不会改变默认工具链。

## 构建和运行

在仓库根目录：

```powershell
cargo build --release
```

```powershell
.\target\release\cairn.exe
```

开发时用 `cargo run`，debug 版会带一个控制台窗口，方便看日志。

## 目录

- `crates/`：产品代码，分层和依赖方向见[开发路线](docs/roadmap.md)的"架构原则"
- `prototype/`：验证 GPUI 性能用的独立工程，不是产品代码。它不在工作区里，有自己的 `Cargo.lock`，要进到该目录下单独构建

## 文档

- [开发路线](docs/roadmap.md)：项目基线、通用要求、里程碑与任务
- [极光设计规格](docs/design-aurora.md)：颜色、字号、尺寸、动作与特效
- [GPUI 验证原型](prototype/README.md)：只用于测量，不是产品代码
