//! 第四项验证：特效与动画。每种效果都能单独开关，便于看清各自的代价。

use std::{f32::consts::TAU, sync::Arc, time::Duration};

use gpui_kit::{
    AnimationExt as _, AnyElement, BoxShadow, Div, FontWeight, Hsla, IntoElement, RenderImage,
    SpringAnimation, SpringConfig, base::text::TextViewMotion, div, hsla, img, linear_color_stop,
    linear_gradient, prelude::*, px,
};
use image::{Frame, Rgba, RgbaImage};

use crate::aurora;

pub const CARDS: usize = 6;

/// 哪些效果开着。
#[derive(Clone, Copy, Default, PartialEq)]
pub struct Switches {
    pub aurora: bool,
    pub glow: bool,
    pub cards: bool,
    pub fade: bool,
    /// 换成"极光"方向的整窗布局
    pub scene: bool,
    /// 整窗极光贴图的层数，只在 scene 里有效
    pub layers: usize,
    /// 流式文字按到达时间从绿色冷却成正文色
    pub cooling: bool,
}

impl Switches {
    pub const OFF: Self = Self {
        aurora: false,
        glow: false,
        cards: false,
        fade: false,
        scene: false,
        layers: 0,
        cooling: false,
    };
    pub const ALL: Self = Self {
        aurora: true,
        glow: true,
        cards: true,
        fade: true,
        ..Self::OFF
    };
}

pub struct Effects {
    pub on: Switches,
    /// false 时画面保留，但所有循环动画停住：用来验证静止后是否真的不再重绘。
    pub moving: bool,
    pub shown: [bool; CARDS],
    blobs: Vec<Arc<RenderImage>>,
    pub curtains: Vec<Arc<RenderImage>>,
}

impl Effects {
    pub fn new() -> Self {
        Self {
            on: Switches::OFF,
            moving: true,
            shown: [false; CARDS],
            blobs: Vec::new(),
            curtains: Vec::new(),
        }
    }

    pub fn set(&mut self, on: Switches) {
        self.on = on;
        // 极光布局一打开就备好全部贴图，生成贴图的时间不算在后面任何一段里
        if (on.aurora || on.scene) && self.blobs.is_empty() {
            self.blobs = [0.62, 0.78, 0.52, 0.92].map(blob).into();
        }
        if on.scene && self.curtains.is_empty() {
            self.curtains = aurora::textures().into();
        }
    }

    /// 几张大光斑贴图各自缓慢移动、缩放、明暗变化。
    pub fn aurora(&self) -> Option<Div> {
        let moving = self.moving;
        self.on.aurora.then(|| {
            div().absolute().inset_0().overflow_hidden().children(
                self.blobs.iter().enumerate().map(|(index, blob)| {
                    let offset = index as f32 * 1.7;
                    let place = move |image: gpui_kit::Img, t: f32| {
                        let angle = t * TAU + offset;
                        let size = 620. + 140. * angle.sin();
                        image
                            .left(px(120. + 260. * index as f32 + 160. * angle.cos()))
                            .top(px(60.
                                + 110. * (index % 2) as f32
                                + 120. * (angle * 2.).sin()))
                            .w(px(size))
                            .h(px(size))
                            .opacity(0.45 + 0.25 * (angle + 1.).cos())
                    };
                    let image = img(blob.clone()).absolute();
                    looping(
                        moving,
                        ("aurora", index),
                        9 + index as u64 * 2,
                        image,
                        place,
                    )
                }),
            )
        })
    }

    /// 从右侧弹入弹出的卡片：位移 + 缩放 + 透明度，弹性曲线。
    pub fn card_layer(&self) -> Option<Div> {
        let glow = self.on.glow;
        let moving = self.moving;
        self.on.cards.then(|| {
            div()
                .absolute()
                .top_0()
                .right_0()
                .bottom_0()
                .w(px(340.))
                .children((0..CARDS).map(|index| {
                    let body = div()
                        .size_full()
                        .rounded(px(12.))
                        .bg(hsla(0.66, 0.35, 0.12, 0.92))
                        .px_4()
                        .py_3()
                        .child(
                            div()
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(format!("子任务 {} 已完成", index + 1)),
                        )
                        .child(
                            div()
                                .text_color(hsla(0.6, 0.2, 0.7, 1.))
                                .child("改动 3 个文件，测试通过"),
                        );
                    div()
                        .absolute()
                        .child(neon(("card-neon", index), glow, moving, body))
                        .with_spring(
                            ("card", index),
                            SpringAnimation::new(SpringConfig::new(260., 16., 1.))
                                .to(self.shown[index])
                                .from(false),
                            move |card, phase| {
                                // GPUI 不能对一棵子树做缩放变换，只能把尺寸和字号一起缩放、重新排版。
                                let scale = 0.7 + 0.3 * phase.0;
                                card.top(px(24. + 108. * index as f32 + 42. * (1. - scale)))
                                    .right(px(24. - 330. * (1. - phase.0)))
                                    .w(px(290. * scale))
                                    .h(px(88. * scale))
                                    .text_size(px(14. * scale))
                                    .opacity(phase.0.clamp(0., 1.))
                            },
                        )
                }))
        })
    }

    pub fn composer(&self, content: impl IntoElement) -> AnyElement {
        if !self.on.glow {
            return content.into_any_element();
        }
        let body = div()
            .rounded(px(12.))
            .bg(hsla(0.66, 0.35, 0.09, 1.))
            .child(content);
        neon("composer-neon", true, self.moving, body)
    }

    pub fn text_motion(&self) -> TextViewMotion {
        if self.on.fade {
            TextViewMotion::default()
                .with_stream_fade(Duration::from_millis(350))
                .with_stream_fade_stagger(Duration::from_millis(25))
        } else {
            TextViewMotion::default()
        }
    }
}

/// 循环动画；`moving` 为假时停在起点，不挂动画元素，也就不再请求新的帧。
fn looping<E: IntoElement + 'static>(
    moving: bool,
    id: impl Into<gpui_kit::ElementId>,
    seconds: u64,
    element: E,
    place: impl Fn(E, f32) -> E + 'static,
) -> AnyElement {
    if moving {
        element
            .with_animation(
                id,
                gpui_kit::Animation::new(Duration::from_secs(seconds)).repeat(),
                place,
            )
            .into_any_element()
    } else {
        place(element, 0.).into_any_element()
    }
}

/// 霓虹描边。GPUI 的边框只能是纯色，所以用"渐变底 + 内缩 2px 的实心内容"拼出来；
/// 发光是三层阴影叠加，颜色随时间走一圈色相。
fn neon(id: impl Into<gpui_kit::ElementId>, on: bool, moving: bool, body: Div) -> AnyElement {
    let frame = div().size_full().rounded(px(14.)).child(body);
    if !on {
        return frame.into_any_element();
    }
    looping(moving, id, 5, frame.p(px(2.)), |frame, t| {
        let hue = |shift: f32| (0.5 + shift + 0.45 * (t * TAU).sin().abs()).fract();
        let glow = |blur: f32, spread: f32, alpha: f32| BoxShadow {
            color: hsla(hue(0.05), 0.95, 0.6, alpha),
            offset: Default::default(),
            blur_radius: px(blur),
            spread_radius: px(spread),
            inset: false,
        };
        frame
            .bg(linear_gradient(
                t * 360.,
                linear_color_stop(hsla(hue(0.), 0.95, 0.6, 1.), 0.),
                linear_color_stop(hsla(hue(0.3), 0.95, 0.65, 1.), 1.),
            ))
            .shadow(vec![
                glow(6., 0., 0.7),
                glow(20., 2., 0.4),
                glow(48., 6., 0.22),
            ])
    })
}

/// 预先算好的一张模糊光斑，直通 alpha。
fn blob(hue: f32) -> Arc<RenderImage> {
    const SIZE: u32 = 512;
    let color = gpui_kit::Rgba::from(Hsla {
        h: hue,
        s: 0.85,
        l: 0.55,
        a: 1.,
    });
    let channel = |value: f32| (value * 255.) as u8;
    let image = RgbaImage::from_fn(SIZE, SIZE, |x, y| {
        let center = SIZE as f32 / 2.;
        let (dx, dy) = (x as f32 - center, y as f32 - center);
        let distance = (dx * dx + dy * dy).sqrt() / center;
        let alpha = (1. - distance).max(0.).powi(2);
        // RenderImage 要求 BGRA 顺序
        Rgba([
            channel(color.b),
            channel(color.g),
            channel(color.r),
            channel(alpha),
        ])
    });
    Arc::new(RenderImage::new(vec![Frame::new(image)]))
}
