//! 陈列页的五页内容。每页是一个独立的视图，播放动作时只重画自己这一页。

pub mod brand;
pub mod corners;
pub mod motions;
pub mod selection;
pub mod states;

use cairn_ui::theme::aurora::AuroraState;
use cairn_ui::theme::{TextRoleExt as _, color, radius, space, text};
use gpui_kit::prelude::*;
use gpui_kit::{App, Div, FontWeight, ObjectFit, Pixels, Point, SharedString, div, img, px};

use crate::{backdrop, copy};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    States,
    Motions,
    Corners,
    Selection,
    Brand,
}

impl Page {
    pub const ALL: [Self; 5] = [
        Self::States,
        Self::Motions,
        Self::Corners,
        Self::Selection,
        Self::Brand,
    ];

    /// 命令行里的名字
    pub fn slug(self) -> &'static str {
        match self {
            Self::States => "states",
            Self::Motions => "motions",
            Self::Corners => "corners",
            Self::Selection => "selection",
            Self::Brand => "brand",
        }
    }

    pub fn title(self) -> &'static str {
        copy::page(self).0
    }

    pub fn summary(self) -> &'static str {
        copy::page(self).1
    }
}

/// 一节：标题、一句说明，下面是内容
pub fn section(title: &'static str, note: &'static str, cx: &App) -> Div {
    div().flex().flex_col().gap(space::LG).child(
        div()
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(
                div()
                    .text_role(text::ASK_TITLE, cx)
                    .text_color(color::TEXT)
                    .child(title),
            )
            .child(caption(note, cx)),
    )
}

pub fn caption(content: impl Into<SharedString>, cx: &App) -> Div {
    div()
        .text_role(text::CAPTION, cx)
        .text_color(color::TEXT_3)
        .child(content.into())
}

/// 小标题
pub fn label(content: impl Into<SharedString>, cx: &App) -> Div {
    div()
        .text_role(text::UI, cx)
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(color::TEXT)
        .child(content.into())
}

/// 带极光的样例框，给本来就浮在极光上的东西用。极光从左上角的 `offset` 开始铺，
/// 把没有底板的说明文字让出来
pub fn sky(offset: Point<Pixels>) -> Div {
    let aurora = img(backdrop::curtain())
        .absolute()
        .inset_0()
        .size_full()
        .object_fit(ObjectFit::Fill)
        .opacity(AuroraState::Work.layers(false).work);
    well().relative().overflow_hidden().child(
        div()
            .absolute()
            .left(offset.x)
            .top(offset.y)
            .right_0()
            .bottom_0()
            .child(aurora),
    )
}

/// 放样例的浅框，比面板再深一层
pub fn well() -> Div {
    div()
        .rounded(radius::CONTROL)
        .border_1()
        .border_color(color::LINE)
        .bg(color::CODE_BG.opacity(0.55))
}
