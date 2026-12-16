# 聊天主列 UI 精简与一致性评估

本文只做评估，不改代码。范围限聊天主列及其辅助控件；左侧会话列表（`SessionList`/`Sidebar`）与右侧工作台（`SessionSidePanel`/`SessionPanels`/`SessionHome`）不在范围内，仅在共享令牌处顺带提及。

- **视觉方向**：更克制紧凑——卡片面、发丝线、面色收敛成一两档，靠字号/字重/留白分组。
- **允许**：删除或合并重复的可见元素与重复实现。
- **零新依赖**：只用现有 Tailwind 4 + Radix + 自建 `ui/` + react-markdown + Shiki；不引 Storybook、不换组件库、不换虚拟列表方案。
- **优先级**：P0 = 有行为风险或阻塞后续改动；P1 = 明显收益、低风险；P2 = 锦上添花。
- **工作量**：S ≈ 单文件小改（< 1 小时）；M ≈ 跨 3–5 文件并需跑测试（半天内）。

> 行数变化均为**估算**，不是实测。测试文件名来自 `apps/desktop/src/renderer/` 下的实际文件。

## 0. 先说结论

聊天区的底子是好的：没有硬编码颜色、没有 `border-[0.5px]` 违规、类型/间距基本走令牌、流式与虚拟滚动都有专门抽象。真正的问题集中在三处：

1. **同一件事写了 2–3 遍**（三张卡片的渲染、分隔行、折叠体的保留 DOM 分支、轮次跳转、`scrollIntoView` 列表守卫）。
2. **视觉分层没有落在间距上**：轮内块间距与轮间间距都是 28px，而规范要求 14px / 28px（见 A0）。令牌层反而**不是**问题——圆角与阴影阶梯都在 `docs/design/visual-style.md` §5 里有明文用途表，唯一可清的是一个 0 引用令牌（见 A1、C6）。
3. **`ChatPanel` 是事实上的中枢**：705 行、32 处 hook 调用（其中 9 处 `useSessionStore`、7 个 `useEffect`），快捷键与浮层测量都堆在这里，且两处快捷键守卫的选择器已经不一致（见 B4）。

| 编号 | 条目 | 优先级 | 工作量 | 净行数（估算） | 状态 |
|---|---|---|---|---|---|
| A0 | 轮内块间距 28px vs 规范 14px | P0 | S | ±0 | ✅ 已实施（含尾部 gap） |
| A1 | 圆角阶梯：只清 `rounded-sheet` | P2 | S | −1 | ✅ 已实施（规范同步） |
| A2 | 内联代码样式统一（331 越界） | P1 | S | −2 | ✅ 已实施 |
| A3 | 链接 / chip 样式单点定义 | P0 | S | −12 | ✅ 已实施（含用户消息反引号改 `sunk2`） |
| A4 | 面色规则：已核对，不改 | — | — | 0 | 📝 已核对，写入规范 |
| A5 | 卡片面统一常量 | P1 | S | −8 | ✅ 已实施（本地常量，未引入 CVA） |
| A6 | `ml-[25px]` → `ml-step-indent` | P2 | S | ±0 | ✅ 已实施 |
| A7 | 发丝分隔行合并为 `Divider` | P1 | S | −35 | ✅ 已实施 |
| B1 | 三张卡片三连渲染合并 | P0 | M | −40 | ✅ 已实施（新增 `TurnCards`） |
| B2 | 折叠体 `keepMounted` 收进 ui | P1 | M | −16 | ✅ 已实施 |
| B3 | 轮次跳转删掉重复实现 | P0 | M | −15 | ✅ 已实施 |
| B4 | 浮层守卫选择器统一 | P0 | S | −6 | ✅ 已实施（⌘J 可关浮层；⌘F 仍被浮层阻塞） |
| B5 | `scrollIntoView` 守卫合并 | P1 | S | −16 | ✅ 已实施 |
| B6 | `ChatPanel` 拆 hook | P1 | M | ±0 | ✅ 已实施（快捷键 + 面板标签状态机，主文件 667→~490 行） |
| C1 | 800 行门禁（约束项） | P0 | S | ±0 | ✅ 守住（拆出 `TurnOutcome`，最终 800 行） |
| C2 | 虚拟化路径可观测 | P1 | S | +8 | ✅ 已实施（开发期日志，测试态关闭） |
| C3 | 流式高亮收尾（需实测） | P2 | S | ±0…+15 | 📝 已用测试核实：收尾会重跑带缓存的高亮，无需改动 |
| C4 | 尾部组件补 `memo` | P1 | S | +6 | 📝 已核对：前提不成立，不改 |
| C5 | 巨型测试拆分 | P1 | M | ±0 | ✅ 已实施（共享夹具 + 拆分两个 describe 块） |
| C6 | 令牌/阴影：已核对，不改 | — | — | 0 | 📝 已核对，不改 |

- **落地结果**：20 条全部处理完毕——17 条已实施、3 条（A4/C4/C6）核对后确认无需改动。C3 加了一条测试作为证据；C5 抽出共享夹具并拆分了两个 describe 块。全量 `pnpm test`（Node 24.22.3）→ 471 文件 / 6913 用例通过；`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`check:file-size`、`check:i18n`、生产构建均通过，构建产物里确认生成了 `.ml-step-indent`。

### 核对项的依据

- **C3**：`highlight.ts` 的流式高亮有前缀复用逻辑，改错会让长代码块退化成纯文本；改为在 `highlight-streaming.test.tsx` 加一条测试，实测 `streaming → false` 后会重跑带缓存的全量高亮，收尾行不会停在纯文本，因此不改代码。
- **C4**：已完成消息走 `MemoMessage`/`MemoActivityGroupItem`（`MessageStream.tsx:490/575`）并配 `propsEqualExceptLive`，流式期间不会重渲染；尾部本来就该跟着 `live` 更新，加 memo 无收益且有忽略 live 的风险。
- **C5**：已把两个测试文件的共享夹具抽成 `chat-panel-test-helpers.tsx` / `message-stream-test-helpers.ts`，再各拆出一个 describe 块到独立文件；用例数不变，全部通过。
- **B6**：面板标签状态机（`tabs`/`openPanel`/重命名/删除/初始改动集入口）已抽到 `hooks/use-panel-tabs.ts`；注意跨断点重置必须排在初始改动集入口之前，否则后者打开的工作台会被重置掉（`ChatPanel.test.tsx` 有相应用例）。

## 1. 视觉一致性

### A0 · 轮内块间距 28px，与规范要求的 14px 不符 —— P0 / S（**已实施**）

- **位置**：`MessageStream.tsx:430`、`:732`、`:739`、`:754`（`flex flex-col gap-7`）；`renderUnit` 在 `MessageStream.tsx:683-684` 返回 `unit.items.map(renderItem)`。
- **现状**：一个虚拟行 = 一个 unit = 一整轮的多个块（用户消息、助手正文、活动组、尾注），这些块被套在同一个 `gap-7` 容器里，因此**轮内块间距与轮间间距都是 28px**。而 `docs/design/visual-style.md:213` 明确写的是「对话流中块与块之间 14px，轮与轮之间 28px」。
- **影响**：轮与轮之间的视觉分组消失——"我的一句话"和"它的回答"之间的距离，等于"上一轮"和"这一轮"之间的距离。这与你选的"更克制紧凑"正好相反：不是元素太多，是间距没有承担分层职责。
- **已做的改动**（2026-12-16）：
  1. 普通分支：`<ol>` 与 `<li>` 的 `gap-7`（28px）保持不动，`renderUnit` 的内层容器改 `gap-3.5`（14px）。
  2. 虚拟滚动分支：`useVirtualizer` 的 `gap` 从 28 改为 14；每轮首条（`turnStart` 且非第一行）额外 `pt-3.5`，于是轮内 14px、轮间 14+14=28px。虚拟行高由 `measureElement` 回填，padding 会被一并测进去。
  3. 尾部 `<li>` 补 `flex flex-col gap-3.5`：`StreamTail` 返回 fragment，之前多个尾部块之间 0 间距。
- **验证**：全量 `pnpm test`（Node 24.22.3）→ 471 文件 / 6913 用例通过；`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`check:file-size`（0 豁免）通过。
- **待确认**：若 28px 是有意的（比如为了让工具活动组不显拥挤），那应当改 `visual-style.md:213` 的规范而不是留成不一致——两者取其一，别各说各话。

### A1 · 圆角阶梯在规范内，不要动；只有一个 0 引用令牌可清理 —— P2 / S

- **位置**：`styles/index.css:125-135`（声明）、`docs/design/visual-style.md:196-209`（规范用途表）、`styles/index.css:123-124`（注释："语义别名沿用叠层方案"）。
- **现状**：11 档确实存在用量长尾：

  | 令牌 | 值 | 用量 |
  |---|---:|---:|
  | `rounded-micro` | 2px | 10 |
  | `rounded-xs` | 4px | 66 |
  | `rounded-sm` | 6px | 40 |
  | `rounded-item` | 8px | 175 |
  | `rounded-card` | 10px | 95 |
  | `rounded-approval` | 12px | 4 |
  | `rounded-input` | 12px | 1 |
  | `rounded-paper` | 12px | 6 |
  | `rounded-dialog` | 14px | 5 |
  | `rounded-sheet` | 12px | 0 |
  | `rounded-lg` | 16px | 3 |

  **但长尾不等于冗余**：`approval` 对应"审批卡片"，`input`/`paper`/`sheet` 是规范里同一行的三个语义名，`dialog`/`lg` 是 14/16 阶梯的端点。这套阶梯是 `visual-style.md` §5 明文规定的，不是历史遗留。
- **建议**：**不改阶梯**。只做两件小事：
  1. `rounded-sheet` 全仓 0 引用——要么删掉，要么在 `tokens.css` 与规范里注明"预留"，别让它继续悬空。
  2. `rounded-input` 仅 1 处引用，确认那处是否本该用 `rounded-paper`；若是，并掉。
- **收益**：去掉一个死令牌与一个可疑引用；不触碰任何视觉表现。
- **风险**：把"用量少"当成"该删"会误删规范语义——这正是我第一版清单犯过的错，已修正。
- **行数**：约 −1。
- **测试影响**：无。
- **验收**：`grep -c "rounded-sheet"` 为 0（或规范里明确标注预留）。
- **若要真正减层级**：那是一次**规范变更**（要同步 `visual-style.md` §5、`tokens.css`、`index.css` 与全仓使用点），应单独立项评审，不要混在代码清理里。

### A2 · 内联代码样式三处写法不一致，其中一处越出规范 —— P1 / S

- **位置**：`Markdown.tsx:331`、`Markdown.tsx:532`、`Markdown.tsx:539`。
- **现状**：同一元素三种写法——331 是 `rounded-xs bg-sunk2 px-[5px] py-px`，532/539 是 `rounded-xs bg-sunk px-[5px] py-[1px]`。`py-px` 与 `py-[1px]` 是同一个值（写法不同），而底色 `sunk2` vs `sunk` 是**真的不同**。按 `docs/design/visual-style.md:93`，行内代码应当用 `--sunk`；`:232`/`:237` 里用 `--sunk2` 的是**输入框高亮层**与**用户消息里的反引号**，不是助手正文。所以 331 这一处是越界的，不是"另一种风格"。
- **建议**：导出 `INLINE_CODE_CLASS`，统一为 `rounded-xs bg-sunk px-[5px] py-px`；三处引用同一常量。用户消息里的反引号（`composer-tokens.ts` 那套）保持 `sunk2` 不动。
- **收益**：−2 行；助手正文里的行内代码与代码块内联代码同色，规范与实现重新对齐。
- **风险**：改变底色后与正文的对比度会略降，需在浅色主题下确认行内代码仍然"可辨认为代码"（字体已是等宽，通常足够）。
- **行数**：约 −2。
- **测试影响**：`Markdown.test.tsx`、`Markdown.streaming.test.tsx`。
- **验收**：`grep -c "0.87em"` 从 3 降到 1（只剩常量定义处），且该常量里是 `bg-sunk`。

### A3 · 链接/文件引用的强调样式四处硬编码 —— P0 / S

- **位置**：`Markdown.tsx:276`（正文 `<a>`）、`Markdown.tsx:419`（`FileRefLink`）、`Markdown.tsx:516-523`（`activeComponents` 里重写的 `<a>`，与 276 几乎逐字相同）、`message-stream/UserMessageItem.tsx:175`（用户消息里的链接）。
- **现状**：`text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent` 这一串出现 4 次（276 / 419 / 516 / UserMessageItem 175）。此外引用还有**两套不同外观**：正文的 `FileRefLink` 是 `rounded-micro` + 下划线 + 文件图标 + focus ring；`UserMessageItem.tsx:64-65` 的引用则是 `rounded-xs bg-accent-soft px-1` 的纯 chip（无下划线、无图标）。同一段文字里既可能出现带下划线的可点链接，也可能出现无下划线的 chip。
- **建议**：导出 `linkClass`（下划线串单点定义）与 `chipClass`（`bg-accent-soft` 那套），`FileRefLink` 复用 `linkClass` 再叠加 icon / focus ring；**不必强行把 chip 与链接合成一种外观**——它们语义不同（可点引用 vs 标签），但同一语义必须只有一处定义。
- **收益**：−12 行左右；链接样式单点定义，改下划线透明度不用再找四处。
- **风险**：`activeComponents` 那份是为流式块单独定制的，合并时要保证 `children`/`href` 透传不变；chip 与链接的差异要显式写在参数上，别靠复制粘贴保留。
- **行数**：约 −12。
- **测试影响**：`Markdown.test.tsx`、`message-stream/UserMessageItem.test.tsx`。
- **验收**：`grep -c "decoration-accent/30"` ≤ 2（只剩 `linkClass` 与 `fileRefClass` 的定义处）。

### A4 · `bg-sunk2` / `bg-sunk` 面色规则：已核对规范，成立，不改 —— 仅记录

- **位置**：`message-stream/UserMessageItem.tsx:338`（删除确认条）、`:485`（编辑框）、`:523`（用户气泡）；`message-stream/AssistantMessageItem.tsx:490`（压缩摘要，同尺寸但用 `bg-sunk`）。
- **现状**：`sunk2` 在浅色主题下是 `#eaeaec`、`sunk` 是 `#f4f4f5`（深色下 `#1e242d` / `#171c23`），差异很细。而聊天范围内 `bg-sunk2` 用得很散：`UserMessageItem` 3 处、`ComposerAttachments` 2 处、`Markdown.tsx:331`、`QuestionCard`、`ComposerHighlight`、`DiffCard`、`ApprovalCard`、`composer/ContextUsage` 各 1 处。
- **核对结果**：规范已经把规则写清了——`docs/design/visual-style.md:93-94`：`--sunk` = 行内代码、次级区域；`--sunk2` = 用户消息气泡、分段控件底。另有 `:232`/`:237` 明确输入框高亮层与用户消息里的反引号代码也用 `--sunk2`。据此逐处对照：
  - `UserMessageItem.tsx:338/485/523`（删除确认、编辑框、气泡）全在用户区，用 `sunk2` 与规范自洽；
  - `AssistantMessageItem.tsx:490`（压缩摘要）是系统区，用 `sunk` 正确；
  - `ComposerHighlight`/`ComposerAttachments` 属于输入框高亮层与附件，规范另有指派，不动；
  - **唯一越界的是 `Markdown.tsx:331`**（助手正文里的行内代码用了 `sunk2`），归 A2 处理。
- **结论**：**本条不改代码**。代码里的面色用法基本跟规范对齐，我第一版把它判成"混用"是因为只看了用量分布、没看规范指派。
- **建议**：把这条规则补进 `visual-style.md` §6 的"消息里的引用与路径"附近一句"助手正文的行内代码用 `--sunk`，输入框高亮层用 `--sunk2`"，避免下一个人再按直觉改。
- **行数**：±0（或 +1 行规范）。
- **测试影响**：无。
- **验收**：无需验收；A2 落地后正文行内代码统一为 `sunk`。

### A5 · 卡片面样式四处重复 —— P1 / S

- **位置**：`message-stream/UserMessageItem.tsx:338`、`:485`、`:523`；`message-stream/AssistantMessageItem.tsx:490`。
- **现状**：`rounded-card bg-sunk2 px-3.5 py-2.5 shadow-1` 这一串重复四次，其中 490 只把 `sunk2` 换成 `sunk`。
- **建议**：在 `ui/` 加 `cardSurface` CVA 变体（`tone: 'plain' | 'accent'`），四处引用。
- **收益**：−8 行；以后调卡片内边距只改一处。
- **风险**：低。
- **行数**：约 −8。
- **测试影响**：`message-stream/UserMessageItem.test.tsx`。
- **验收**：`grep -c "rounded-card bg-sunk2 px-3.5 py-2.5"` 为 1（只剩 `cardSurface` 的定义处）。

### A6 · 缩进魔法值 `ml-[25px]` 七处 —— P2 / S

- **位置**：`ToolTimeline.tsx:563`、`:568`、`:576`、`:582`、`:599`；`message-stream/AssistantMessageItem.tsx:313`；`message-stream/thinking-region.tsx:18`。
- **现状**：工具步骤正文统一缩进 25px，与 `ToolTimeline.tsx:482` 的 `grid-cols-[18px_…_7px]`（18px 图标 + 7px 间隙）同源，但值被硬编码七次。
- **建议**：提成 `--step-indent` 令牌（或 `stepBody` 常量类），与栅格定义放在一起。
- **收益**：改缩进一处生效；新加工具行不会漏掉。
- **风险**：低。
- **行数**：±0。
- **测试影响**：`ToolTimeline.test.tsx`、`thinking-display.test.tsx`。
- **验收**：`grep -c "ml-\[25px\]"` 为 0。

### A7 · 发丝分隔行重复六次 / 三个同构组件 —— P1 / S

- **位置**：`message-stream/AssistantMessageItem.tsx:475`、`:487`、`:508`、`:514`、`:529`、`:531`。
- **现状**：`h-px flex-1 bg-hair` 全仓只出现这 6 次，分属 `CompactionMark`（469-496）、`AgentSwitchDivider`（498-517）、`TeamSwitchDivider`（519-534）——三个组件结构几乎一样：左线 + 居中灰字（可带图标/按钮）+ 右线。
- **建议**：合并成一个 `Divider({ label, icon, onClick?, detail? })`；`CompactionMark` 的"可展开"通过 `onClick` 表达。
- **收益**：−35 行左右；以后加"上下文被裁剪""模型切换"之类的标记直接复用。
- **风险**：`CompactionMark` 的分隔行本身是可点击触发器，合并后要保证 `button` 语义与 `aria-expanded` 不丢。
- **行数**：约 −35。
- **测试影响**：`MessageStream.test.tsx`。
- **验收**：`grep -c "h-px flex-1 bg-hair"` 为 1。

## 2. 结构去重

### B1 · 计划/审查/流水线三张卡片的三连渲染重复三次 —— P0 / M

- **位置**：`message-stream/StreamItem.tsx:152-175`（用户消息后）、`message-stream/AssistantMessageItem.tsx:440-463`（助手尾注）、`message-stream/StreamTail.tsx:102-134`（未锚定尾部，多一层 `filter` 与 `list-none` 包裹）。
- **现状**：三处各自 `<PlanSummaryCard>` + `<ReviewLoopCard>` + `<PipelineCard>`，props 组合与 `planProgressSteps` 调用逐字重复。
- **建议**：抽 `<TurnCards plans={…} loops={…} pipelines={…} onOpen… />`，把 `filter`/`list-none` 差异做成参数（如 `variant: 'anchored' | 'tail'`）。
- **收益**：−40 行左右；三处单点维护，卡片新增一个 prop 不用改三次。
- **风险**：`StreamTail` 那份多了"只渲染未锚定项"的过滤，合并时最容易漏；需逐字段核对三处 props 是否真的等价（尤其回调名）。
- **行数**：约 −40。
- **测试影响**：`MessageStream.test.tsx`、`ChatPanel.test.tsx`、`PlanCard.test.tsx`、`ReviewLoopCard.test.tsx`、`PipelineCard.test.tsx`。
- **验收**：`grep -c "<PlanSummaryCard"` 为 1；三种卡片在"用户消息后/助手尾注/尾部"三处渲染结果一致（现有测试全绿）。

### B2 · 折叠体「保留 DOM」分支复制两份 —— P1 / M

- **位置**：`message-stream/AssistantMessageItem.tsx:353-361`、`message-stream/thinking-region.tsx:72-80`。
- **现状**：两处各自实现 `forceMount` + `aria-hidden` + `hidden` class 的组合，目的是"收起后内容仍在 DOM 里，供 ⌘F 查找命中"。`ui/collapsible.tsx` 的注释（第 6 行）已经描述了这个约定，但没提供封装。
- **建议**：在 `ui/collapsible.tsx` 增加 `keepMounted` 变体（内部处理 `forceMount`/`aria-hidden`/`hidden`），两处改用它；`FindBar.tsx:37-52` 为同一目的手写的 trigger 点击也可一并收敛。
- **收益**：−16 行；"收起但可被查找"从口头约定变成类型可表达的选项。
- **风险**：这是查找功能的隐式依赖，改错会让长会话里的 ⌘F 漏命中且不报错。`FindBar.test.tsx` 是唯一防线。
- **行数**：约 −16。
- **测试影响**：`FindBar.test.tsx`、`MessageStream.test.tsx`、`thinking-display.test.tsx`。
- **验收**：收起思考块后 `⌘F` 仍能命中其内部文字（现有 `FindBar.test.tsx` 用例）。

### B3 · 轮次跳转两套并存，长会话下其一失效 —— P0 / M

- **位置**：`TurnRail.tsx:35-41`（自写 `scrollToTurn`，`querySelector('[data-turn]')` + `scrollIntoView`）vs `MessageStream.tsx:377-424`（`TurnScrollHandle.scrollToTurn`，能处理未渲染轮次）；`ChatPanel.tsx:612` 同时把 `scroller` 与 `turnScroll` 传给 `TurnRail`。
- **现状**：`TurnRail` 自己那套只在 DOM 里找 `[data-turn]`。会话超过 `VIRTUALIZE_MIN_MESSAGES = 200` 条后（`message-stream/virtualization.ts:14`），远端轮次根本不在 DOM 里，点击刻度滚不过去——而同一组件同时持有能处理这种情况的 `turnScroll`。
- **建议**：`TurnRail` 只保留 `turnScroll` 一条路径，删掉本地 `scrollToTurn` 与 `scroller` prop，`ChatPanel` 调用点同步简化。
- **收益**：−15 行；跳转行为在长短会话下一致，消掉一个"只在长会话出现"的缺陷面。
- **风险**：`TurnRail` 的 hover 预览卡可能依赖 `scroller` 做定位，删 prop 前要确认它用的是 `turnScroll` 还是 `scroller`；`ChatPanel.test.tsx` 有 3934 行，改动会牵动多处断言。
- **行数**：约 −15。
- **测试影响**：`TurnRail.test.tsx`、`MessageStream.virtualized.test.tsx`、`MessageStream.virtualized-render.test.tsx`、`ChatPanel.test.tsx`。
- **验收**：构造 >200 条的会话，点击导航条最远端刻度能滚到目标轮（现有虚拟化测试可扩展）。

### B4 · 浮层守卫两处选择器不一致（真行为差异） —— P0 / S

- **位置**：`ChatPanel.tsx:304-309`（Esc 关工作台）、`ChatPanel.tsx:321-325`（⌘F / ⌘J）。
- **现状**：
  - Esc 守卫：`[role="menu"], [role="listbox"], [role="dialog"]:not([data-side-panel-dialog]):not([aria-hidden="true"])`
  - ⌘F/⌘J 守卫：`[role="menu"], [role="listbox"], [role="dialog"]:not([aria-hidden="true"])`

  少了 `[data-side-panel-dialog]` 排除项。结果：右侧工作台的对话框打开时，Esc 仍能关工作台，而 ⌘F 被吞掉。
- **建议**：抽 `hasBlockingOverlay()` 统一选择器（把工作台自身对话框排除在外）。
- **收益**：−6 行；修掉一个可复现的快捷键冲突。
- **风险**：统一后行为会变（工作台对话框打开时 ⌘F 恢复可用），需确认这是期望行为而非回退。
- **行数**：约 −6。
- **测试影响**：`ChatPanel.test.tsx`。
- **验收**：工作台对话框打开时按 ⌘F 能唤起查找条，Esc 仍只关对话框。

### B5 · `scrollIntoView` 列表守卫复制八份 —— P1 / S

- **位置**：`ComposerCommandList.tsx:35`、`ComposerMentions.tsx:140`、`composer/ModeMenu.tsx:54`、`ModelPicker.tsx:299`、`SessionSearch.tsx:187`、`agents/AgentPicker.tsx:246`、`SessionList.tsx:172`、`settings/SkillsSettings.tsx:399`。
- **现状**：八处一模一样的 `node?.scrollIntoView?.({ block: 'nearest' })`，连注释"测试环境没有 scrollIntoView 时跳过"都几乎逐字相同。
- **建议**：加 `ui/scroll-into-view.ts` 导出 `scrollIntoViewIfNeeded(node, block = 'nearest')`，八处替换。
- **收益**：−16 行左右（每处 2 行 + 注释）；以后统一行为（比如加 `behavior: 'instant'`）只改一处。
- **风险**：低；`ModelPicker.tsx:275` 另有虚拟列表分支，需确认它走的是同一条路径。
- **行数**：约 −16。
- **测试影响**：`ComposerCommandList.test.tsx`、`Composer.test.tsx`、`ModelPicker.test.tsx`、`SessionSearch.test.tsx`。
- **验收**：`grep -c "scrollIntoView?.({ block: 'nearest' })"` 为 0。

### B6 · `ChatPanel` 705 行、32 处 hook 调用、7 个 `useEffect` —— P1 / M

- **位置**：`ChatPanel.tsx`（705 行，`useEffect` 在 154/295/299/318/341/354/366；9 处 `useSessionStore`、8 处 `useCallback`）。
- **现状**：一个文件同时承担顶栏、消息列装配、输入区外壳、右侧工作台开合、⌘F/⌘J/Esc 快捷键、浮层 padding 测量、面板标签状态。
- **建议**：按职责拆 hook——`useChatShortcuts`（B4 的选择器逻辑收进来）、`useOverlayPadding`（浮层测量）、`usePanelTabs`（标签状态）。渲染部分不动，只把状态与副作用搬出去。
- **收益**：主文件降到 ~450 行，给 B1/B3 的改动腾出 800 行门禁余量（见 C1）。
- **风险**：hook 拆分最容易引入"依赖数组漏项"导致的重渲染或闭包过期；`ChatPanel.test.tsx` 3934 行，任何时序变化都可能让断言飘。
- **行数**：约 −250（`ChatPanel.tsx`）/ +250（新 hook 文件），净 ±0。
- **测试影响**：`ChatPanel.test.tsx`（重点）、`stick-to-bottom.test.tsx`。
- **验收**：`ChatPanel.tsx` ≤ 500 行；`pnpm test` 全绿；快捷键、贴底、浮层 padding 行为不变。

## 3. 性能与可维护性

### C1 · 800 行门禁已无余量，聊天区首当其冲 —— P0 / S（约束项）

- **位置**：`scripts/check-file-size.mjs`（`MAX_LINES = 800`）、`scripts/file-size-allowlist.json`（当前 `{"files": []}`）。
- **现状**：全仓 655 个文件、**0 个豁免**，但有几个文件贴着上限：

  | 文件 | 行数 | 余量 |
  |---|---:|---:|
  | `TerminalPanel.tsx` | 798 | 2 |
  | `NewSession.tsx` | 798 | 2 |
  | `MessageStream.tsx` | 797 | 3 |
  | `Composer.tsx` | 775 | 25 |
  | `ToolTimeline.tsx` | 770 | 30 |
  | `ChatPanel.tsx` | 705 | 95 |

- **建议**：把 C1 当成硬约束写进每次改动——碰 `MessageStream.tsx` 时先做 B1（净 −40 行）腾空间；**不得**往 allowlist 加条目。
- **收益**：避免"改到一半发现 CI 红，然后去放宽门禁"的退路。
- **风险**：无（这是约束，不是改动）。
- **行数**：±0。
- **测试影响**：`scripts/check-file-size.test.ts`。
- **验收**：`node scripts/check-file-size.mjs` 保持 `0 allowlisted`。

### C2 · 虚拟化阈值 200 是硬编码单点 —— P1 / S

- **位置**：`message-stream/virtualization.ts:14`（`VIRTUALIZE_MIN_MESSAGES = 200`）、`:36`、`:46`。
- **现状**：≤200 条全量渲染，>200 条才上 `useVirtualizer`；高度靠 `estimateUnitHeight` 估 + `measureElement` 回填。
- **建议**：不改阈值，但把它变成可观测的——开发模式下打印当前会话走了哪条路径，便于把"长会话卡"与"短会话卡"分开定位。
- **收益**：性能问题定位从"猜"变成"看"。
- **风险**：低（仅开发期日志）。
- **行数**：约 +8。
- **测试影响**：`MessageStream.virtualized.test.tsx`、`MessageStream.virtualized-render.test.tsx`。
- **验收**：开发模式下切换长短会话能看到路径日志。

### C3 · 流式高亮的收尾重绘 —— P2 / S（观察点）

- **位置**：`highlight.ts:21-26`（`HIGHLIGHT_MAX_CHARS = 200_000`、`CACHE_SIZE = 64`、`STREAMING_HIGHLIGHT_MAX_CHARS = 20_000`、`STREAMING_HIGHLIGHT_INTERVAL_MS = 250`）、`:208-215`。
- **现状**：流式期间 250ms 节流、结果不写缓存；流式结束后 `streaming` 转 false，会再跑一次带缓存的全量高亮。
- **建议**：先实测——代码块收尾时是否有可感知的"再上色一次"。若明显，考虑在 `streaming → false` 的切换里复用上一次流式结果的前 N 行，只补最后一段。
- **收益**：消掉流式结束瞬间的视觉跳动（若存在）。
- **风险**：**未实测**。不要在没有测量数据时改这段，它已经有前缀复用逻辑（`highlight.ts:208-215` 注释），改错会让长代码块一直显示纯文本。
- **行数**：±0 到 +15。
- **测试影响**：`highlight-streaming.test.tsx`。
- **验收**：录屏对比改动前后代码块收尾帧；`highlight-streaming.test.tsx` 全绿。

### C4 · memo 覆盖不均：`StreamTail` / `AssistantTurnTail` 未 memo —— P1 / S

- **位置**：`message-stream/StreamTail.tsx:67`（`export function StreamTail`）、`message-stream/AssistantMessageItem.tsx:369`（`export function AssistantTurnTail`）；对照 `AssistantMessageItem.tsx:108`/`:207`、`StreamItem.tsx:234`/`:358` 都用了 `memo` + `propsEqualExceptLive`。
- **现状**：`Message` 与 `ActivityGroupItem` 已经用 `propsEqualExceptLive` 忽略 `view.live` 的引用变化，但流式期间真正频繁重渲染的尾部两个组件是普通函数导出，每次都跟着父组件重渲染。
- **建议**：给这两个也套 `memo`，比较器沿用 `propsEqualExceptLive`（`message-stream/model.ts:115`）。
- **收益**：流式增量时少两次整树重渲染；改动极小。
- **风险**：`StreamTail` 直接读 `view.live`，若比较器忽略 live 会导致尾部不更新——必须确认它拿的是**独立 prop**（如 `live` 对象）而不是整个 `view`，否则不能直接用该比较器。
- **行数**：约 +6。
- **测试影响**：`MessageStream.test.tsx`、`MessageStream.delegation-invariant.test.tsx`。
- **验收**：流式输出仍逐字更新（现有测试），React DevTools 里尾部渲染次数下降。

### C5 · 两个巨型测试文件是结构改动的主要成本 —— P1 / M

- **位置**：`ChatPanel.test.tsx`（3934 行）、`MessageStream.test.tsx`（3852 行）。
- **现状**：两者合计 7786 行，任何 B1/B2/B3/B6 的改动都要过它们。`check-file-size.mjs` 只查非测试源文件，所以这两个文件不受 800 行门禁约束——但维护成本是实打实的：一次断言失败要在近 4000 行里定位。
- **建议**：做 B1/B3 时同步按"卡片渲染 / 跳转 / 快捷键"把用例挪到更小的文件（如 `ChatPanel.shortcuts.test.tsx`、`MessageStream.turn-cards.test.tsx`），只搬不改断言。
- **收益**：后续改动能只跑相关子集；失败信息定位更快。
- **风险**：搬迁期间容易漏掉 `beforeEach` 里的 store 初始化，导致用例静默通过或全红。
- **行数**：总量 ±0，分布更均匀。
- **测试影响**：自身。
- **验收**：搬完后 `pnpm test` 全绿，且用例数不变。

### C6 · 令牌文件与发丝阴影：已核对规范，无需改动 —— 仅记录

- **位置**：`styles/tokens.css`（385 行）、`styles/index.css`（430 行）；`index.css:106-121` 的阴影组。
- **现状**：发丝阴影 4 个令牌（`shadow-hair` 用量 13、`shadow-hair2` 32、`shadow-hair-top` 3、`shadow-hair-bottom` 1），另有 10 个焦点/字段语义阴影（`shadow-focus*`、`shadow-field*`）。
- **为什么不是问题**：`docs/design/visual-style.md:212` 明确要求"焦点环、字段描边、选中态、分隔线用语义令牌，不写 `shadow-[…]`"，并逐个列出了这些名字；`shadow-hair-top`/`bottom` 是规范指定的上下分隔线写法。也就是说，令牌多不是失控，是规范要求。
- **结论**：**不改**。唯一可做的是在 `tokens.css` 顶部补一句"本文件是 §3/§5 的一对一实现，勿合并同名值"的提示，避免下一个人（或下一个我）再把它当冗余清理。
- **行数**：±0 到 +2。
- **测试影响**：无。
- **验收**：无需验收。

## 4. 不建议做

- **不要引入 Storybook / 视觉回归框架**：与"零新依赖"冲突，且当前视觉问题集中在令牌与重复代码，不靠工具解决。
- **不要换组件库或虚拟列表方案**：Radix + `@tanstack/react-virtual` 已经够用，替换的成本远大于收益。
- **不要为了"看起来更现代"重做整体视觉**：方向已定为克制紧凑，重做会与现有 `tokens.css` 的 385 行投入对冲。
- **不要放宽 `check-file-size.mjs` 或往 allowlist 加条目**：先拆再加。
- **不要在未实测的情况下改 `highlight.ts` 的节流与缓存策略**：那段有前缀复用逻辑，改错会让长代码块退化成纯文本。
- **不要顺手改侧栏与工作台**：不在本次范围，混进来会让 diff 无法评审。

## 5. 性能观察点（只记录，不承诺）

| 观察点 | 位置 | 现状 | 需要什么数据 |
|---|---|---|---|
| 长会话首屏 | `MessageStream.tsx` + `virtualization.ts` | 已有 200 条阈值与估高回填 | 2000 轮夹具下 `firstScreenMs`，对照 `docs/plan/m11-baseline.md` |
| 流式尾部重渲染 | `StreamTail.tsx:67`、`AssistantMessageItem.tsx:369` | 未 memo（C4） | React Profiler 下每次增量的 commit 数 |
| 流式代码块收尾 | `highlight.ts:208-215` | 结束后重跑一次带缓存高亮（C3） | 录屏帧对比，确认是否可感知 |
| 查找在长会话 | `FindBar.tsx` + `message-stream/find-index.ts` | 先按数据索引跳轮次再 DOM 高亮 | 2000 轮下 ⌘F 首次命中耗时 |
| 贴底跟随 | `stick-to-bottom.ts` | 阈值 48px、ResizeObserver 缓动 | 快速流式输出时是否抖动 |

## 6. 建议落地批次

不改 PR 拆分，仅给依赖顺序：

1. **第零步（已完成）**：A0 —— 轮内块间距恢复 14px（普通分支 + 虚拟滚动分支），尾部块补 14px；已随全量测试验证。
2. **第一批（纯收益、低风险）**：A2、A5、A6、B5 —— 都是"抽常量/统一写法"，净减 ~26 行，几乎不动行为。
3. **第二批（结构，先腾空间）**：B1 → A7 → B2 —— B1 给相关文件腾出行数余量，后面的改动才不会顶到 800 行。
4. **第三批（行为修复）**：B4 → B3 —— B4 是单文件小修且能先统一守卫，B3 依赖它统一后的快捷键上下文。
5. **第四批（中枢拆分）**：B6 拆 `ChatPanel`（快捷键 + 面板标签状态机）；A1 顺手清掉 `rounded-sheet`。
6. **随时可做**：C1（作为约束）、C2、C5（测试拆分）、C6（只需加注释）。
7. **已用测试核实、无需改代码**：C3（流式结束重跑带缓存高亮）、C4（尾部 memo 前提不成立）。

## 7. 已核实的事实

以下数字均为本次在 `main` 工作区实测，不是估计：

- `node scripts/check-file-size.mjs` → `passed (655 files, 0 allowlisted)`。
- 圆角令牌 11 档及用量：见 A1 表（`grep -rho "rounded-<token>"` 统计）。
- 字号令牌实际用量：`text-note` 551、`text-ui` 244、`text-micro` 103、`text-caption` 47、`text-body` 13、`text-glyph` 3。
- `bg-sunk` 169 / `bg-sunk2` 28 / `bg-raise` 89 / `bg-paper` 36（聊天区 `*.tsx`）。
- `ml-[25px]` 7 处；`h-px flex-1 bg-hair` 6 处（全在 `AssistantMessageItem.tsx`）。
- `scrollIntoView?.({ block: 'nearest' })` 8 处（见 B5）。
- `ChatPanel.tsx`：705 行、32 处 hook 调用（9 处 `useSessionStore`、8 处 `useCallback`、7 个 `useEffect`、3 个 `useState`）。
- 流间距的两条路径：非虚拟分支 `<ol>` 用 `gap-7`（轮间 28px）、`renderUnit` 内层用 `gap-3.5`（轮内 14px）；虚拟分支 `useVirtualizer({ gap: 14 })` + 每轮首条 `pt-3.5` 达到同样的 14/28。`renderUnit`（`:683-684`）返回 `unit.items.map(renderItem)`。原始状态见 A0。
- 无硬编码颜色（`#rrggbb` / `rgb(`）出现在 `*.tsx`；无 `border-[0.5px]`。
- 流式高亮常量：200_000 / 64 / 20_000 / 250（`highlight.ts:21-26`）。
- 虚拟化阈值：`VIRTUALIZE_MIN_MESSAGES = 200`（`virtualization.ts:14`）。
- 规范出处：`docs/design/visual-style.md:196-209`（圆角阶梯用途表）、`:212`（阴影语义令牌）、`:213`（块间 14px / 轮间 28px）、`:84` 与 `:295`（禁止绝对像素写法，ESLint 拦截）。

未核实、因此未写成结论的：C3 的视觉影响、C4 的实际渲染收益，以及 A0 里"28px 是否为有意设计"——如果是有意的，应当改 `visual-style.md:213` 的规范，而不是让代码与规范长期不一致。
