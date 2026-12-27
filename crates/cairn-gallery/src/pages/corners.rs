//! 圆角面板里滚动带底色的行，分别缩进 0、4、8。

use cairn_ui::components::{Button, Panel, Tag, TagKind, corner_clearance};
use cairn_ui::theme::{TextRoleExt as _, color, layout, radius, space, text};
use gpui_kit::prelude::*;
use gpui_kit::{Context, Div, Hsla, Pixels, ScrollHandle, Window, div, point, px};

use super::{caption, label, section};
use crate::copy::corners as words;

const INSETS: [f32; 3] = [0., 4., 8.];
const RECOMMENDED: f32 = 8.;
const HEIGHT: Pixels = px(560.);
const ROWS: usize = 60;

pub struct Corners {
    scrolls: [ScrollHandle; 3],
}

impl Corners {
    pub fn new() -> Self {
        Self {
            scrolls: std::array::from_fn(|_| ScrollHandle::new()),
        }
    }

    /// 三个面板一起滚到同一处，0 是顶，1 是底
    fn scroll_to(&mut self, part: f32, cx: &mut Context<Self>) {
        for scroll in &self.scrolls {
            let end = scroll.max_offset().y;
            scroll.set_offset(point(px(0.), -end * part));
        }
        cx.notify();
    }
}

/// 一屏里要有各种底色，深浅都贴着圆角滚过
fn fill(index: usize) -> Hsla {
    const FILLS: [Hsla; 5] = [
        color::ADDED_BG,
        color::ADDED_WORD,
        color::REMOVED_BG,
        color::SELECTED,
        color::REMOVED_WORD,
    ];
    FILLS[index / 3 % FILLS.len()]
}

fn rows(cx: &Context<Corners>) -> Div {
    let rows = (1..=ROWS).map(|number| {
        div()
            .flex()
            .items_center()
            .h(layout::CODE_ROW_HEIGHT)
            .px(space::XL)
            .bg(fill(number - 1))
            .child(format!("{number:02}"))
    });
    div()
        .text_role(text::CODE, cx)
        .text_color(color::TEXT_2)
        .children(rows)
}

impl Render for Corners {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let jump = |id, name, part| {
            Button::new(id, name).on_click(cx.listener(move |this, _, _, cx| {
                this.scroll_to(part, cx);
            }))
        };
        let buttons = div()
            .flex()
            .gap(space::SM)
            .child(jump("top", words::TOP, 0.))
            .child(jump("middle", words::MIDDLE, 0.503))
            .child(jump("bottom", words::BOTTOM, 1.));
        let panels = INSETS.iter().zip(&self.scrolls).map(|(inset, scroll)| {
            let clearance = corner_clearance(radius::PANEL, px(*inset)).ceil();
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(space::MD)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(space::SM)
                        .child(label(words::inset(*inset), cx))
                        .child(caption(words::clearance(clearance.into()), cx))
                        .when(*inset == RECOMMENDED, |this| {
                            this.child(Tag::new(TagKind::Work, words::RECOMMENDED))
                        }),
                )
                .child(
                    Panel::new(("corner", *inset as usize))
                        .inset(px(*inset))
                        .scroll(scroll)
                        .w_full()
                        .h(HEIGHT)
                        .child(rows(cx)),
                )
        });
        section(words::INTRO.0, words::INTRO.1, cx)
            .child(buttons)
            .child(div().flex().gap(space::XL).children(panels))
    }
}
