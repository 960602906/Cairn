//! 把 [`Shown`] 画出来：底下是贴图和压暗，上面是窗口边缘和光幕。

use std::sync::Arc;
use std::time::Instant;

use gpui_kit::prelude::*;
use gpui_kit::{
    App, BoxShadow, Div, Global, ObjectFit, Pixels, RenderImage, Size, div, img, linear_color_stop,
    linear_gradient, px, relative,
};
use image::{Frame, RgbaImage};

use super::stage::Shown;
use super::texture::{self, Texture};
use crate::theme::aurora::{
    AuroraState, CURTAIN_PATH, CURTAIN_WIDTH, DIM, DIM_FROM, DRIFT, Edge, Layers,
    PLACE_NEW_SESSION, Placement, Tier,
};

pub(super) struct Textures {
    work: Arc<RenderImage>,
    ask: Arc<RenderImage>,
    curtain: Arc<RenderImage>,
}

/// 贴图用得着时才算：静态档不画，就一直不算
enum Stock {
    Waiting,
    Drawing,
    Ready(Textures),
}

impl Global for Stock {}

impl Textures {
    pub fn get(cx: &App) -> Option<&Self> {
        match cx.try_global()? {
            Stock::Ready(textures) => Some(textures),
            Stock::Waiting | Stock::Drawing => None,
        }
    }

    /// 允许生成贴图。没调用过的（测试）永远没有贴图，界面照样能用
    pub fn allow(cx: &mut App) {
        cx.set_global(Stock::Waiting);
    }

    /// 还没开始就开始，在后台线程上算，好了让窗口重画一次
    pub fn prepare(cx: &mut App) {
        if !matches!(cx.try_global(), Some(Stock::Waiting)) {
            return;
        }
        cx.set_global(Stock::Drawing);
        let start = Instant::now();
        let draw = |draw: fn() -> Texture| {
            let executor = cx.background_executor();
            executor.spawn(async move { upload(draw()) })
        };
        let (work, ask, curtain) = (
            draw(texture::work),
            draw(texture::ask),
            draw(texture::curtain),
        );
        cx.spawn(async move |cx| {
            let textures = Self {
                work: work.await,
                ask: ask.await,
                curtain: curtain.await,
            };
            log::debug!("极光贴图画好了，用了 {} 毫秒", start.elapsed().as_millis());
            cx.update(|cx| {
                cx.set_global(Stock::Ready(textures));
                cx.refresh_windows();
            });
        })
        .detach();
    }
}

fn upload(texture: Texture) -> Arc<RenderImage> {
    let image = RgbaImage::from_raw(texture.width, texture.height, texture.pixels);
    let image = image.expect("像素数量和尺寸对得上");
    Arc::new(RenderImage::new(vec![Frame::new(image)]))
}

/// 贴图和压暗，铺满所在的框
pub(super) fn backdrop(shown: &Shown, cx: &App) -> Div {
    let Shown {
        layers: Layers { work, ask },
        place,
        dim,
        drift,
        ..
    } = *shown;
    let base = div().absolute().inset_0().overflow_hidden();
    let Some(textures) = Textures::get(cx) else {
        return base;
    };
    let [near, far] = DRIFT.map(|share| share * drift);
    // 绿色往右走，玫红往左走
    base.children(layer(&textures.work, work, place, [near, far]))
        .children(layer(&textures.ask, ask, place, [-far, -near]))
        .children((dim > 0. && work.max(ask) >= FAINTEST).then(|| {
            let bottom = linear_color_stop(DIM.opacity(dim), 1.);
            div()
                .absolute()
                .left_0()
                .right_0()
                .bottom_0()
                .top(relative(DIM_FROM))
                .bg(linear_gradient(
                    180.,
                    linear_color_stop(DIM.opacity(0.), 0.),
                    bottom,
                ))
        }))
}

/// 比这还淡就看不见了，不画，省一次整窗的填充
const FAINTEST: f32 = 0.5 / 255.;

fn layer(
    texture: &Arc<RenderImage>,
    opacity: f32,
    place: Placement,
    [left, right]: [f32; 2],
) -> Option<impl IntoElement> {
    (opacity >= FAINTEST).then(|| {
        img(texture.clone())
            .absolute()
            .left(relative(place.side + left))
            .top(relative(place.top))
            .w(relative(1. - 2. * place.side + right - left))
            .h(relative(1. - place.top - place.bottom))
            .object_fit(ObjectFit::Fill)
            .opacity(opacity)
    })
}

/// 一块静止的极光，铺满所在的框。给样例和预览当底，窗口本身用 [`Aurora`](super::Aurora)
pub fn still(state: AuroraState, cx: &App) -> Div {
    let shown = Shown {
        layers: state.layers_at(Tier::Full, cx.reduce_motion()),
        place: PLACE_NEW_SESSION,
        dim: 0.,
        drift: 0.,
        edge: state.edge(),
        curtain: None,
        moving: false,
    };
    backdrop(&shown, cx)
}

/// 窗口边缘的线和内发光。
///
/// 内发光按整个框的面积计算，可是只有靠边的一圈看得见。拆成四条，每条只露出自己那一边，
/// 中间的大片就不用算了。
pub(super) fn rim(edge: &Edge, window: Size<Pixels>, rounding: Pixels) -> impl IntoElement {
    let blur = edge.glow.as_ref().map_or(px(0.), |glow| glow.blur_radius);
    // 规格的模糊半径是网页的算法，光淡出的标准差是它的一半；GPUI 直接拿这个数当标准差，
    // 所以减半，不然会比规格宽一倍，还会在四条的边上被切断
    let glow = edge.glow.clone().map(|glow| BoxShadow {
        blur_radius: blur / 2.,
        ..glow
    });
    // 圆角要整个落在上下两条里
    let depth = (blur * 1.5).max(edge.width.ceil()).max(rounding);
    let whole = || {
        div()
            .absolute()
            .w(window.width)
            .h(window.height)
            .rounded(rounding)
            .border(edge.width)
            .border_color(edge.line)
            .when_some(glow.clone(), |div, glow| div.shadow(vec![glow]))
    };
    let strip = || div().absolute().overflow_hidden();
    let across = || strip().left_0().right_0().h(depth);
    let down = || strip().top(depth).bottom(depth).w(depth);
    div()
        .absolute()
        .inset_0()
        .child(across().top_0().child(whole().top_0().left_0()))
        .child(across().bottom_0().child(whole().bottom_0().left_0()))
        .child(down().left_0().child(whole().top(-depth).left_0()))
        .child(down().right_0().child(whole().top(-depth).right_0()))
}

/// 扫过整窗的光幕，`progress` 是走到了哪里
pub(super) fn curtain(progress: f32, cx: &App) -> Option<impl IntoElement> {
    let texture = Textures::get(cx)?.curtain.clone();
    let [from, to] = CURTAIN_PATH;
    // 上下各多出一点，免得露出贴图淡出的边
    const OVERHANG: f32 = 0.02;
    Some(
        div().absolute().inset_0().overflow_hidden().child(
            img(texture)
                .absolute()
                .left(relative(from + (to - from) * progress))
                .top(relative(-OVERHANG))
                .w(relative(CURTAIN_WIDTH))
                .h(relative(1. + 2. * OVERHANG))
                .object_fit(ObjectFit::Fill),
        ),
    )
}
