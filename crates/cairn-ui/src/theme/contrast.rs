//! 对比度测试：每一组文字和底色都不低于 4.5:1（WCAG 2 的算法）。
//!
//! 半透明的底色按极光最亮处叠加后再算。最亮处的依据见设计规格 2.4 节：
//! 贴图不透明的地方就是该层的纯色，再乘上这个状态的图层不透明度。
//! 贴图里真的没有更亮的像素，由 `aurora::texture` 里的测试保证。
//!
//! 三个档位、减少动效开和关、五种状态以及它们之间过渡的每一刻都算在内。
//!
//! 看全部结果：`cargo test -p cairn-ui contrast -- --nocapture`

use std::collections::HashSet;

use gpui_kit::{Hsla, Rgba};

use super::aurora::{AuroraState, Layers, Tier};
use super::color::*;
use super::control::{button, capsule, disabled, keycap, row, status, step, tag};

use crate::aurora::transition;

const MINIMUM: f32 = 4.5;

/// 名字和颜色
type Named = (&'static str, Hsla);

struct Group {
    text: &'static str,
    background: &'static str,
    ratio: f32,
    /// 比值最低时的极光状态，底色不透明时没有
    state: Option<String>,
}

/// 档位，以及有没有减少动效
type Setting = (Tier, bool);

fn settings() -> impl Iterator<Item = Setting> {
    let reduced = [false, true];
    Tier::ALL
        .into_iter()
        .flat_map(move |tier| reduced.map(|reduced| (tier, reduced)))
}

/// 极光可能出现的每一种亮度，按最亮处算
fn backdrops((tier, reduced): Setting) -> Vec<(String, Rgba)> {
    let mut seen = HashSet::new();
    let mut backdrops = Vec::new();
    // 先放五种状态本身，再放它们之间的过渡，这样比值最低的一组优先报状态的名字
    let states = AuroraState::ALL;
    let steady = states.map(|state| (state, state));
    let changes = states.map(|from| states.map(|to| (from, to)));
    for (from, to) in steady.into_iter().chain(changes.into_iter().flatten()) {
        for (time, Layers { work, ask }) in transition(from, to, tier, reduced) {
            // 差别小于千分之一的只算一次
            if !seen.insert([work, ask].map(|opacity| (opacity * 1000.).round() as u32)) {
                continue;
            }
            let name = if from == to {
                name(to).to_owned()
            } else {
                format!("{}到{}，第 {time} 毫秒", name(from), name(to))
            };
            let layers = [WORK.opacity(work), ASK.opacity(ask)];
            backdrops.push((name, stack(GROUND.into(), &layers)));
        }
    }
    backdrops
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
    // 半透明的文字（键帽）先叠到底色上
    let (a, b) = (luminance(stack(background, &[text])), luminance(background));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

type Row = (&'static str, Vec<Hsla>, Vec<Named>);

/// 基础组件自己的底色，数值在 [`control`](super::control)
fn controls() -> Vec<Row> {
    let text = [("text", TEXT)];
    let off = [("禁用", disabled::TEXT)];
    let key = |color: Hsla| ("键帽", color.opacity(keycap::TEXT_OPACITY));
    let tags = [
        ("普通标签", TEXT_2),
        ("新增标签", ADDED_TEXT),
        ("删除标签", REMOVED_TEXT),
        ("在推进标签", WORK),
        ("等你决定标签", ASK_TEXT),
    ];
    let mut rows: Vec<Row> = vec![
        ("普通按钮", vec![PANEL], vec![key(TEXT)]),
        ("普通按钮悬停", vec![PANEL, HOVER], vec![key(TEXT)]),
        ("主要按钮", vec![WORK], vec![key(ON_WORK)]),
        (
            "主要按钮悬停",
            vec![button::PRIMARY_HOVER],
            vec![("按钮文字", ON_WORK), key(ON_WORK)],
        ),
        (
            "主要按钮按下",
            vec![button::PRIMARY_PRESSED],
            vec![("按钮文字", ON_WORK), key(ON_WORK)],
        ),
        ("等待决定按钮", vec![ASK], vec![key(ON_ASK)]),
        (
            "等待决定按钮悬停",
            vec![button::ASK_HOVER],
            vec![("按钮文字", ON_ASK), key(ON_ASK)],
        ),
        (
            "等待决定按钮按下",
            vec![button::ASK_PRESSED],
            vec![("按钮文字", ON_ASK), key(ON_ASK)],
        ),
        ("主面板", vec![PANEL, disabled::FILL], off.to_vec()),
        (
            "胶囊",
            vec![capsule::FILL],
            vec![
                ("text", TEXT),
                ("text-2", TEXT_2),
                ("说明", capsule::SUBTITLE),
                ("禁用", TEXT_3_SIDE),
            ],
        ),
        (
            "胶囊悬停",
            vec![capsule::HOVER],
            vec![("text", TEXT), ("说明", capsule::SUBTITLE)],
        ),
        ("胶囊按下", vec![capsule::PRESSED], text.to_vec()),
        (
            "胶囊计数",
            vec![capsule::COUNT_FILL],
            vec![("计数", capsule::COUNT_TEXT)],
        ),
        (
            "状态胶囊",
            vec![status::FILL],
            vec![
                ("text", TEXT),
                ("步数", TEXT_2),
                ("在推进", WORK),
                ("等你决定", ASK_TEXT),
            ],
        ),
        (
            "工具行悬停",
            vec![PANEL],
            vec![("目标", step::TARGET_HOVER)],
        ),
        (
            "工具行按下",
            vec![PANEL, HOVER],
            vec![("目标", step::TARGET_HOVER), ("运行中", WORK)],
        ),
        ("列表行", vec![PANEL_SIDE], vec![("禁用", TEXT_3_SIDE)]),
    ];
    // 当前行的渐变取最亮的左端。次要文字用 text-2 最低只有 3.49，所以当前行只用 text
    for (name, hovered, pressed, [left, _]) in [
        ("当前行", "当前行悬停", "当前行按下", row::CURRENT),
        (
            "等你决定的当前行",
            "等你决定的当前行悬停",
            "等你决定的当前行按下",
            row::CURRENT_ASK,
        ),
    ] {
        rows.push((name, vec![PANEL_SIDE, left], text.to_vec()));
        rows.push((hovered, vec![PANEL_SIDE, left, HOVER], text.to_vec()));
        rows.push((pressed, vec![PANEL_SIDE, left, PRESSED], text.to_vec()));
    }
    for named in tags {
        let fill = named.1.opacity(tag::FILL_OPACITY);
        rows.push(("主面板标签", vec![PANEL, fill], vec![named]));
        rows.push(("两侧栏标签", vec![PANEL_SIDE, fill], vec![named]));
    }
    rows
}

fn groups(setting: Setting) -> Vec<Group> {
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
    let changed_word = code.map(|(name, color)| (name, on_changed_word(color)));

    // 每一行：底色从下往上叠，以及会出现在上面的文字
    let table: Vec<Row> = vec![
        ("主面板", vec![PANEL], [&texts[..], &states].concat()),
        (
            "主面板悬停",
            vec![PANEL, HOVER],
            [&texts[..], &states].concat(),
        ),
        ("主面板行内代码", vec![PANEL, CHIP], vec![("text", TEXT)]),
        // 下面三种底色上只用 `text`，见设计规格 2.5 节
        (
            "主面板选中的行",
            vec![PANEL, SELECTED],
            vec![("text", TEXT)],
        ),
        ("主面板按下", vec![PANEL, PRESSED], vec![("text", TEXT)]),
        (
            "主面板选中的文字",
            vec![PANEL, SELECTION],
            vec![("text", TEXT)],
        ),
        (
            "两侧栏选中的行",
            vec![PANEL_SIDE, SELECTED],
            vec![("text", TEXT)],
        ),
        (
            "两侧栏按下",
            vec![PANEL_SIDE, PRESSED],
            vec![("text", TEXT)],
        ),
        ("主面板", vec![PANEL], vec![("警告", WARNING)]),
        ("两侧栏", vec![PANEL_SIDE], vec![("警告", WARNING)]),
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
            [&changed_word[..], &[("新增", ADDED_TEXT)]].concat(),
        ),
        (
            "删除行",
            vec![REMOVED_BG],
            [&code[..], &line_number, &[("删除", REMOVED_TEXT)]].concat(),
        ),
        (
            "删除的词",
            vec![REMOVED_WORD],
            [&changed_word[..], &[("删除", REMOVED_TEXT)]].concat(),
        ),
    ];

    let table = [table, controls()].concat();

    let backdrops = backdrops(setting);
    let mut groups = Vec::new();
    for (background, layers, texts) in &table {
        let opaque = layers[0].a == 1.;
        for (text, color) in texts {
            let (ratio, state) = backdrops
                .iter()
                .map(|(state, backdrop)| (ratio(*color, stack(*backdrop, layers)), state))
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .unwrap();
            groups.push(Group {
                text,
                background,
                ratio,
                state: (!opaque).then(|| state.clone()),
            });
        }
    }
    groups
}

#[test]
fn text_is_readable_on_every_background() {
    let mut low = 0;
    for (tier, reduced) in settings() {
        let mut groups = groups((tier, reduced));
        groups.sort_by(|a, b| a.ratio.total_cmp(&b.ratio));
        let motion = if reduced { "，减少动效" } else { "" };
        println!("{tier:?}{motion}：{} 组，由低到高", groups.len());
        for group in &groups {
            let Group {
                text,
                background,
                ratio,
                state,
            } = group;
            let state = state.as_ref();
            let state = state.map_or(String::new(), |state| format!("（{state}）"));
            println!("{ratio:6.2}  {text} / {background}{state}");
        }
        low += groups.iter().filter(|group| group.ratio < MINIMUM).count();
    }
    assert_eq!(low, 0, "有 {low} 组低于 {MINIMUM}，见上面的列表");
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

/// 该算的都算到了：每一档的最终样子、完成时的闪亮、两层都亮着的中途
#[test]
fn backdrops_cover_tiers_and_transitions() {
    let covers = |setting: Setting, work: f32, ask: f32| {
        let expected = stack(GROUND.into(), &[WORK.opacity(work), ASK.opacity(ask)]);
        backdrops(setting).iter().any(|(_, backdrop)| {
            let near = |a: f32, b: f32| (a - b).abs() < 0.01;
            near(backdrop.r, expected.r) && near(backdrop.g, expected.g)
        })
    };
    assert_eq!(settings().count(), 6);
    for (tier, reduced) in settings() {
        for state in AuroraState::ALL {
            let Layers { work, ask } = state.layers_at(tier, reduced);
            assert!(covers((tier, reduced), work, ask), "{state:?} {tier:?}");
        }
    }
    assert!(covers((Tier::Full, false), 1., 0.));
    assert!(covers((Tier::Full, false), 0.455, 0.475));
}
