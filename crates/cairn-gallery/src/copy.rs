//! 陈列页的全部文字。

use std::time::Duration;

use cairn_ui::components::ControlState;

use crate::pages::Page;

pub const WINDOW_TITLE: &str = "Cairn 组件陈列";
pub const BRAND: &str = "Cairn";
pub const USAGE: &str = "用法：cairn-gallery [--page states|motions|corners|selection|brand|aurora]
                     [--reduce-motion system|on|off] [--tier auto|full|lite|static]
                     [--state idle|work|ask|done|new] [--count-frames] [--bench 结果.json] [--sweep 结果.json]
                     [--rest 秒数 结果.json]";

pub const PAGES: &str = "页面";

/// 每一页的名字和一句说明
pub const fn page(page: Page) -> (&'static str, &'static str) {
    match page {
        Page::States => ("组件状态", "五种状态，和实际操作对照"),
        Page::Motions => ("动作重播", "播一次就停，随时可以重来"),
        Page::Corners => ("圆角面板", "滚到哪里都不露直角"),
        Page::Selection => ("选区颜色", "每种文字叠上去的样子"),
        Page::Brand => ("图标与 logo", "界面里的和任务栏上的"),
        Page::Aurora => ("极光", "五种状态，三个档位"),
    }
}

pub const fn state(state: ControlState) -> &'static str {
    match state {
        ControlState::Normal => "正常",
        ControlState::Hover => "悬停",
        ControlState::Pressed => "按下",
        ControlState::Focused => "焦点",
        ControlState::Disabled => "禁用",
    }
}

pub mod reduce_motion {
    pub const TITLE: &str = "减少动效";
    pub const OPTIONS: [&str; 3] = ["系统", "开", "关"];
    pub const REDUCED: &str = "直接显示最终状态";
    pub const FULL: &str = "动作照常播放";
}

pub mod frames {
    use super::*;

    pub const TITLE: &str = "静止计帧";
    pub const START: &str = "开始数";
    pub const IDLE: &str = "等 2 秒，再数 10 秒里重画了几次";
    pub const RUNNING: &str = "正在数，请先别动鼠标和键盘";
    pub const WITH_CARET: &str = "选区颜色，光标在输入框里闪";
    pub const INTRO: &str = "每页先静置 2 秒，再数 10 秒内窗口重画了几次";

    pub fn result(draws: usize) -> String {
        format!("10 秒内重画 {draws} 次")
    }

    pub fn disturbed(draws: usize) -> String {
        format!("  （期间有人动了鼠标或切换了窗口，重画 {draws} 次，不算）")
    }

    /// `draws` 为空：每次都被打断
    pub fn page(title: &str, draws: Option<usize>) -> String {
        match draws {
            Some(draws) => format!("  {title}：{draws} 次"),
            None => format!("  {title}：被打断，没有数成"),
        }
    }

    pub fn control(draws: usize, duration: Duration) -> String {
        let seconds = duration.as_secs();
        let rate = draws as f64 / duration.as_secs_f64();
        format!("  对照，让弧线一直转：{seconds} 秒内 {draws} 次，每秒 {rate:.0} 次")
    }
}

pub mod states {
    pub const LIVE: &str = "实际操作";

    pub const BUTTONS: (&str, &str) = (
        "按钮与开关",
        "悬停时上浮并发光，按下时落回去。焦点框只在用键盘时出现。",
    );
    pub const BUTTON: &str = "普通按钮";
    pub const PRIMARY: &str = "主要按钮";
    pub const ASK: &str = "等待决定";
    pub const SMALL: &str = "小号按钮";
    pub const KEYCAP: &str = "键帽";
    pub const CAPSULE: &str = "标题栏胶囊";
    pub const ICON_CAPSULE: &str = "图标胶囊";
    pub const SWITCH_ON: &str = "开关，开";
    pub const SWITCH_OFF: &str = "开关，关";
    pub const SEGMENTED: &str = "分段选择";

    pub const VIEW_CHANGES: &str = "查看改动";
    pub const ACCEPT: &str = "全部接受";
    pub const APPROVE: &str = "批准";
    pub const ADD: &str = "添加";
    pub const NEW_SESSION: &str = "新会话";
    pub const REVIEW: &str = "审阅";
    pub const SETTINGS: &str = "设置";
    pub const MODES: [&str; 2] = ["询问", "自动"];

    pub const TITLE_BAR: (&str, &str) = ("标题栏", "这些胶囊没有面板垫着，直接浮在极光上。");
    pub const ROWS: (&str, &str) = (
        "列表行与工具行",
        "记号和节点除了颜色，形状也不同，不靠颜色分辨状态。",
    );
    pub const LIST_ROW: &str = "列表行";
    pub const CURRENT_ROW: &str = "正在看的一行";
    pub const STEP_ROW: &str = "工具行";
    pub const ROW_TITLE: &str = "同步游标改成毫秒";
    pub const ROW_SUBTITLE: &str = "正在运行测试";
    pub const ROW_TIME: &str = "2 分钟";
    pub const ASK_TITLE: &str = "升级依赖";
    pub const ASK_SUBTITLE: &str = "等你批准一条命令";
    pub const READ: &str = "读取";
    pub const READ_TARGET: &str = "src\\sync\\cursor.rs";
    pub const READ_TIME: &str = "0.1 秒";

    pub const INPUTS: (&str, &str) = (
        "单行输入与面板",
        "输入框获得焦点时描边亮起，用鼠标点进来也一样。",
    );
    pub const FIELD: &str = "单行输入";
    pub const FIELD_TEXT: &str = "cargo test --workspace";
    pub const FIELD_PLACEHOLDER: &str = "输入一条命令";
    pub const PANEL: &str = "面板";
    pub const PANEL_TITLE: &str = "询问";
    pub const PANEL_BODY: &str = "每一条命令都先问过你，再去执行。";

    pub const READ_ONLY: (&str, &str) = (
        "只显示、不操作",
        "它们没有自己的悬停和按下，跟着所在的按钮、行或胶囊一起变化。",
    );
    pub const TAGS: &str = "标签";
    pub const TAG_NAMES: [&str; 5] = ["新文件", "已接受", "已拒绝", "在推进", "等你决定"];
    pub const STATUS: &str = "状态胶囊";
    pub const STATUS_NAMES: [(&str, Option<&str>); 4] = [
        ("空闲", None),
        ("在推进", Some("8 步")),
        ("等你决定", Some("9 步")),
        ("完成", Some("9 步")),
    ];
    pub const NODES: &str = "步骤节点";
    pub const NODE_NAMES: [&str; 4] = ["待开始", "运行中", "完成", "失败"];
    pub const TITLE_CAPSULE: &str = "品牌与标题";
    pub const SESSION: &str = "同步游标改成毫秒";
    pub const PROJECT: &str = "ledger-sync";
}

pub mod motions {
    pub const REPLAY: &str = "重播";
    pub const REPLAY_ALL: &str = "全部重播";
    pub const HINT: &str = "每个动作只播一次。打开减少动效后再点重播，会直接跳到最后的样子。";

    pub const STEP: (&str, &str) = ("步骤完成", "弧线换成对勾，外圈扩散一下，光带扫过这一行");
    pub const FAILURE: (&str, &str) = ("步骤失败", "弧线换成叉，没有扩散和光带");
    pub const SWEEP: (&str, &str) = ("接受改动", "更宽的光带，前缘有一道亮边");
    pub const NUMBER: (&str, &str) = ("数字滚动", "每一位各自滚到位，任务完成时滚得更久");
    pub const TOGGLE: (&str, &str) = ("开关与分段", "滑块略微冲过头，再弹回来");
    pub const STATUS: (&str, &str) = ("状态切换", "胶囊换颜色，logo 只有圆点变");
    pub const FEEDBACK: (&str, &str) = ("悬停与按下", "上浮、发光，按下时落回去");

    pub const RUN: &str = "运行";
    pub const RUN_TARGET: &str = "cargo test -p ledger-sync";
    pub const RUN_TIME: &str = "4.2 秒";
    pub const EDIT: &str = "修改";
    pub const EDIT_TARGET: &str = "src\\sync\\pull.rs";
    pub const EDIT_FAILED: &str = "文件已被改动";
    pub const DIFF: [(bool, &str); 3] = [
        (false, "let at = row.updated_at.timestamp();"),
        (true, "let at = row.updated_at.timestamp_millis();"),
        (true, "cursor.advance(at, row.id);"),
    ];
    pub const LINES: &str = "行改动";
}

pub mod corners {
    pub const INTRO: (&str, &str) = (
        "左右缩进与上下留白",
        "GPUI 只能裁剪矩形。面板按左右缩进在滚动区外面留出空白，带底色的行滚到边上也不会盖住圆角。",
    );
    pub const TOP: &str = "滚到顶";
    pub const MIDDLE: &str = "滚到中间";
    pub const BOTTOM: &str = "滚到底";
    pub const RECOMMENDED: &str = "推荐";

    pub fn inset(inset: f32) -> String {
        format!("缩进 {inset}")
    }

    pub fn clearance(clearance: f32) -> String {
        format!("上下留白 {clearance}")
    }
}

pub mod selection {
    pub const SAMPLES: (&str, &str) = (
        "同一种文字，四种底色",
        "规格要求后三种底色上只用主要文字。其余几种放在这里，只为比较深浅。",
    );
    pub const BACKGROUNDS: [&str; 4] = ["面板", "选中的行", "按下", "选中的文字"];
    pub const TEXTS: [&str; 8] = [
        "主要文字",
        "第二级文字",
        "次要文字",
        "在推进",
        "等你决定",
        "新增、已接受",
        "删除、出错",
        "警告",
    ];
    pub const SAMPLE: &str = "游标按毫秒比较";

    pub const TRY: (&str, &str) = (
        "自己选一段试试",
        "按住鼠标拖动，或者点进输入框后按 Ctrl+A。选中的底色现在是 25% 的绿色。",
    );
    pub const FIELD: &str = "单行输入";
    pub const FIELD_TEXT: &str = "git log --oneline --since=\"3 days ago\"";
    pub const PARAGRAPH_LABEL: &str = "一段文字";
    pub const PARAGRAPH: &str = "旧的游标只精确到秒，同一秒里写入的两条记录，后一条会被跳过。现在按毫秒比较，毫秒也相同时再比较记录编号，这样重新拉取时不会漏，也不会重复。";
}

pub mod brand {
    pub const LOGO: (&str, &str) = (
        "界面里的 logo",
        "24 像素及以下换成画得更满的一版。等你决定时，只有圆点变色。",
    );
    pub const ASK: &str = "等你决定";
    pub const ICON: (&str, &str) = (
        "应用图标",
        "取自 icon.ico 里的九张图，按原始像素显示。左边接近深色任务栏，右边接近浅色任务栏。",
    );

    pub fn pixels(size: u32) -> String {
        size.to_string()
    }
}

pub mod aurora {
    use cairn_ui::aurora::Rung;
    use cairn_ui::theme::aurora::{AuroraState, Tier};

    pub const STATE: &str = "状态";
    pub const TIER: &str = "特效档位";
    pub const READINGS: &str = "实际呈现";
    pub const LOAD: &str = "模拟显卡吃紧";

    pub const TOUR_BUTTON: &str = "依次演示";
    pub const STEP: &str = "推进一步";
    pub const VIEW: &str = "切换画面";
    pub const READINGS_NOTE: &str = "从这段动画开头数起，画面停了就停在最后的数。";
    pub const ASLEEP_NOTE: &str = "显卡还停在低频，这时漏得多不算画不动。";

    /// 依次演示的顺序，照一次任务的过程排
    pub const TOUR: [AuroraState; 5] = [
        AuroraState::NewSession,
        AuroraState::Work,
        AuroraState::Ask,
        AuroraState::Done,
        AuroraState::Idle,
    ];

    /// 每种状态的名字和一句说明
    pub const fn state(state: AuroraState) -> (&'static str, &'static str) {
        match state {
            AuroraState::Idle => ("空闲", "光压得很低，等你开口。"),
            AuroraState::Work => ("在推进", "绿色亮起来，每走一步，光带缓缓移一次。"),
            AuroraState::Ask => ("等你决定", "整片换成玫红，窗口边缘跟着发光。"),
            AuroraState::Done => ("完成", "先闪亮一次，再安静地落下来。"),
            AuroraState::NewSession => ("新会话", "光带降下来，整条都看得见。"),
        }
    }

    pub fn steps(step: usize) -> String {
        format!("{step} 步")
    }

    /// 和 `pages::aurora` 里的设置同一个顺序
    pub const TIERS: [&str; 4] = ["自动", "完整", "精简", "静态"];

    pub const fn tier(tier: Tier) -> &'static str {
        match tier {
            Tier::Full => "两层贴图，换色加平移，特效全开。",
            Tier::Lite => "只画一层，不平移；没有光幕、扩散环，外发光不做过渡。",
            Tier::Static => "不画贴图，只留底色和窗口边缘，其他等同减少动效。",
        }
    }

    pub const fn rung(rung: Rung) -> &'static str {
        match rung {
            Rung::Full => "现在是“完整”。画不动时先缩短平移，再往下降。",
            Rung::ShortDrift => "现在是“完整”，平移已从 5 秒缩短到 2 秒。",
            Rung::Lite => "已降到“精简”，不会自己升回去；重新选一次再从头来。",
            Rung::Static => "已降到“静态”，不会自己升回去；重新选一次再从头来。",
        }
    }

    pub const INTERVAL: &str = "帧间隔";
    pub const MISSED: &str = "漏刷新";
    pub const CLOCK: &str = "显卡频率";
    const NOTHING: &str = "–";

    pub fn interval(milliseconds: Option<f32>) -> String {
        milliseconds.map_or(NOTHING.into(), |value| format!("{value:.1}"))
    }

    pub fn gpu(milliseconds: Option<f32>) -> String {
        let spent = |value| format!("毫秒，显卡画 {value:.1}");
        milliseconds.map_or("毫秒".into(), spent)
    }

    pub fn share(refreshes: u32, share: f32) -> String {
        format!("/ {refreshes} 次，{:.1}%", share * 100.)
    }

    pub fn clock(mhz: Option<u32>) -> String {
        mhz.map_or(NOTHING.into(), |mhz| mhz.to_string())
    }

    pub fn clock_max(mhz: Option<u32>) -> String {
        mhz.map_or("MHz".into(), |mhz| format!("/ {mhz} MHz"))
    }

    pub fn load(layers: usize) -> String {
        if layers == 0 {
            "改成自动档，再一层层加码，直到画不动".into()
        } else {
            format!("多画了 {layers} 层看不见的贴图")
        }
    }

    pub const LOG_EMPTY: &str = "降档时这里会出现日志。";

    pub const NEW_SESSION: &str = "想从哪里开始？";
    pub const NEW_SESSION_NOTE: &str = "光幕扫过的那一刻，内容正好换掉。";
}

/// 命令行里的性能实测
pub mod bench {
    use std::path::Path;

    use cairn_ui::aurora::{Clock, Rung};
    use serde_json::Value;

    use super::*;

    pub fn gpu(name: &str) -> String {
        format!("显卡：{name}。实测期间请先别动鼠标和键盘")
    }

    pub fn first_frame(milliseconds: Option<u64>) -> String {
        let time = milliseconds.map_or("没有测到".into(), |time| format!("{time} 毫秒"));
        format!("  从启动到第一帧：{time}")
    }

    pub fn phase(row: &Value) -> String {
        format!("  {}：{}", text(&row["name"]), numbers(row))
    }

    pub fn second(second: usize, row: &Value) -> String {
        format!("  第 {second} 秒：{}", numbers(row))
    }

    fn numbers(row: &Value) -> String {
        let (refreshes, missed) = (&row["refreshes"], &row["missed"]);
        let share = 100. * missed.as_f64().unwrap_or(0.) / refreshes.as_f64().unwrap_or(1.).max(1.);
        let disturbed = spoiled(row["disturbed"] == true);
        format!(
            "漏 {missed} / {refreshes}（{share:.2}%），极光自己数到 {} / {}，每帧占用 {} 毫秒；\
             显卡 {} / {} 毫秒，CPU {} / {} 毫秒（中位数 / p99）；频率 {} 到 {} MHz{disturbed}",
            row["meter"]["missed"],
            row["meter"]["refreshes"],
            row["meter"]["gpu_ms"],
            row["gpu_ms"]["p50"],
            row["gpu_ms"]["p99"],
            row["cpu_ms"]["p50"],
            row["cpu_ms"]["p99"],
            row["clock_mhz"]["min"],
            row["clock_mhz"]["max"],
        )
    }

    fn text(value: &Value) -> &str {
        value.as_str().unwrap_or_default()
    }

    pub fn layers(layers: usize) -> String {
        format!("多画 {layers} 层")
    }

    pub fn awake(clock: Option<Clock>) -> String {
        clock.map_or("读不到显卡频率".into(), |Clock { mhz, max }| {
            format!("  叫醒显卡之后：{mhz} / {max} MHz")
        })
    }

    pub fn stopped(name: &str, after: Duration, disturbed: bool) -> String {
        let after = after.as_millis();
        format!("  {name}播完后 {after} 毫秒停止重绘{}", spoiled(disturbed))
    }

    pub fn demoted(rung: Rung, after: Duration) -> String {
        format!(
            "  吃紧 {:.1} 秒：{}",
            after.as_secs_f32(),
            super::aurora::rung(rung)
        )
    }

    fn spoiled(disturbed: bool) -> &'static str {
        if disturbed {
            "；有人动了鼠标或切换了窗口，作废"
        } else {
            ""
        }
    }

    pub fn resting(rest: Duration) -> String {
        format!("自动档，静置 {} 秒", rest.as_secs())
    }

    pub fn after_rest(kept: bool) -> &'static str {
        if kept {
            "没有触发降级"
        } else {
            "触发了降级"
        }
    }

    pub fn saved(path: &Path) -> String {
        format!("结果写到 {}", path.display())
    }

    pub fn not_saved(path: &Path, reason: &std::io::Error) -> String {
        format!("写不了 {}：{reason}", path.display())
    }
}
