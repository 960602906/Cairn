//! 把 gpui-kit 自带组件的颜色换成我们的令牌。
//!
//! gpui-kit 的主题有一百多个字段，规格没有逐个对应。原则是：规格写了用途的照用（见 2.5 节），
//! 没写的从最接近的令牌取，悬停和按下用同一颜色的不同浓度。

use gpui_kit::component::highlighter::HighlightTheme;
use gpui_kit::component::scroll::ScrollbarMode;
use gpui_kit::component::{Theme, ThemeColor, ThemeMode};
use gpui_kit::{App, Hsla, px, transparent_black};
use serde_json::{Value, json};

use super::color::{self, *};
use super::size::radius;
use super::text::{self, Family};

pub(super) fn init(cx: &mut App) {
    let ui = Family::Ui.font(cx).family.clone();
    let mono = Family::Mono.font(cx).family.clone();
    // 先切到深色，再盖上自己的颜色；反过来会被默认的深色主题冲掉
    Theme::change(ThemeMode::Dark, None, cx);
    Theme::update(cx, |theme| {
        apply_colors(&mut theme.colors);
        theme.highlight_theme = highlight_theme().into();
        theme.radius = radius::CONTROL;
        theme.radius_lg = radius::PANEL;
        // 滚动条一直显示，见设计规格第 4 节。默认停下 2 秒后才淡出，那时界面本该已经静止
        theme.scrollbar_mode = ScrollbarMode::Always;
        theme.font_family = ui;
        theme.mono_font_family = mono;
        theme.mono_font_size = text::CODE.size;
        // 它也是 gpui-kit 的 rem，组件的高度和间距都按它算，所以不能改成 13
        theme.font_size = px(16.);
    });
}

/// 必须写全：漏掉的字段会留着 gpui-kit 的默认颜色。有测试检查
fn apply_colors(c: &mut ThemeColor) {
    let clear = transparent_black();

    // 底色和文字。窗口根元素用 `background` 铺底
    c.background = GROUND;
    c.foreground = TEXT;
    c.muted = CODE_BG; // Markdown 代码块的底色取自这里
    c.muted_foreground = TEXT_3;
    c.accent = HOVER; // 菜单和列表的悬停；行内代码也取自这里，M2-03 要改用 CHIP
    c.accent_foreground = TEXT;
    c.popover = INPUT;
    c.popover_foreground = TEXT;
    c.group_box = CODE_BG;
    c.group_box_foreground = TEXT;
    c.accordion = clear;
    c.overlay = GROUND.opacity(0.5);
    c.skeleton = HOVER;
    c.selection = SELECTION;

    // 线、焦点、光标
    c.border = LINE;
    c.input = BORDER;
    c.ring = WORK;
    c.caret = TEXT;
    c.window_border = LINE;
    c.drag_border = WORK;
    c.drop_target = SELECTED;

    // 按钮
    c.button = clear;
    c.button_foreground = TEXT;
    c.button_hover = HOVER;
    c.button_active = PRESSED;
    c.primary = WORK;
    c.primary_foreground = ON_WORK;
    c.primary_hover = WORK.opacity(0.9);
    c.primary_active = WORK.opacity(0.8);
    c.button_primary = c.primary;
    c.button_primary_foreground = c.primary_foreground;
    c.button_primary_hover = c.primary_hover;
    c.button_primary_active = c.primary_active;
    c.secondary = HOVER;
    c.secondary_foreground = TEXT;
    c.secondary_hover = HOVER.alpha(0.15);
    c.secondary_active = PRESSED;
    c.button_secondary = c.secondary;
    c.button_secondary_foreground = c.secondary_foreground;
    c.button_secondary_hover = c.secondary_hover;
    c.button_secondary_active = c.secondary_active;
    c.link = WORK;
    c.link_hover = WORK;
    c.link_active = WORK;

    // 成功和出错用 diff 的新增、删除色。玫红只表示"等你决定"，这里不用
    c.success = ADDED_TEXT;
    c.success_foreground = ADDED_BG;
    c.success_hover = ADDED_TEXT.opacity(0.9);
    c.success_active = ADDED_TEXT.opacity(0.8);
    c.button_success = ADDED_BG;
    c.button_success_foreground = ADDED_TEXT;
    c.button_success_hover = ADDED_WORD;
    c.button_success_active = ADDED_WORD;
    c.danger = REMOVED_TEXT;
    c.danger_foreground = REMOVED_BG;
    c.danger_hover = REMOVED_TEXT.opacity(0.9);
    c.danger_active = REMOVED_TEXT.opacity(0.8);
    c.button_danger = REMOVED_BG;
    c.button_danger_foreground = REMOVED_TEXT;
    c.button_danger_hover = REMOVED_WORD;
    c.button_danger_active = REMOVED_WORD;

    c.warning = WARNING;
    c.warning_foreground = GROUND;
    c.warning_hover = WARNING.opacity(0.9);
    c.warning_active = WARNING.opacity(0.8);
    c.button_warning = WARNING.opacity(0.14);
    c.button_warning_foreground = WARNING;
    c.button_warning_hover = WARNING.opacity(0.20);
    c.button_warning_active = WARNING.opacity(0.25);
    c.info = INFO;
    c.info_foreground = GROUND;
    c.info_hover = INFO.opacity(0.9);
    c.info_active = INFO.opacity(0.8);
    c.button_info = HOVER;
    c.button_info_foreground = INFO;
    c.button_info_hover = c.secondary_hover;
    c.button_info_active = PRESSED;

    // 列表、表格：平时透明，露出所在的面板
    c.list = clear;
    c.list_even = clear;
    c.list_head = clear;
    c.list_hover = HOVER;
    c.list_active = SELECTED;
    c.list_active_border = WORK.opacity(0.3);
    c.list_highlight_foreground = WORK;
    c.table = c.list;
    c.table_even = c.list_even;
    c.table_head = c.list_head;
    c.table_head_foreground = TEXT_3;
    c.table_foot = c.list_head;
    c.table_foot_foreground = TEXT_3;
    c.table_hover = c.list_hover;
    c.table_active = c.list_active;
    c.table_active_border = c.list_active_border;
    c.table_row_border = LINE;
    c.description_list_label = CODE_BG;
    c.description_list_label_foreground = TEXT_3;

    // 侧栏、标题栏、状态栏、标签页
    c.sidebar = PANEL_SIDE;
    c.sidebar_foreground = TEXT;
    c.sidebar_border = LINE;
    c.sidebar_accent = SELECTED;
    c.sidebar_accent_foreground = TEXT;
    c.sidebar_primary = WORK;
    c.sidebar_primary_foreground = ON_WORK;
    c.title_bar = clear;
    c.title_bar_border = clear;
    c.status_bar = clear;
    c.status_bar_border = LINE;
    c.tab = clear;
    c.tab_foreground = TEXT_2;
    c.tab_active = HOVER;
    c.tab_active_foreground = TEXT;
    c.tab_bar = clear;
    c.tab_bar_segmented = CODE_BG;

    // 滚动条、滑杆、开关、进度条
    c.scrollbar = clear;
    c.scrollbar_thumb = BORDER;
    c.scrollbar_thumb_hover = TEXT_3;
    c.slider_bar = WORK;
    c.slider_thumb = TEXT;
    c.switch = BORDER;
    c.switch_thumb = TEXT;
    c.progress_bar = WORK;

    // 图表和基础色：借用代码高亮的一套，它们本来就要在深底上彼此分得开
    c.chart_1 = syntax::KEYWORD;
    c.chart_2 = syntax::TYPE;
    c.chart_3 = syntax::FUNCTION;
    c.chart_4 = syntax::STRING;
    c.chart_5 = syntax::NUMBER;
    c.chart_bullish = ADDED_TEXT;
    c.chart_bearish = REMOVED_TEXT;
    c.chart_grid = LINE;
    c.red = REMOVED_TEXT;
    c.red_light = REMOVED_TEXT;
    c.green = ADDED_TEXT;
    c.green_light = ADDED_TEXT;
    c.blue = syntax::KEYWORD;
    c.blue_light = syntax::KEYWORD;
    c.yellow = syntax::STRING;
    c.yellow_light = syntax::STRING;
    c.magenta = syntax::NUMBER;
    c.magenta_light = syntax::NUMBER;
    c.cyan = syntax::TYPE;
    c.cyan_light = syntax::TYPE;
}

/// 代码高亮。gpui-kit 没有公开单个样式的构造方法，只能从 JSON 读。
/// 没列出的名字（变量、属性、标点、运算符）跟随正文色。
fn highlight_theme() -> HighlightTheme {
    use color::syntax::*;

    let style = |color: Hsla| json!({ "color": css(color) });
    let config = json!({
        "name": "Cairn",
        "appearance": "dark",
        "style": {
            "editor.background": css(CODE_BG),
            "editor.foreground": css(TEXT),
            "editor.active_line.background": css(HOVER),
            "editor.line_number": css(TEXT_3),
            "editor.active_line_number": css(TEXT),
            "editor.invisible": css(BORDER),
            "created": css(ADDED_TEXT),
            "deleted": css(REMOVED_TEXT),
            "success.background": css(ADDED_BG),
            "error.background": css(REMOVED_BG),
            "syntax": {
                "keyword": style(KEYWORD),
                "preproc": style(KEYWORD),
                "tag": style(KEYWORD),
                "variable.special": style(KEYWORD),
                "string": style(STRING),
                "text.literal": style(STRING),
                "text.code.span": style(STRING),
                "link_uri": style(STRING),
                "type": style(TYPE),
                "constructor": style(TYPE),
                "enum": style(TYPE),
                "variant": style(TYPE),
                "number": style(NUMBER),
                "boolean": style(NUMBER),
                "constant": style(NUMBER),
                "function": style(FUNCTION),
                "comment": style(COMMENT),
                "attribute": style(COMMENT),
                "hint": style(COMMENT),
                "predictive": style(COMMENT),
                "link_text": style(WORK),
                "title": { "color": css(TEXT), "font_weight": 600 },
                "emphasis": { "font_style": "italic" },
                "emphasis.strong": { "font_weight": 700 },
            },
        },
    });
    serde_json::from_value(config).expect("代码高亮主题的格式不对")
}

fn css(color: Hsla) -> Value {
    let [r, g, b, a] = to_bytes(color);
    format!("#{r:02x}{g:02x}{b:02x}{a:02x}").into()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 从三套不同的颜色出发，盖完要完全一样，说明没有漏掉的字段。
    /// gpui-kit 升级后多出来的字段也会在这里暴露
    #[test]
    fn no_default_color_is_left() {
        let mapped = |mut colors: ThemeColor| {
            apply_colors(&mut colors);
            colors
        };
        let expected = mapped(ThemeColor::default());
        assert_eq!(mapped(*ThemeColor::light()), expected);
        assert_eq!(mapped(*ThemeColor::dark()), expected);
    }

    /// 名字在高亮主题里的颜色
    fn highlighted(name: &str) -> Hsla {
        let style = highlight_theme().style.syntax.style(name);
        let color = style.and_then(|style| style.color);
        color.unwrap_or_else(|| panic!("{name} 没有颜色"))
    }

    #[test]
    fn syntax_names_get_their_token() {
        for (name, color) in [
            ("keyword", syntax::KEYWORD),
            ("string.escape", syntax::STRING),
            ("type", syntax::TYPE),
            ("number", syntax::NUMBER),
            ("function", syntax::FUNCTION),
            ("comment.doc", syntax::COMMENT),
        ] {
            assert_eq!(to_bytes(highlighted(name)), to_bytes(color), "{name}");
        }
        let theme = highlight_theme();
        assert!(theme.style.syntax.style("variable").is_none());
    }

    /// 从高亮主题里取出来的颜色也要认得出注释
    #[test]
    fn comments_on_changed_words_use_text_2() {
        assert_eq!(syntax::on_changed_word(highlighted("comment")), TEXT_2);
        for name in ["keyword", "string", "type", "number", "function"] {
            let color = highlighted(name);
            assert_eq!(syntax::on_changed_word(color), color, "{name}");
        }
    }
}
