//! 颜色令牌，数值见设计规格第 2、4、6 节。
//!
//! 十六进制颜色只能写在主题模块里，由 `guard` 里的测试保证。

use gpui_kit::{Hsla, Rgba};

/// 窗口最底层
pub const GROUND: Hsla = hex(0x05090B);

/// 正文
pub const TEXT: Hsla = hex(0xE9F3EF);
/// 第二级文字
pub const TEXT_2: Hsla = hex(0xB6C6C0);
/// 次要文字。两侧栏更透，要用 [`TEXT_3_SIDE`]
pub const TEXT_3: Hsla = hex(0x8DA098);
/// 两侧栏里的次要文字
pub const TEXT_3_SIDE: Hsla = hex(0xA3B5AE);

/// 面板描边、分隔线
pub const LINE: Hsla = rgba(170, 225, 205, 0.11);
/// 控件描边
pub const BORDER: Hsla = rgba(170, 225, 205, 0.20);
/// 悬停底色
pub const HOVER: Hsla = rgba(150, 230, 200, 0.10);
/// 行内代码底色
pub const CHIP: Hsla = rgba(150, 230, 200, 0.12);
/// 代码块、diff 底色
pub const CODE_BG: Hsla = hex(0x070D10);

/// 消息流、审阅、设置的面板
pub const PANEL: Hsla = rgba(6, 12, 15, 0.93);
/// 会话栏、本轮栏的面板
pub const PANEL_SIDE: Hsla = rgba(6, 12, 15, 0.83);
/// 输入框
pub const INPUT: Hsla = hex(0x081013);
/// 面板顶边内侧的高光
pub const PANEL_HIGHLIGHT: Hsla = rgba(210, 255, 238, 0.06);

/// 在推进：填充和文字同色。也用于主要按钮和焦点框
pub const WORK: Hsla = hex(0x6BFFB8);
/// `WORK` 作按钮底色时的文字
pub const ON_WORK: Hsla = hex(0x04150E);

/// 等用户决定：填充。只表示这一个意思，出错用 [`REMOVED_TEXT`]
pub const ASK: Hsla = hex(0xFF5C8A);
/// 等用户决定：文字
pub const ASK_TEXT: Hsla = hex(0xFF86A8);
/// `ASK` 作按钮底色时的文字
pub const ON_ASK: Hsla = hex(0x21050F);
/// 审批卡片描边渐变的两端
pub const ASK_BORDER: [Hsla; 2] = [ASK, hex(0xFFB36B)];
/// 审批卡片内底色
pub const ASK_CARD: Hsla = hex(0x170A11);
/// 审批卡片里的命令框底色
pub const ASK_COMMAND: Hsla = hex(0x0B0508);

/// diff 新增行底色
pub const ADDED_BG: Hsla = hex(0x0C2B23);
/// 新增行里变动的词
pub const ADDED_WORD: Hsla = hex(0x17533F);
/// 新增、已接受的文字
pub const ADDED_TEXT: Hsla = hex(0x7BF0BE);
/// diff 删除行底色
pub const REMOVED_BG: Hsla = hex(0x33131D);
/// 删除行里变动的词
pub const REMOVED_WORD: Hsla = hex(0x6A2238);
/// 删除、已拒绝、出错的文字
pub const REMOVED_TEXT: Hsla = hex(0xFF9DB4);

/// gpui-kit 自带组件里选中的行。两侧栏的列表不能直接用，见设计规格 2.5 节
pub const SELECTED: Hsla = with_alpha(WORK, 0.14);
/// 按下的底色
pub const PRESSED: Hsla = with_alpha(HOVER, 0.20);
/// 选中的文字的底色
pub const SELECTION: Hsla = with_alpha(WORK, 0.25);
/// 警告。和审批卡片描边的一端同色
pub const WARNING: Hsla = ASK_BORDER[1];
/// 提示
pub const INFO: Hsla = TEXT_2;

/// 代码高亮
pub mod syntax {
    use super::*;

    pub const KEYWORD: Hsla = hex(0x8CC8FF);
    pub const STRING: Hsla = hex(0xF2C58C);
    pub const TYPE: Hsla = hex(0x7FE3D4);
    pub const NUMBER: Hsla = hex(0xF2A6C0);
    pub const FUNCTION: Hsla = hex(0xC9E88F);
    pub const COMMENT: Hsla = hex(0x8DA098);

    /// diff 里变动的词（[`ADDED_WORD`]、[`REMOVED_WORD`]）上的文字颜色。
    /// 注释色在这两种底色上不够清楚，换成 [`TEXT_2`]；其余颜色原样返回。
    pub fn on_changed_word(color: Hsla) -> Hsla {
        // 从高亮主题里取出来的颜色经过一次换算，不会和常量完全相等，所以按 8 位色比较
        if to_bytes(color) == to_bytes(COMMENT) {
            TEXT_2
        } else {
            color
        }
    }
}

/// 界面里的 logo。应用图标直接用成品 SVG，它的颜色不进代码。
/// 渐变都是从上到下两个色标。
pub mod logo {
    use super::*;

    pub const TILE: [Hsla; 2] = [hex(0x12504B), hex(0x06161B)];
    pub const TILE_BORDER: Hsla = with_alpha(hex(0x8CFFCB), 0.45);
    pub const RING: [Hsla; 2] = [hex(0xB4FFDD), hex(0x35E0AC)];
    pub const DOT: Hsla = hex(0xF4FFFA);
    /// 等用户决定时的圆点
    pub const DOT_ASK: Hsla = ASK_TEXT;
}

/// 本轮进度环
pub mod ring {
    use super::*;

    /// 空槽
    pub const TRACK: Hsla = hex(0x18282B);
    /// 等待决定的那一段空槽
    pub const TRACK_ASK: Hsla = hex(0x5E2036);
    /// 亮起部分的渐变；分段时每段按高度取两色之间的值
    pub const LIT: [Hsla; 2] = logo::RING;
    /// 圆点，也是完成一步时跑过的亮光
    pub const DOT: Hsla = logo::DOT;
    pub const DOT_ASK: Hsla = ASK_TEXT;
    /// 不批准之后的圆点
    pub const DOT_REJECTED: Hsla = hex(0x71857D);
}

pub(super) const fn with_alpha(color: Hsla, a: f32) -> Hsla {
    Hsla { a, ..color }
}

/// 四舍五入到 8 位色。GPUI 自带的转换会把小数截掉，往返一次差 1
pub(super) fn to_bytes(color: Hsla) -> [u8; 4] {
    let Rgba { r, g, b, a } = color.into();
    [r, g, b, a].map(|channel| (channel * 255.).round() as u8)
}

/// 从 `from` 过渡到 `to`，`t` 是进度。按 RGB 混合，半透明的颜色不会中途变灰
pub fn mix(from: Hsla, to: Hsla, t: f32) -> Hsla {
    if t <= 0. || from == to {
        return from;
    }
    if t >= 1. {
        return to;
    }
    let (from, to) = (Rgba::from(from), Rgba::from(to));
    let a = from.a + (to.a - from.a) * t;
    // 先乘上不透明度再混合，全透明的一端就不会带进自己的颜色
    let channel = |from_channel: f32, to_channel: f32| {
        let (from, to) = (from_channel * from.a, to_channel * to.a);
        if a == 0. {
            0.
        } else {
            (from + (to - from) * t) / a
        }
    };
    Rgba {
        r: channel(from.r, to.r),
        g: channel(from.g, to.g),
        b: channel(from.b, to.b),
        a,
    }
    .into()
}

pub(super) const fn hex(value: u32) -> Hsla {
    let [_, r, g, b] = value.to_be_bytes();
    rgba(r, g, b, 1.)
}

/// GPUI 自己的换算不能在编译期执行，所以这里写一份；算法相同，有测试核对。
pub(super) const fn rgba(r: u8, g: u8, b: u8, a: f32) -> Hsla {
    let (r, g, b) = (r as f32 / 255., g as f32 / 255., b as f32 / 255.);
    let max = if r >= g && r >= b {
        r
    } else if g >= b {
        g
    } else {
        b
    };
    let min = if r <= g && r <= b {
        r
    } else if g <= b {
        g
    } else {
        b
    };
    let delta = max - min;
    let l = (max + min) / 2.;
    if delta == 0. {
        return Hsla { h: 0., s: 0., l, a };
    }
    let s = delta / if l < 0.5 { 2. * l } else { 2. - 2. * l };
    let sector = if max == r {
        let sector = (g - b) / delta;
        if sector < 0. { sector + 6. } else { sector }
    } else if max == g {
        (b - r) / delta + 2.
    } else {
        (r - g) / delta + 4.
    };
    Hsla {
        h: sector / 6.,
        s,
        l,
        a,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: &str = include_str!("../../../../docs/design-aurora.md");

    /// 规格表格里以 `label` 开头的那一行，必须写着这些颜色
    fn assert_row(label: &str, colors: &[Hsla]) {
        let start = format!("| {label} |");
        let row = SPEC
            .lines()
            .find(|line| line.starts_with(&start))
            .unwrap_or_else(|| panic!("规格里没有这一行：{label}"));
        for color in colors {
            let written = written(*color);
            assert!(row.contains(&written), "{label}：规格里不是 {written}");
        }
    }

    /// 按规格的写法输出一个颜色
    fn written(color: Hsla) -> String {
        let ([r, g, b, _], a) = (to_bytes(color), color.a);
        if a == 1. {
            format!("#{r:02X}{g:02X}{b:02X}")
        } else {
            let alpha = format!("{a:.2}");
            format!("rgba({r},{g},{b},{})", alpha.trim_start_matches('0'))
        }
    }

    #[test]
    fn colors_match_the_spec() {
        for (label, color) in [
            ("`ground`", GROUND),
            ("`text`", TEXT),
            ("`text-2`", TEXT_2),
            ("`text-3`", TEXT_3),
            ("`text-3`", TEXT_3_SIDE),
            ("`line`", LINE),
            ("`border`", BORDER),
            ("`hover`", HOVER),
            ("`code-bg`", CODE_BG),
            ("`chip`", CHIP),
            ("输入框", INPUT),
            ("选中的行", SELECTED),
            ("按下", PRESSED),
            ("选中的文字", SELECTION),
            ("警告", WARNING),
            ("提示", INFO),
        ] {
            assert_row(label, &[color]);
        }
        assert_row("在推进 `work`", &[WORK]);
        assert_row("等你决定 `ask`", &[ASK, ASK_TEXT]);
        assert_row("新增", &[ADDED_BG, ADDED_WORD, ADDED_TEXT]);
        assert_row("删除 / 失败", &[REMOVED_BG, REMOVED_WORD, REMOVED_TEXT]);
        // 代码高亮的颜色写在表头的下一行，每格一个
        use syntax::*;
        let syntax = [KEYWORD, STRING, TYPE, NUMBER, FUNCTION, COMMENT];
        assert_row(&format!("`{}`", written(KEYWORD)), &syntax);

        assert_row("底板", &logo::TILE);
        assert_row("圆环", &logo::RING);
        assert_row("空槽", &[ring::TRACK]);
        assert_row("亮起的整环", &ring::LIT);
        assert_row("等待决定的那一段", &[ring::TRACK_ASK]);
        assert_row("圆点", &[logo::DOT]);
        assert!(SPEC.contains("| 圆点 | `#F4FFFA`；等用户决定时 `#FF86A8`；不批准后 `#71857D` |"));
        assert_eq!(written(ring::DOT_REJECTED), "#71857D");
    }

    /// 写在正文里的颜色
    #[test]
    fn colors_in_prose_match_the_spec() {
        for (text, colors) in [
            ("`work` 作按钮底色时文字用 `{}`", vec![ON_WORK]),
            ("`ask` 作按钮底色时文字用 `{}`", vec![ON_ASK]),
            ("审批卡片描边是 `{}` 到 `{}` 的渐变", ASK_BORDER.to_vec()),
            ("卡片内底色 `{}`", vec![ASK_CARD]),
            ("命令框底色 `{}`", vec![ASK_COMMAND]),
            ("顶边内侧有一条 `{}` 的高光", vec![PANEL_HIGHLIGHT]),
            (
                "| `{}`，45% 不透明 |",
                vec![with_alpha(logo::TILE_BORDER, 1.)],
            ),
        ] {
            let text = colors.into_iter().fold(text.to_owned(), |text, color| {
                text.replacen("{}", &written(color), 1)
            });
            assert!(SPEC.contains(&text), "规格里没有：{text}");
        }
        assert_eq!(logo::TILE_BORDER.a, 0.45);

        for (label, panel) in [
            ("消息流、审阅、设置", PANEL),
            ("会话栏、本轮栏", PANEL_SIDE),
        ] {
            let solid = written(panel);
            let rgb = solid.rsplit_once(',').unwrap().0.replace("rgba", "rgb");
            let row = format!("| {label} | `{rgb})` | {:.0}% |", panel.a * 100.);
            assert!(SPEC.contains(&row), "规格里没有：{row}");
        }
    }

    #[test]
    fn mix_goes_from_one_end_to_the_other() {
        assert_eq!(mix(TEXT, WORK, 0.), TEXT);
        assert_eq!(mix(TEXT, WORK, 1.), WORK);
        // 回弹曲线会越过 1
        assert_eq!(mix(TEXT, WORK, 1.02), WORK);
        let [r, g, b, a] = to_bytes(mix(gpui_kit::black(), gpui_kit::white(), 0.5));
        assert_eq!([r, g, b, a], [128, 128, 128, 255]);
        // 从全透明的黑过渡到绿，中途只是半透明的绿，不会发暗
        let half = mix(gpui_kit::transparent_black(), WORK, 0.5);
        assert_eq!(to_bytes(half)[..3], to_bytes(WORK)[..3]);
        assert!((half.a - 0.5).abs() < 1e-4);
    }

    #[test]
    fn conversion_agrees_with_gpui() {
        for value in [0x000000, 0xFFFFFF, 0x808080, 0x6BFFB8, 0xFF5C8A, 0x05090B] {
            let expected = Hsla::from(gpui_kit::rgb(value));
            let actual = hex(value);
            for (a, b) in [
                (actual.h, expected.h),
                (actual.s, expected.s),
                (actual.l, expected.l),
            ] {
                assert!((a - b).abs() < 1e-6, "{value:06X}: {actual:?} {expected:?}");
            }
        }
    }
}
