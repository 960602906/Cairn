//! 动作的时长和曲线。时长见设计规格第 4 到 6 节。
//! 曲线规格里写了的照规格，没写的取自效果图。
//!
//! 减少动效开启时，这里取出来的延迟和时长一律是 0：动作不播放，直接显示最终状态。
//! 所以时长只能通过 [`Motion`] 的方法取，不能绕过它。
//! 弧线、光带这类只在过程中出现的东西，用 `cx.reduce_motion()` 判断后不画。

use std::time::Duration;

use gpui_kit::App;
use gpui_kit::base::{Easing, Transition};

/// 缓出
pub const OUT: Easing = bezier(0.16, 1., 0.3, 1.);
/// 回弹：越过终点约 2% 再回来。规格允许用弹簧；用曲线是因为它到点就停，没有收尾的余振
pub const BACK: Easing = bezier(0.2, 1.25, 0.35, 1.);

/// 一个动作的延迟、时长和曲线
#[derive(Clone, Debug)]
pub struct Motion {
    delay: Duration,
    duration: Duration,
    easing: Easing,
}

impl Motion {
    const fn new(milliseconds: u64, easing: Easing) -> Self {
        Self {
            delay: Duration::ZERO,
            duration: Duration::from_millis(milliseconds),
            easing,
        }
    }

    /// 只有时间点或间隔，用 [`Motion::delay`] 取
    const fn at(milliseconds: u64) -> Self {
        Self::new(0, Easing::Linear).after(milliseconds)
    }

    const fn after(mut self, milliseconds: u64) -> Self {
        self.delay = Duration::from_millis(milliseconds);
        self
    }

    pub fn delay(&self, cx: &App) -> Duration {
        unless_reduced(self.delay, cx.reduce_motion())
    }

    pub fn duration(&self, cx: &App) -> Duration {
        unless_reduced(self.duration, cx.reduce_motion())
    }

    /// 延迟和时长一起取。给不经过 `cx` 就能算的地方用，规则一样
    pub(crate) fn timing(&self, reduced: bool) -> (Duration, Duration) {
        let time = |time| unless_reduced(time, reduced);
        (time(self.delay), time(self.duration))
    }

    pub fn easing(&self) -> &Easing {
        &self.easing
    }

    /// 交给 gpui-kit 的 `transition` 使用
    pub fn transition(&self, cx: &App) -> Transition {
        Transition::new(self.duration(cx))
            .delay(self.delay(cx))
            .easing(self.easing.clone())
    }
}

/// 规格第 7 节的规则：没有例外，换色和淡入淡出也直接到位
const fn unless_reduced(time: Duration, reduced: bool) -> Duration {
    if reduced { Duration::ZERO } else { time }
}

const fn bezier(x1: f32, y1: f32, x2: f32, y2: f32) -> Easing {
    Easing::CubicBezier { x1, y1, x2, y2 }
}

/// 定义动作，并给测试留一份完整的清单
macro_rules! motions {
    ($($(#[$doc:meta])* $name:ident = $motion:expr;)+) => {
        $($(#[$doc])* pub const $name: Motion = $motion;)+

        #[cfg(test)]
        const ALL: &[(&str, Motion)] = &[$((stringify!($name), $name)),+];
    };
}

motions! {
    /// 发送消息：气泡弹到位，光尾同时消失
    SEND_RISE = Motion::new(620, BACK);
    /// 发送消息：边缘的余光
    SEND_GLOW = Motion::new(1500, Easing::EaseOut);

    /// 步骤开始：工具行淡入，竖线长出
    STEP_ENTER = Motion::new(350, OUT);
    /// 步骤运行中：弧线转一圈
    STEP_SPIN = Motion::new(900, Easing::Linear);
    /// 步骤完成：对勾描出
    STEP_CHECK = Motion::new(320, Easing::EaseOut);
    /// 步骤完成：节点外扩散一圈
    STEP_RIPPLE = Motion::new(600, Easing::EaseOut);
    /// 步骤完成：光带扫过这一行
    STEP_SWEEP = Motion::new(700, Easing::EaseOut);

    /// 流式文字从 `WORK` 冷却到正文色，每段按自己的到达时间算
    STREAM_COOL = Motion::new(850, Easing::EaseOut);

    /// 改文件：每行 diff 滑入
    DIFF_LINE = Motion::new(380, OUT);
    /// 改文件：相邻两行错开的时间
    DIFF_LINE_STAGGER = Motion::at(120);

    /// 审批到达：卡片弹起
    ASK_RISE = Motion::new(620, BACK);
    /// 审批到达：描边渐变转一圈
    ASK_BORDER_TURN = Motion::new(1500, OUT);
    /// 审批到达：光晕
    ASK_GLOW = Motion::new(1700, Easing::EaseOut);
    /// 批准：卡片收成一条光
    APPROVE_SHUT = Motion::new(320, bezier(0.7, 0., 0.8, 0.3));
    /// 批准：从收拢开始到光飞抵进度环
    APPROVE_FLY = Motion::new(740, Easing::Linear);
    /// 不批准：卡片下沉淡出
    REJECT_SINK = Motion::new(400, Easing::EaseIn);

    /// 任务完成：极光闪亮一次
    DONE_FLASH = Motion::new(2200, Easing::EaseOut);
    /// 任务完成：数字滚动到位
    DONE_NUMBER = Motion::new(1300, OUT);

    /// 接受改动：光带扫过
    ACCEPT_SWEEP = Motion::new(660, bezier(0.4, 0., 0.5, 1.));
    /// 接受改动：边框亮起
    ACCEPT_BORDER = Motion::new(1100, Easing::EaseOut);
    /// 拒绝改动：变灰
    DISCARD_GRAY = Motion::new(250, Easing::Ease);
    /// 拒绝改动：逐行下沉
    DISCARD_SINK = Motion::new(300, Easing::EaseIn);
    /// 接受或拒绝之后收成一行
    CHANGE_COLLAPSE = Motion::new(340, bezier(0.6, 0., 0.2, 1.));

    /// 切换画面：光幕横扫整窗
    VIEW_CURTAIN = Motion::new(720, bezier(0.4, 0.1, 0.5, 0.9));
    /// 切换画面：光幕开始后多久换内容
    VIEW_SWAP = Motion::at(250);

    /// 新会话页：山脊升起
    NEW_SESSION_RIDGE = Motion::new(800, OUT);
    /// 新会话页：输入卡片浮上来
    NEW_SESSION_CARD = Motion::new(600, OUT);
    /// 新会话页：logo 落到卡片上沿
    NEW_SESSION_LOGO = Motion::new(600, bezier(0.5, 0., 0.6, 1.));
    /// 新会话页：全部到位
    NEW_SESSION_TOTAL = Motion::at(1900);

    /// 组件悬停、按下、获得焦点时的过渡，见规格第 6 节
    FEEDBACK = Motion::new(250, Easing::Ease);
    /// 状态胶囊换颜色，见规格第 6 节
    STATUS = Motion::new(400, Easing::Ease);
    /// 数字平时滚动到新值；任务完成时用更长的 [`DONE_NUMBER`]。见规格第 6 节
    NUMBER = Motion::new(800, OUT);

    /// 开关滑块
    SWITCH = Motion::new(280, BACK);
    /// 权限闸门滑块
    GATE = Motion::new(500, BACK);

    /// 整环完成一步：亮光从上端跑到下端
    RING_PULSE = Motion::new(700, bezier(0.5, 0., 0.3, 1.));
    /// 整环全部完成：亮满
    RING_FILL = Motion::new(450, Easing::Ease);
    /// 分段环完成一步：下一段描出
    RING_SEGMENT = Motion::new(550, bezier(0.4, 0., 0.2, 1.));
    /// 等用户决定：圆点外移，空槽变色
    RING_ASK = Motion::new(500, bezier(0.3, 0.7, 0.3, 1.));
    /// 批准：圆点弹回
    RING_APPROVE_DOT = Motion::new(420, BACK).after(660);
    /// 批准：这一段描出
    RING_APPROVE_SEGMENT = Motion::new(550, bezier(0.4, 0., 0.2, 1.)).after(900);
    /// 不批准：圆点退回
    RING_REJECT = Motion::new(500, OUT);
    /// 分段环全部完成：每段闪白
    RING_FLASH = Motion::new(500, Easing::EaseOut);
    /// 分段环全部完成：相邻两段的间隔
    RING_FLASH_STAGGER = Motion::at(55);
    /// 知道总步数后，整环换成分段
    RING_SPLIT = Motion::new(300, Easing::Ease);

    /// 极光换状态时的不透明度
    AURORA_FADE = Motion::new(1100, Easing::Ease);
    /// 极光换状态时的窗口边缘光
    AURORA_EDGE = Motion::new(900, Easing::Ease);
    /// 每推进一步，贴图平移一次
    AURORA_DRIFT = Motion::new(5000, bezier(0.35, 0., 0.25, 1.));
    /// 显卡吃紧时先换成这个短的，还不够才降档，见规格第 8 节
    AURORA_DRIFT_SHORT = Motion::new(2000, bezier(0.35, 0., 0.25, 1.));

    /// logo 圆点随状态变色
    LOGO_DOT = Motion::new(450, Easing::Ease);

    /// 启动：圆环画出，背景极光同时暗下去
    BOOT_RING = Motion::new(380, bezier(0.5, 0., 0.3, 1.)).after(160);
    /// 启动：光从右侧射入，圆点沿着它落进开口
    BOOT_DOT = Motion::new(380, bezier(0.5, 0., 0.5, 1.)).after(240);
    /// 启动：圆点归位，极光亮满，波纹散开
    BOOT_RELEASE = Motion::at(620);
    /// 启动：logo 飞进标题栏
    BOOT_LOGO_FLY = Motion::new(350, bezier(0.6, 0., 0.15, 1.)).after(770);
    /// 启动：各面板入场，到全部到位为止
    BOOT_PANELS = Motion::new(680, OUT).after(920);
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: &str = include_str!("../../../../docs/design-aurora.md");

    #[test]
    fn durations_match_the_spec() {
        for (label, motions) in [
            ("发送消息", vec![SEND_RISE, SEND_GLOW]),
            ("步骤开始", vec![STEP_ENTER, STEP_SPIN]),
            ("步骤完成", vec![STEP_CHECK, STEP_RIPPLE, STEP_SWEEP]),
            ("流式回复", vec![STREAM_COOL]),
            ("改文件", vec![DIFF_LINE, DIFF_LINE_STAGGER]),
            (
                "审批到达",
                vec![ASK_RISE, ASK_BORDER_TURN, ASK_GLOW, RING_ASK],
            ),
            ("批准", vec![APPROVE_SHUT, APPROVE_FLY]),
            ("不批准", vec![REJECT_SINK, RING_REJECT]),
            ("任务完成", vec![DONE_FLASH, DONE_NUMBER]),
            (
                "接受改动",
                vec![ACCEPT_SWEEP, ACCEPT_BORDER, CHANGE_COLLAPSE],
            ),
            (
                "拒绝改动",
                vec![DISCARD_GRAY, DISCARD_SINK, CHANGE_COLLAPSE],
            ),
            ("切换画面", vec![VIEW_CURTAIN, VIEW_SWAP]),
            (
                "新会话页",
                vec![
                    NEW_SESSION_RIDGE,
                    NEW_SESSION_CARD,
                    NEW_SESSION_LOGO,
                    NEW_SESSION_TOTAL,
                ],
            ),
            ("开关、权限闸门", vec![SWITCH, GATE]),
        ] {
            // 第 5、6 节都有"新会话页"开头的行，取第 6 节的
            let start = format!("| {label} |");
            let section = SPEC.split_once("## 6. 关键时刻").unwrap().1;
            let row = section.lines().find(|line| line.starts_with(&start));
            let row = row.unwrap_or_else(|| panic!("规格里没有这一行：{label}"));
            for motion in motions {
                for time in [motion.delay, motion.duration] {
                    let time = time.as_millis();
                    let written = time == 0 || row.contains(&time.to_string());
                    assert!(written, "{label}：规格里没有 {time}");
                }
            }
        }
        // 写在别处的
        for text in [
            "不透明度过渡 1100 ms，边缘光过渡 900 ms",
            "历时 5000 ms",
            "过渡约 450 ms",
            "| 700 |",
            "| 亮光再跑一次，整环亮到 100%，圆点扩散一圈 | 亮满 450 |",
            "下一段沿弧线描出，先白后转薄荷色 | 550 |",
            "第 660 起圆点 420，第 900 起描出 550",
            "每段 500，间隔 55",
            "同时进行，300 毫秒",
            "| 160 到 540 | 圆环画出",
            "| 240 起 |",
            "圆点沿着它在 620 前后落进",
            "| 770 到 1120 | logo 飞进标题栏",
            "| 920 起 | 各面板入场，约 1600 全部到位",
        ] {
            assert!(SPEC.contains(text), "规格里没有：{text}");
        }
        for (start, motion, end) in [
            (160, BOOT_RING, 540),
            (240, BOOT_DOT, 620),
            (620, BOOT_RELEASE, 620),
            (770, BOOT_LOGO_FLY, 1120),
            (920, BOOT_PANELS, 1600),
        ] {
            assert_eq!(motion.delay, Duration::from_millis(start));
            assert_eq!(motion.delay + motion.duration, Duration::from_millis(end));
        }
    }

    #[test]
    fn named_curves_match_the_spec() {
        assert!(SPEC.contains(r#""缓出"指 `cubic-bezier(.16,1,.3,1)`"#));
        assert!(matches!(
            OUT,
            Easing::CubicBezier {
                x1: 0.16,
                y1: 1.,
                x2: 0.3,
                y2: 1.
            }
        ));
        // 回弹要越过终点，但不能明显过头
        let peak = (0..=100).map(|t| BACK.sample(t as f32 / 100.));
        let peak = peak.fold(0., f32::max);
        assert!((1.01..1.05).contains(&peak), "{peak}");
    }

    #[test]
    fn every_motion_finishes_at_its_target() {
        for (name, motion) in ALL {
            assert!((motion.easing.sample(0.)).abs() < 1e-3, "{name}");
            assert!((motion.easing.sample(1.) - 1.).abs() < 1e-3, "{name}");
        }
    }

    /// 规格第 7 节：开启后全部直接显示最终状态，一个都不能漏
    #[test]
    fn reduced_motion_plays_nothing() {
        for (name, motion) in ALL {
            assert!(motion.delay + motion.duration > Duration::ZERO, "{name}");
            for time in [motion.delay, motion.duration] {
                assert_eq!(unless_reduced(time, false), time, "{name}");
                assert_eq!(unless_reduced(time, true), Duration::ZERO, "{name}");
            }
        }
    }
}
