# Cairn

Cairn 正在用 GPUI + Rust 从零重写。

这是一个全新的项目，与旧版不兼容。旧的 Electron 版代码保存在 [`legacy-electron`](https://github.com/960602906/Cairn/tree/legacy-electron) 分支。

## 环境要求

- Windows 11，64 位
- Visual Studio 2022 Build Tools，勾选"使用 C++ 的桌面开发"，并带上 Windows 11 SDK（release 构建要用其中的 `fxc.exe`）
- [rustup](https://rustup.rs) 和 Rust 1.101.0 的 MSVC 工具链
- cargo-deny 0.22.3，只在跑检查时用

Rust 版本由 `rust-toolchain.toml` 固定，但 rustup 不会自动安装它，第一次要手动装：

```powershell
rustup toolchain install 1.101.0-x86_64-pc-windows-msvc --profile minimal --component clippy,rustfmt
```

没装时，`cargo` 会报 `target tuple in channel name`。这条命令不会改变默认工具链。

安装 cargo-deny：

```powershell
cargo install cargo-deny --locked --version 0.22.3
```

## 构建和运行

在仓库根目录：

```powershell
cargo build --release
```

```powershell
.\target\release\cairn.exe
```

开发时用 `cargo run`，debug 版会带一个控制台窗口，方便看日志。

## 组件陈列页

仅开发用，不进发布包。列出每个基础组件的全部状态，可以重播动作、切换减少动效，还能看极光的五种状态和三个特效档位：

```powershell
cargo run -p cairn-gallery
```

- 直接打开某一页：加 `-- --page states`，另有 `motions`、`corners`、`selection`、`brand`、`aurora`。极光页可以再加 `--state idle|work|ask|done|new` 和 `--tier auto|full|lite|static`。
- 数静止时的重画次数：加 `-- --count-frames`，逐页数完后自动退出，约一分四十秒。期间不要动鼠标。
- 实测极光的性能：用 release 版，窗口会最大化，测完自动退出，结果另存成 JSON。期间不要动鼠标和键盘。
  - `--bench 结果.json`：换色、平移、光幕各漏多少次刷新，播完多久停止重画，约一分钟。
  - `--sweep 结果.json`：逐级加重显卡负担，看从哪里开始漏，再看自动降级，约一分半钟。
  - `--rest 300 结果.json`：静置 300 秒后切换状态，看会不会误降级。

## 应用图标

改了 `assets/brand/` 里的 SVG 之后，重新生成 `icon.png` 和 `icon.ico`：

```powershell
cargo xtask icons
```

结果可以重复，输入没变时逐字节相同。加 `--sheet <路径>` 另存一张各尺寸在深色、浅色底上的对照图。

## 提交前检查

```powershell
cargo xtask check
```

依次检查格式、clippy、测试、许可证与安全公告、crate 分层，最后列出每一步是否通过。推送到 `main` 和提拉取请求时，云端会再跑一遍；只改文档的推送除外。

- 许可证与安全公告一步要联网更新公告库。规则在 `deny.toml`。
- 分层规则在 `xtask/src/layers.rs`。如果 `cargo` 直接报 `cyclic package dependency`，说明有 crate 依赖了它的上层，按报错里列出的环去改。

## 目录

- `assets/brand/`：logo 和应用图标
- `crates/`：产品代码，分层和依赖方向见[开发路线](docs/roadmap.md)的"架构原则"
- `xtask/`：开发命令，用 `cargo xtask <命令>` 运行
- `prototype/`：验证 GPUI 性能用的独立工程，不是产品代码。它不在工作区里，有自己的 `Cargo.lock`，要进到该目录下单独构建

## 文档

- [开发路线](docs/roadmap.md)：项目基线、通用要求、里程碑与任务
- [极光设计规格](docs/design-aurora.md)：颜色、字号、尺寸、动作与特效
- [GPUI 验证原型](prototype/README.md)：只用于测量，不是产品代码
