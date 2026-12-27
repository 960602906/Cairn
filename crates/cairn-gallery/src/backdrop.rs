//! 陈列页的背景：一张静止的绿色极光，用来看半透明的面板和胶囊叠上去的样子。
//!
//! 会换色、会平移的极光层是路线文档 M1-05 的内容，做好后这里换成那一个。

use std::f32::consts::TAU;
use std::sync::{Arc, LazyLock};

use cairn_ui::theme::color;
use gpui_kit::{RenderImage, Rgba};
use image::{Frame, RgbaImage};

const WIDTH: u32 = 800;
const HEIGHT: u32 = 450;

/// 极光贴图，第一次用到时生成
pub fn curtain() -> Arc<RenderImage> {
    static CURTAIN: LazyLock<Arc<RenderImage>> = LazyLock::new(draw);
    CURTAIN.clone()
}

/// 形状和 `prototype/src/aurora.rs` 的 `curtain` 相同
fn draw() -> Arc<RenderImage> {
    let Rgba { r, g, b, .. } = color::WORK.into();
    let [r, g, b] = [r, g, b].map(|channel| (channel * 255.).round() as u8);
    let image = RgbaImage::from_fn(WIDTH, HEIGHT, |x, y| {
        let alpha = brightness(x as f32 / WIDTH as f32, y as f32 / HEIGHT as f32);
        // GPUI 要 BGRA 顺序
        image::Rgba([b, g, r, (alpha * 255.) as u8])
    });
    Arc::new(RenderImage::new(vec![Frame::new(image)]))
}

/// 横向起伏的亮带，带竖直的光柱，四周淡出
fn brightness(u: f32, v: f32) -> f32 {
    let crest = 0.45 + 0.16 * (u * TAU).sin() + 0.07 * (u * TAU * 2.7).sin();
    let below = v - crest;
    let band = if below > 0. {
        (-below * 9.).exp()
    } else {
        (below * 3.2).exp()
    };
    let rays = 0.75 + 0.25 * (u * TAU * 11. + 3. * (u * TAU * 1.7).sin()).sin();
    let edge = |t: f32| (t.min(1. - t) * 6.).min(1.);
    (band * rays * edge(u) * edge(v)).clamp(0., 1.)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fades_out_at_the_edges() {
        for t in [0., 0.25, 0.5, 0.75, 1.] {
            for (u, v) in [(0., t), (1., t), (t, 0.), (t, 1.)] {
                assert!(brightness(u, v) < 1e-4, "{u} {v}");
            }
        }
        assert!(brightness(0.5, 0.45) > 0.4);
    }
}
