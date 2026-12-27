//! 对比度测试：每一组文字和底色都不低于 4.5:1（WCAG 2 的算法）。
//!
//! 半透明的底色按极光最亮处叠加后再算。最亮处的依据见设计规格 2.4 节：
//! 贴图不透明的地方就是该层的纯色，再乘上这个状态的图层不透明度。
//!
//! 看全部结果：`cargo test -p cairn-ui contrast -- --nocapture`

use gpui_kit::{Hsla, Rgba};

use super::aurora::{AuroraState, DONE_FLASH_PEAK, Layers};
use super::color::*;

const MINIMUM: f32 = 4.5;

/// 按规格的数值算出来就低于 4.5:1、等所有者决定的组，附现在的比值。
/// 定下来之后从这里删掉；不要往里加新的。
const PENDING: &[(&str, &str, f32)] = &[
    ("注释", "新增的词", 3.25),
    ("等你决定", "两侧栏悬停", 3.33),
    ("栏内 text-3", "两侧栏悬停", 3.53),
    ("删除", "两侧栏悬停", 3.87),
    ("注释", "删除的词", 4.01),
    ("等你决定", "两侧栏", 4.17),
    ("text-2", "两侧栏悬停", 4.27),
    ("栏内 text-3", "两侧栏", 4.42),
];

/// 名字和颜色
type Named = (&'static str, Hsla);

struct Group {
    text: &'static str,
    background: &'static str,
    ratio: f32,
    /// 比值最低时的极光状态，底色不透明时没有
    state: Option<&'static str>,
}

/// 极光在各状态下最亮的样子
fn backdrops() -> impl Iterator<Item = (&'static str, Rgba)> {
    let state = |state: AuroraState| (name(state), state.layers(false));
    let flash = Layers {
        work: DONE_FLASH_PEAK,
        ask: 0.,
    };
    AuroraState::ALL
        .map(state)
        .into_iter()
        .chain([("完成闪亮", flash)])
        .map(|(name, Layers { work, ask })| {
            let layers = [WORK.opacity(work), ASK.opacity(ask)];
            (name, stack(GROUND.into(), &layers))
        })
}

fn name(state: AuroraState) -> &'static str {
    match state {
        AuroraState::Idle => "空闲",
        AuroraState::Work => "在推进",
        AuroraState::Ask => "等你决定",
        AuroraState::Done => "完成",
        AuroraState::NewSession => "新会话页",
    }
}

fn stack(bottom: Rgba, layers: &[Hsla]) -> Rgba {
    layers.iter().fold(bottom, |below, layer| {
        let above = Rgba::from(*layer);
        let mix = |below: f32, above_channel: f32| below + (above_channel - below) * above.a;
        Rgba {
            r: mix(below.r, above.r),
            g: mix(below.g, above.g),
            b: mix(below.b, above.b),
            a: 1.,
        }
    })
}

fn luminance(color: Rgba) -> f32 {
    let linear = |c: f32| {
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}

fn ratio(text: Hsla, background: Rgba) -> f32 {
    let (a, b) = (luminance(text.into()), luminance(background));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

fn groups() -> Vec<Group> {
    use syntax::*;
    let texts = [("text", TEXT), ("text-2", TEXT_2), ("text-3", TEXT_3)];
    let side_texts = [
        ("text", TEXT),
        ("text-2", TEXT_2),
        ("栏内 text-3", TEXT_3_SIDE),
    ];
    let states = [
        ("在推进", WORK),
        ("等你决定", ASK_TEXT),
        ("新增", ADDED_TEXT),
        ("删除", REMOVED_TEXT),
    ];
    // 行号
    let line_number = [("text-3", TEXT_3)];
    let code = [
        ("text", TEXT),
        ("关键字", KEYWORD),
        ("字符串", STRING),
        ("类型", TYPE),
        ("数字", NUMBER),
        ("函数", FUNCTION),
        ("注释", COMMENT),
    ];

    // 每一行：底色从下往上叠，以及会出现在上面的文字
    let table: Vec<(&str, Vec<Hsla>, Vec<Named>)> = vec![
        ("主面板", vec![PANEL], [&texts[..], &states].concat()),
        (
            "主面板悬停",
            vec![PANEL, HOVER],
            [&texts[..], &states].concat(),
        ),
        ("主面板行内代码", vec![PANEL, CHIP], vec![("text", TEXT)]),
        (
            "两侧栏",
            vec![PANEL_SIDE],
            [&side_texts[..], &states].concat(),
        ),
        (
            "两侧栏悬停",
            vec![PANEL_SIDE, HOVER],
            [&side_texts[..], &states].concat(),
        ),
        ("输入框", vec![INPUT], texts.to_vec()),
        ("代码底", vec![CODE_BG], [&code[..], &line_number].concat()),
        (
            "审批卡片",
            vec![ASK_CARD],
            [&texts[..], &[("等你决定", ASK_TEXT)]].concat(),
        ),
        ("审批命令框", vec![ASK_COMMAND], vec![("text", TEXT)]),
        ("主要按钮", vec![WORK], vec![("按钮文字", ON_WORK)]),
        ("等待决定按钮", vec![ASK], vec![("按钮文字", ON_ASK)]),
        (
            "新增行",
            vec![ADDED_BG],
            [&code[..], &line_number, &[("新增", ADDED_TEXT)]].concat(),
        ),
        (
            "新增的词",
            vec![ADDED_WORD],
            [&code[..], &[("新增", ADDED_TEXT)]].concat(),
        ),
        (
            "删除行",
            vec![REMOVED_BG],
            [&code[..], &line_number, &[("删除", REMOVED_TEXT)]].concat(),
        ),
        (
            "删除的词",
            vec![REMOVED_WORD],
            [&code[..], &[("删除", REMOVED_TEXT)]].concat(),
        ),
    ];

    let mut groups = Vec::new();
    for (background, layers, texts) in &table {
        let opaque = layers[0].a == 1.;
        for (text, color) in texts {
            let (ratio, state) = backdrops()
                .map(|(state, backdrop)| (ratio(*color, stack(backdrop, layers)), state))
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .unwrap();
            groups.push(Group {
                text,
                background,
                ratio,
                state: (!opaque).then_some(state),
            });
        }
    }
    groups
}

#[test]
fn text_is_readable_on_every_background() {
    let mut groups = groups();
    groups.sort_by(|a, b| a.ratio.total_cmp(&b.ratio));
    let rows = groups.iter().map(|group| {
        let Group {
            text,
            background,
            ratio,
            state,
        } = group;
        let state = state.map_or(String::new(), |state| format!("（{state}）"));
        format!("{ratio:6.2}  {text} / {background}{state}\n")
    });
    println!("共 {} 组\n{}", groups.len(), rows.collect::<String>());

    let pending = |group: &Group| {
        PENDING
            .iter()
            .find(|(text, background, _)| (*text, *background) == (group.text, group.background))
    };
    for group in &groups {
        let name = format!("{} / {} = {:.2}", group.text, group.background, group.ratio);
        match pending(group) {
            None => assert!(group.ratio >= MINIMUM, "对比度低于 {MINIMUM}：{name}"),
            Some((.., known)) => {
                assert!(group.ratio < MINIMUM, "已经达标，从 PENDING 里删掉：{name}");
                assert!(group.ratio > known - 0.01, "比 {known} 更低了：{name}");
            }
        }
    }
    let known = groups.iter().filter(|group| pending(group).is_some());
    assert_eq!(known.count(), PENDING.len(), "PENDING 里有不存在的组");
}

#[test]
fn ratio_matches_known_values() {
    let (black, white) = (gpui_kit::black(), gpui_kit::white());
    assert!((ratio(white, black.into()) - 21.).abs() < 0.01);
    assert!((ratio(white, white.into()) - 1.).abs() < 0.01);
    // 半透明叠加：黑底上盖一半的白，得到中灰
    let gray = stack(black.into(), &[white.opacity(0.5)]);
    assert!((gray.r - 0.5).abs() < 1e-4);
}
