//! 选区颜色的样例，给所有者判断要不要调淡。这里只展示，不改数值。

use cairn_ui::components::TextField;
use cairn_ui::theme::{TextRoleExt as _, color, radius, space, text};
use gpui_kit::base::SelectableText;
use gpui_kit::component::input::InputState;
use gpui_kit::prelude::*;
use gpui_kit::{Context, Div, Entity, Hsla, Window, div, px};

use super::{caption, label, section, well};
use crate::copy::selection as words;

const TEXTS: [Hsla; 8] = [
    color::TEXT,
    color::TEXT_2,
    color::TEXT_3,
    color::WORK,
    color::ASK_TEXT,
    color::ADDED_TEXT,
    color::REMOVED_TEXT,
    color::WARNING,
];

/// 前三种铺满一整行，选中的文字只垫在字的下面
#[derive(Clone, Copy)]
enum Fill {
    Row(Option<Hsla>),
    Text(Hsla),
}

const FILLS: [Fill; 4] = [
    Fill::Row(None),
    Fill::Row(Some(color::SELECTED)),
    Fill::Row(Some(color::PRESSED)),
    Fill::Text(color::SELECTION),
];

pub struct Selection {
    field: Entity<InputState>,
}

impl Selection {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            field: cx.new(|cx| InputState::new(window, cx).default_value(words::FIELD_TEXT)),
        }
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.field.update(cx, |field, cx| field.focus(window, cx));
    }

    fn samples(&self, cx: &Context<Self>) -> Div {
        let columns = FILLS
            .into_iter()
            .zip(words::BACKGROUNDS)
            .map(|(fill, name)| {
                let lines = TEXTS.map(|text_color| {
                    let sample = div().child(words::SAMPLE);
                    let line = div()
                        .flex()
                        .items_center()
                        .h(px(34.))
                        .px(space::MD)
                        .rounded(radius::CONTROL)
                        .text_role(text::BODY, cx)
                        .text_color(text_color);
                    match fill {
                        Fill::Row(None) => line.child(sample),
                        Fill::Row(Some(fill)) => line.bg(fill).child(sample),
                        Fill::Text(fill) => line.child(sample.bg(fill)),
                    }
                });
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .gap(space::UNIT)
                    .child(label(name, cx).px(space::MD).pb(space::UNIT))
                    .children(lines)
            });
        let names = words::TEXTS.map(|name| {
            caption(name, cx)
                .flex()
                .items_center()
                .h(px(34.))
                .text_color(color::TEXT_2)
        });
        well()
            .bg(color::PANEL)
            .flex()
            .gap(space::LG)
            .p(space::LG)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_none()
                    .w(px(104.))
                    .gap(space::UNIT)
                    .child(label(" ", cx).pb(space::UNIT))
                    .children(names),
            )
            .children(columns)
    }

    fn try_it(&self, cx: &Context<Self>) -> Div {
        let titled = |name: &'static str| {
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(space::SM)
                .child(label(name, cx))
        };
        div()
            .flex()
            .items_start()
            .gap(space::XL)
            .child(titled(words::FIELD).child(TextField::new("field", &self.field, words::FIELD)))
            .child(
                titled(words::PARAGRAPH_LABEL).child(
                    div()
                        .text_role(text::BODY, cx)
                        .cursor_text()
                        .child(SelectableText::new("paragraph", words::PARAGRAPH)),
                ),
            )
    }
}

impl Render for Selection {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .gap(px(40.))
            .child(section(words::SAMPLES.0, words::SAMPLES.1, cx).child(self.samples(cx)))
            .child(section(words::TRY.0, words::TRY.1, cx).child(self.try_it(cx)))
    }
}
