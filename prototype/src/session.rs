//! 确定性的假会话生成器：同一个种子永远得到同一份内容，基准才可重复。

pub enum Row {
    User(String),
    Assistant(String),
    Tool {
        name: &'static str,
        target: String,
        output: String,
        ok: bool,
    },
}

impl Row {
    pub fn bytes(&self) -> usize {
        match self {
            Row::User(text) | Row::Assistant(text) => text.len(),
            Row::Tool { target, output, .. } => target.len() + output.len(),
        }
    }
}

/// SplitMix64，只求可重复，不求随机质量。
pub struct Rng(pub u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    pub fn below(&mut self, limit: usize) -> usize {
        (self.next() % limit as u64) as usize
    }

    fn pick<T: Copy>(&mut self, items: &[T]) -> T {
        items[self.below(items.len())]
    }
}

const SENTENCES: &[&str] = &[
    "这里的关键是先确认状态由谁持有，再决定刷新的粒度。",
    "我检查了调用链，`load_session` 会在主线程上做一次完整解析，这是卡顿的来源。",
    "The scheduler keeps **one** task per workspace, so a second request simply waits.",
    "改动很小，但它影响到所有打开的窗口，所以我另外补了一个回归用例。",
    "如果文件在读取期间被外部修改，应当放弃这次写入并提示用户，而不是静默覆盖。",
    "Running the suite twice gives the same result, which rules out an ordering problem.",
    "注意 *边界条件*：列表为空时索引会回绕，需要单独处理。",
    "参考 [设计说明](https://example.com/design) 里关于缓存失效的那一节。",
    "下一步建议先合并读取路径，再处理写入路径，这样每一步都可以单独回滚。",
    "The remaining cost is dominated by text shaping rather than by the database.",
];

const QUESTIONS: &[&str] = &[
    "帮我看看为什么启动这么慢？",
    "Can you add a regression test for this?",
    "把这个函数拆开，顺便解释一下为什么原来的写法会丢数据。",
    "继续。",
    "这个方案和之前讨论的有什么区别？请列一张表对比一下，重点说明内存和首屏时间。",
];

const CODE: &[(&str, &str)] = &[
    (
        "rust",
        "pub fn merge(left: &[u32], right: &[u32]) -> Vec<u32> {\n    let mut out = Vec::with_capacity(left.len() + right.len());\n    let (mut i, mut j) = (0, 0);\n    while i < left.len() && j < right.len() {\n        if left[i] <= right[j] {\n            out.push(left[i]);\n            i += 1;\n        } else {\n            out.push(right[j]);\n            j += 1;\n        }\n    }\n    out.extend_from_slice(&left[i..]);\n    out.extend_from_slice(&right[j..]);\n    out\n}\n",
    ),
    (
        "typescript",
        "export async function loadPage(cursor: string | null): Promise<Page> {\n  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : \"\";\n  const response = await fetch(`/api/items${query}`);\n  if (!response.ok) {\n    throw new Error(`request failed: ${response.status}`);\n  }\n  return (await response.json()) as Page; // 调用方负责校验\n}\n",
    ),
    (
        "python",
        "def group_by_day(events):\n    \"\"\"按天分组，保持原有顺序。\"\"\"\n    days = {}\n    for event in events:\n        days.setdefault(event.timestamp.date(), []).append(event)\n    return [(day, items) for day, items in days.items()]\n",
    ),
    (
        "bash",
        "set -euo pipefail\nfor file in $(git diff --name-only HEAD~1); do\n  echo \"checking ${file}\"\n  test -f \"$file\" && wc -l \"$file\"\ndone\n",
    ),
    (
        "json",
        "{\n  \"name\": \"sample\",\n  \"retries\": 3,\n  \"endpoints\": [\"primary\", \"fallback\"],\n  \"nested\": { \"enabled\": true, \"ratio\": 0.75 }\n}\n",
    ),
];

fn paragraph(rng: &mut Rng, out: &mut String) {
    for _ in 0..1 + rng.below(4) {
        out.push_str(rng.pick(SENTENCES));
    }
    out.push_str("\n\n");
}

fn code(rng: &mut Rng, out: &mut String) {
    let (language, body) = rng.pick(CODE);
    out.push_str("```");
    out.push_str(language);
    out.push('\n');
    for _ in 0..1 + rng.below(3) {
        out.push_str(body);
    }
    out.push_str("```\n\n");
}

fn table(rng: &mut Rng, rows: usize, out: &mut String) {
    out.push_str("| 模块 | 改动前 (ms) | 改动后 (ms) | 说明 |\n|---|---:|---:|---|\n");
    for ix in 0..rows {
        out.push_str(&format!(
            "| `module_{ix}` | {}.{} | {}.{} | {} |\n",
            10 + rng.below(90),
            rng.below(10),
            1 + rng.below(20),
            rng.below(10),
            rng.pick(&["读取路径", "写入路径，含一次落盘", "cache hit", "无变化"]),
        ));
    }
    out.push('\n');
}

fn list(rng: &mut Rng, out: &mut String) {
    for ix in 0..3 + rng.below(4) {
        out.push_str(&format!("{}. {}\n", ix + 1, rng.pick(SENTENCES)));
    }
    out.push('\n');
}

pub fn assistant(rng: &mut Rng, blocks: usize) -> String {
    let mut out = String::new();
    for ix in 0..blocks {
        match rng.below(10) {
            0 => out.push_str(&format!("## 第 {} 步\n\n", ix + 1)),
            1 | 2 => code(rng, &mut out),
            3 => {
                let rows = 3 + rng.below(6);
                table(rng, rows, &mut out)
            }
            4 => list(rng, &mut out),
            _ => paragraph(rng, &mut out),
        }
    }
    if out.is_empty() {
        paragraph(rng, &mut out);
    }
    out
}

pub fn generate(turns: usize) -> Vec<Row> {
    let mut rng = Rng(20_261_225);
    let mut rows = Vec::with_capacity(turns * 3);
    for turn in 0..turns {
        rows.push(Row::User(format!(
            "{}（第 {} 轮）",
            rng.pick(QUESTIONS),
            turn + 1
        )));
        for _ in 0..rng.below(3) {
            let (name, output) = rng.pick(&[
                (
                    "Read",
                    "1  use std::io;\n2  \n3  fn main() -> io::Result<()> {\n4      run()\n5  }",
                ),
                (
                    "Bash",
                    "running 42 tests\ntest result: ok. 42 passed; 0 failed; finished in 1.37s",
                ),
                ("Edit", "- let retries = 1;\n+ let retries = 3;"),
            ]);
            rows.push(Row::Tool {
                name,
                target: format!("src/module_{}/file_{}.rs", rng.below(40), rng.below(200)),
                output: output.to_string(),
                ok: rng.below(12) != 0,
            });
        }
        // 约 1/15 是很长的回答（多数超过 4 KiB），其中一半带 40 行的大表格。
        let text = match rng.below(15) {
            0 => {
                let mut text = assistant(&mut rng, 18);
                if rng.below(2) == 0 {
                    table(&mut rng, 40, &mut text);
                    paragraph(&mut rng, &mut text);
                }
                text
            }
            1..=5 => assistant(&mut rng, 1),
            _ => {
                let blocks = 2 + rng.below(5);
                assistant(&mut rng, blocks)
            }
        };
        rows.push(Row::Assistant(text));
    }
    rows
}
