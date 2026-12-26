//! "极光"方向的最坏情况：最大化窗口，铺满整窗的半透明贴图持续运动，上面浮着半透明圆角面板。
//! 色值、尺寸取自效果图的交接数值；贴图按同样的 800×450 在这里现算。

use std::{f32::consts::TAU, sync::Arc, time::Duration};

use gpui_kit::{
    Animation, AnimationExt as _, AnyElement, BoxShadow, Div, Hsla, Pixels, RenderImage, Size, div,
    hsla, img, point, prelude::*, px, rgb, rgba,
};
use image::{Frame, Rgba, RgbaImage};

pub const ADVANCING: u32 = 0x6BFFB8;
const WAITING: u32 = 0xFF5C8A;
const GROUND: u32 = 0x05090B;
pub const TEXT: u32 = 0xE9F3EF;
const MUTED: u32 = 0x8DA098;

pub fn textures() -> [Arc<RenderImage>; 2] {
    [curtain(ADVANCING, 0.), curtain(WAITING, 2.1)]
}

/// 一张光幕：横向起伏的亮带，带竖直光柱。
fn curtain(color: u32, seed: f32) -> Arc<RenderImage> {
    const WIDTH: u32 = 800;
    const HEIGHT: u32 = 450;
    let [_, red, green, blue] = color.to_be_bytes();
    let image = RgbaImage::from_fn(WIDTH, HEIGHT, |x, y| {
        let (u, v) = (x as f32 / WIDTH as f32, y as f32 / HEIGHT as f32);
        let crest = 0.45 + 0.16 * (u * TAU + seed).sin() + 0.07 * (u * TAU * 2.7 + seed).sin();
        let below = v - crest;
        let band = if below > 0. {
            (-below * 9.).exp()
        } else {
            (below * 3.2).exp()
        };
        let rays = 0.75 + 0.25 * (u * TAU * 11. + 3. * (u * TAU * 1.7 + seed).sin()).sin();
        // 四周淡出，贴图边缘移进画面时看不出接缝
        let edge = |t: f32| (t.min(1. - t) * 6.).min(1.);
        let alpha = band * rays * edge(u) * edge(v);
        // RenderImage 要求 BGRA 顺序
        Rgba([blue, green, red, (alpha.clamp(0., 1.) * 255.) as u8])
    });
    Arc::new(RenderImage::new(vec![Frame::new(image)]))
}

/// `count` 层贴图，每层都比窗口大三成，各自漂移并明暗起伏。
pub fn layers(
    textures: &[Arc<RenderImage>],
    count: usize,
    moving: bool,
    viewport: Size<Pixels>,
) -> Div {
    let (width, height) = (viewport.width, viewport.height);
    div()
        .absolute()
        .inset_0()
        .overflow_hidden()
        .children((0..count).map(|index| {
            let phase = index as f32 * 1.9;
            let place = move |image: gpui_kit::Img, t: f32| {
                let angle = t * TAU + phase;
                image
                    .left(width * (-0.15 + 0.13 * angle.cos()))
                    .top(height * (-0.15 + 0.11 * (angle * 2.).sin()))
                    .w(width * 1.3)
                    .h(height * 1.3)
                    .opacity(0.5 + 0.25 * (angle + 1.).sin())
            };
            let image = img(textures[index % textures.len()].clone()).absolute();
            if moving {
                image
                    .with_animation(
                        ("aurora-layer", index),
                        Animation::new(Duration::from_secs(8 + 3 * index as u64 % 7)).repeat(),
                        place,
                    )
                    .into_any_element()
            } else {
                place(image, 0.).into_any_element()
            }
        }))
}

fn panel(opacity: f32) -> Div {
    let shadow = |color: Hsla, blur: f32, y: f32| BoxShadow {
        color,
        offset: point(px(0.), px(y)),
        blur_radius: px(blur),
        spread_radius: px(0.),
        inset: false,
    };
    div()
        .rounded(px(14.))
        .bg(rgba(0x0A11_1400 | (opacity * 255.) as u32))
        .border_1()
        .border_color(rgba(0x6BFF_B826))
        .shadow(vec![
            shadow(hsla(0., 0., 0., 0.55), 48., 18.),
            shadow(hsla(0.42, 1., 0.7, 0.16), 28., 0.),
        ])
}

fn side(title: &'static str, line: impl Fn(usize) -> String, lines: usize) -> Div {
    panel(0.73)
        .h_full()
        .flex_none()
        .p_4()
        .flex()
        .flex_col()
        .gap_2()
        .text_sm()
        .child(title)
        .children((1..=lines).map(|n| div().text_color(rgb(MUTED)).child(line(n))))
}

/// 标题栏 56，两侧栏 244 / 272，栏距 10；中栏放真正的消息流。
pub fn frame(backdrop: Div, content: Div) -> AnyElement {
    let sessions = side("会话", |n| format!("会话 {n}　重构消息流"), 14);
    let steps = side("本轮", |n| format!("步骤 {n}　改动 3 个文件"), 9);
    div()
        .size_full()
        .relative()
        .bg(rgb(GROUND))
        .text_color(rgb(TEXT))
        .child(backdrop)
        .child(
            div()
                .size_full()
                .relative()
                .flex()
                .flex_col()
                .child(
                    div()
                        .h(px(56.))
                        .flex_none()
                        .px_4()
                        .flex()
                        .items_center()
                        .child("Cairn　极光最坏情况"),
                )
                .child(
                    div()
                        .flex_1()
                        .min_h_0()
                        .flex()
                        .gap(px(10.))
                        .px(px(10.))
                        .pb(px(10.))
                        .child(sessions.w(px(244.)))
                        .child(panel(0.93).flex_1().min_w_0().h_full().child(content))
                        .child(steps.w(px(272.))),
                ),
        )
        .into_any_element()
}
