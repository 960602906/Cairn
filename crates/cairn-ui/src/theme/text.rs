//! 字号层级和字体回退，数值见设计规格第 3 节。
//!
//! 用法：`div().text_role(text::BODY, cx)`，一次设好字体、字号、行高和字重。
//! 窗口最外层也要设一次 [`UI`]：gpui-kit 的组件只改字体名，中文回退靠从外层继承。

use gpui_kit::{App, Font, FontFallbacks, FontWeight, Global, Pixels, Styled, font, px};

/// 一种用途的文字
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextRole {
    pub family: Family,
    pub size: Pixels,
    pub line_height: Pixels,
    pub weight: FontWeight,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    /// 界面
    Ui,
    /// 标题
    Heading,
    /// 等宽
    Mono,
    /// 数字
    Number,
}

/// 消息正文
pub const BODY: TextRole = role(Family::Ui, 14., 23., FontWeight::NORMAL);
/// 输入框
pub const INPUT: TextRole = role(Family::Ui, 14., 22., FontWeight::NORMAL);
/// 界面文字
pub const UI: TextRole = role(Family::Ui, 13., 20., FontWeight::NORMAL);
/// 说明
pub const CAPTION: TextRole = role(Family::Ui, 12., 18., FontWeight::NORMAL);
/// 代码、工具目标、diff
pub const CODE: TextRole = role(Family::Mono, 12.5, 20., FontWeight::NORMAL);
/// 审批卡片标题
pub const ASK_TITLE: TextRole = role(Family::Ui, 17., 24., FontWeight::SEMIBOLD);
/// 设置页标题
pub const SETTINGS_TITLE: TextRole = role(Family::Ui, 24., 32., FontWeight::SEMIBOLD);
/// 新会话标题
pub const NEW_SESSION_TITLE: TextRole = role(Family::Heading, 40., 52., FontWeight::SEMIBOLD);
/// 大数字：补回行数、剩余处数
pub const BIG_NUMBER: TextRole = role(Family::Number, 46., 46., FontWeight::SEMIBOLD);

const fn role(family: Family, size: f32, line_height: f32, weight: FontWeight) -> TextRole {
    TextRole {
        family,
        size: px(size),
        line_height: px(line_height),
        weight,
    }
}

pub trait TextRoleExt: Styled {
    fn text_role(self, role: TextRole, cx: &App) -> Self {
        let mut font = role.family.font(cx).clone();
        font.weight = role.weight;
        self.font(font)
            .text_size(role.size)
            .line_height(role.line_height)
    }
}

impl<T: Styled> TextRoleExt for T {}

impl Family {
    /// 按先后顺序，前面的没有安装就用后面的
    const fn chain(self) -> &'static [&'static str] {
        match self {
            Self::Ui => &["Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI"],
            Self::Heading => &[
                "Segoe UI Variable Display",
                "Segoe UI",
                "Microsoft YaHei UI",
            ],
            Self::Mono => &["Cascadia Code", "Cascadia Mono", "Consolas"],
            Self::Number => &["Bahnschrift", "Segoe UI Variable Display"],
        }
    }

    /// 已经选好的字体。复制它只增加引用计数，不分配内存
    pub fn font(self, cx: &App) -> &Font {
        &cx.global::<Fonts>().0[self as usize]
    }
}

struct Fonts([Font; 4]);

impl Global for Fonts {}

/// 在每条回退链里选出这台机器装了的字体，启动时做一次。
///
/// 不能只把后面几个写进 `Font::fallbacks`：它只管缺字，首选字体没有安装时
/// GPUI 会直接换成自己的默认字体，等宽字体就会变成不等宽的。
pub(super) fn init(cx: &mut App) {
    let fonts = [Family::Ui, Family::Heading, Family::Mono, Family::Number].map(|family| {
        let chain = family.chain();
        let chosen = first_installed(chain, |name| is_installed(name, cx));
        let mut font = font(chain[chosen]);
        let rest = chain[chosen + 1..].iter().map(ToString::to_string);
        font.fallbacks = Some(FontFallbacks::from_fonts(rest.collect()));
        font
    });
    cx.set_global(Fonts(fonts));
}

/// 都没有安装时取最后一个
fn first_installed(chain: &[&'static str], is_installed: impl Fn(&'static str) -> bool) -> usize {
    chain
        .iter()
        .position(|name| is_installed(name))
        .unwrap_or(chain.len() - 1)
}

/// GPUI 没有直接的查询接口。没安装的字体都会换成同一个默认字体，
/// 所以和一个不存在的字体比较；默认字体自己要按名字认。
fn is_installed(name: &'static str, cx: &App) -> bool {
    let text_system = cx.text_system();
    let fallback = text_system.resolve_font(&font("cairn-not-installed"));
    text_system.resolve_font(&font(name)) != fallback
        || text_system
            .get_font_for_id(fallback)
            .is_some_and(|font| font.family == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: &str = include_str!("../../../../docs/design-aurora.md");

    #[test]
    fn roles_match_the_spec() {
        for (line, role) in [
            ("| 消息正文、输入框 | 14 / 23（输入框 14 / 22） |", BODY),
            ("| 界面文字 | 13 / 20 |", UI),
            ("| 说明 | 12 / 18 |", CAPTION),
            ("| 代码、工具目标、diff | 12.5 / 20 |", CODE),
            ("| 审批卡片标题 | 17 / 24，半粗 |", ASK_TITLE),
            ("| 设置页标题 | 24 / 32，半粗 |", SETTINGS_TITLE),
            ("| 新会话标题 | 40 / 52，半粗 |", NEW_SESSION_TITLE),
            (
                "| 大数字（补回行数、剩余处数） | 46 / 46，半粗 |",
                BIG_NUMBER,
            ),
        ] {
            assert!(SPEC.contains(line), "规格里没有：{line}");
            let size = format!(
                "| {} / {}",
                f32::from(role.size),
                f32::from(role.line_height)
            );
            assert!(line.contains(&size), "{line} 与 {size} 不符");
            assert_eq!(line.contains("半粗"), role.weight == FontWeight::SEMIBOLD);
        }
        assert_eq!((INPUT.size, INPUT.line_height), (px(14.), px(22.)));
    }

    #[test]
    fn font_chains_match_the_spec() {
        for (label, family) in [
            ("界面字体", Family::Ui),
            ("标题字体", Family::Heading),
            ("等宽字体", Family::Mono),
            ("数字字体", Family::Number),
        ] {
            let chain = family.chain().join("` → `");
            let line = format!("- {label}：`{chain}`。");
            assert!(SPEC.contains(&line), "规格里没有：{line}");
        }
    }

    #[test]
    fn picks_the_first_installed_font() {
        let chain = Family::Mono.chain();
        assert_eq!(first_installed(chain, |_| true), 0);
        assert_eq!(first_installed(chain, |name| name == "Consolas"), 2);
        assert_eq!(first_installed(chain, |_| false), 2);
    }
}
