//! 圆角面板里的内容滚到边缘时会不会露出直角。GPUI 的裁剪区只有矩形，没有圆角，
//! 所以并排放三种做法，内容都滚到一半，边缘各切到一行的中间。

use gpui_kit::{
    Context, Div, IntoElement, Render, ScrollHandle, Stateful, Window, div, point, prelude::*, px,
    rgb, rgba,
};

const RADIUS: f32 = 28.;

pub struct Corners {
    scroll: [ScrollHandle; 3],
}

impl Corners {
    pub fn new() -> Self {
        let scroll = std::array::from_fn(|_| {
            let handle = ScrollHandle::new();
            handle.set_offset(point(px(0.), px(-58.)));
            handle
        });
        Self { scroll }
    }
}

/// 内容离左右边 `inset` 时，上下至少要留多少，矩形裁剪的角才不会越出圆弧。
fn needed_padding(radius: f32, inset: f32) -> f32 {
    let x = (radius - inset).max(0.);
    radius - (radius * radius - x * x).sqrt()
}

fn rows(id: &'static str, scroll: &ScrollHandle, inset: f32) -> Stateful<Div> {
    div()
        .id(id)
        .size_full()
        .overflow_y_scroll()
        .track_scroll(scroll)
        .children((0..20).map(move |n| {
            div()
                .mx(px(inset))
                .h(px(44.))
                .flex_none()
                .px_4()
                .flex()
                .items_center()
                .bg(rgb(if n % 2 == 0 { 0x17533F } else { 0x6A2238 }))
                .child(format!("+ 第 {n} 行，底色铺满"))
        }))
}

impl Render for Corners {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let panel = |label: &'static str, padding: f32, content: Stateful<Div>| {
            div().flex().flex_col().gap_2().child(label).child(
                div()
                    .w(px(320.))
                    .h(px(300.))
                    .rounded(px(RADIUS))
                    .overflow_hidden()
                    .bg(rgba(0x0A1114FF))
                    .py(px(padding))
                    .child(content),
            )
        };
        let [plain, padded, inset] = &self.scroll;
        div()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .gap(px(40.))
            .bg(rgb(0x3D8F78))
            .text_color(rgb(0xE9F3EF))
            .child(panel("不处理", 0., rows("plain", plain, 0.)))
            .child(panel(
                "上下各留一个圆角半径",
                needed_padding(RADIUS, 0.),
                rows("padded", padded, 0.),
            ))
            .child(panel(
                "左右缩进 12，上下按公式留",
                needed_padding(RADIUS, 12.),
                rows("inset", inset, 12.),
            ))
    }
}
