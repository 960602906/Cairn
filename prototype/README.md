# GPUI 验证原型

只为拿实测数字而写，不是产品雏形。回答四个问题：能不能在 Windows 上编译打包、2000 轮长会话流不流畅、中文输入行不行、特效动画能做到什么程度。

## 环境

- Rust 版本跟随仓库根目录的 `rust-toolchain.toml`，安装命令见[根 README](../README.md)
- Visual Studio 2022 Build Tools（C++ 工作负载）和 Windows 11 SDK（release 构建要用其中的 `fxc.exe`）

## 运行

在 `prototype/` 目录下：

```powershell
cargo build --release
```

```powershell
.\target\release\cairn-prototype.exe
```

不带参数就是可以手动操作的窗口，加载 2000 轮会话并停在底部；在输入框里回车会触发一段模拟的流式回答。

看演示：`--effects` 是特效全开，`--demo aurora` 是极光布局加流式文字冷却变色，`--demo corners` 是圆角面板裁剪的三种做法（可再加 `--backdrop mica`、`mica-alt`、`acrylic` 或 `transparent` 换窗口背景）：

```powershell
.\target\release\cairn-prototype.exe --effects
```

## 基准

每条命令跑完自动退出，结果写到被忽略的 `bench-output/`。跑的时候不要在窗口里动鼠标键盘。GPUI 默认把失焦窗口限到 30 帧，基准模式里关掉了这个限制。

| 命令 | 内容 | 输出 |
|---|---|---|
| `cairn-prototype.exe --bench frames` | 跟随底部、停在历史、滚动、随机跳转时的帧时间与视口位移，约 1 分钟 | `frames.json`、`frames-*.csv` |
| `cairn-prototype.exe --bench effects` | 同样的流式与滚动，先不开特效、再全开、再逐个单开；最后停住特效看是否还在重绘，约 80 秒 | `effects.json`、`frames-*.csv` |
| `cairn-prototype.exe --bench aurora` | 最大化窗口，铺满整窗的两层极光贴图开与不开并列；末尾有更多层和故意卡顿两段对照，约 60 秒 | `aurora.json` |
| `cairn-prototype.exe --bench aurora-cold` | 每段前静置 10 秒让显卡降频，再测普通界面、极光布局、极光贴图，约 65 秒 | `aurora-cold.json` |
| `cairn-prototype.exe --bench startup` | 进程创建到首帧提交，每跑一次追加一行 | `startup.jsonl` |
| `cairn-prototype.exe --bench idle` | 空闲 60 秒的 CPU（按线程）与内存，再最小化 15 秒；各语言高亮规则的编译耗时 | `idle.json` |
| `cairn-prototype.exe --bench input` | 输入框增高、候选窗坐标是否跟随光标 | `input.json` |

可选参数：`--turns 2000`、`--seconds 60`、`--out bench-output`。

输入法协议层的自动检查：

```powershell
cargo test
```

### 指标怎么读

- `signal_to_submit_ms`：从系统的垂直同步信号到这一帧提交完成。包含主线程排队，是判定用的"帧时间"。不含 GPU 执行和桌面合成。
- `present_interval_ms`：相邻两次提交的间隔，漏掉一次刷新就会变成两倍，GPU 跟不上也会反映在这里。
- `on_screen.screen`：交换链自己的统计。`missed_refreshes` 是屏幕刷新了但没换上新画面的次数，`interval_ms` 是相邻两次换画面的间隔。
- `on_screen.submit_to_gpu_done_ms`：提交后显卡多久画完；`gpu_done_by_clock` 按当时的显卡核心频率分开。显卡降频时同样的画面会慢几倍，比较两段前先看频率是否相同。
- 这几项靠在本进程里包一层 `Present` 取得，只在基准模式启用，见 `src/present.rs`。
- `max_shift_px`：看得见的行边界偏离预期位置的最大距离。停在历史时预期不动，滚动时预期正好移动滚轮给的距离。
- `max_tail_gap_px`：跟随底部时，最后一行底边离视口底边的最大距离。

## 微软拼音手测清单

1. 输入 `nihao` 先不选字：输入框里应出现带下划线的拼音。
2. 候选窗应紧贴光标；先打一长串字再输入一次，候选窗应跟着右移；换到第三行再试，应仍贴着光标所在行（输入框向上增高，所以光标的屏幕高度基本不变）。
3. 按空格上屏：拼音整体换成汉字，不残留字母、不重复。
4. 组合态里按 Enter：应只上屏字母，不应发送消息。
5. 组合态里按 Esc：应取消拼音，不留残字。
6. 组合态里点一下别的窗口再回来：看拼音是否残留或卡住（gpui-kit 已知问题 #4181）。
7. Shift+Enter 换行：输入框逐行增高，到 10 行后改为内部滚动。
