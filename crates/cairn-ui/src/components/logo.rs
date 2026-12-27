use gpui_kit::base::transition;
use gpui_kit::prelude::*;
use gpui_kit::{App, ElementId, PathBuilder, Pixels, Window, canvas, div, point, px};

use crate::theme::color::{self, mix};
use crate::theme::{control, layout, motion};

use super::paint::{Place, circle, downward, draw, stroke};

/// 不超过这个尺寸就用画得更满的那一版，见设计规格第 4 节
const SMALL_UP_TO: Pixels = px(24.);

/// 界面里的 logo。几何和 `assets/brand/cairn-ui.svg`、`cairn-ui-small.svg` 相同，拆成三层画：
/// 底板、圆环、圆点。等用户决定时只有圆点变色。
#[derive(IntoElement)]
pub struct Logo {
    id: ElementId,
    size: Pixels,
    ask: bool,
    glow: bool,
}

impl Logo {
    pub fn new(id: impl Into<ElementId>, size: Pixels) -> Self {
        Self {
            id: id.into(),
            size,
            ask: false,
            glow: false,
        }
    }

    /// 在等用户决定
    pub fn ask(mut self, ask: bool) -> Self {
        self.ask = ask;
        self
    }

    /// 带影子和一圈很淡的光，用在新会话页
    pub fn glow(mut self) -> Self {
        self.glow = true;
        self
    }
}

/// 圆环和圆点画在 24 × 24 的坐标里，再平移、放大到 100 × 100 的底板上
fn ring_place(tile: Place, small: bool) -> Place {
    let (offset, scale) = if small { (-7., 4.75) } else { (3.5, 3.875) };
    Place {
        origin: tile.at((offset, offset)),
        scale: tile.scale * scale,
    }
}

impl RenderOnce for Logo {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let policy = motion::LOGO_DOT.transition(cx);
        let ask = transition(self.id, f32::from(self.ask), policy, window, cx);
        let dot = mix(color::logo::DOT, color::logo::DOT_ASK, ask);
        let small = self.size <= SMALL_UP_TO;

        let drawing = canvas(
            |_, _, _| {},
            move |bounds, _, window, _| {
                let tile = Place {
                    origin: bounds.origin,
                    scale: f32::from(bounds.size.width) / 100.,
                };
                paint_tile(tile, window);
                let ring = ring_place(tile, small);
                paint_ring(ring, window);
                let mut path = PathBuilder::fill();
                circle(&mut path, ring, (19.6, 12.), 1.9);
                draw(path, dot, window);
            },
        );
        div()
            .flex_none()
            .size(self.size)
            .when(self.glow, |this| {
                this.rounded(self.size * 0.225)
                    .shadow(control::LOGO_SHADOWS.to_vec())
            })
            .child(drawing.size_full())
    }
}

fn paint_tile(place: Place, window: &mut Window) {
    const NEAR: f32 = 0.5;
    const FAR: f32 = 99.5;
    const RADIUS: f32 = 22.5;
    let outline = |mut path: PathBuilder| {
        let radii = point(place.length(RADIUS), place.length(RADIUS));
        path.move_to(place.at((NEAR + RADIUS, NEAR)));
        for (line, corner) in [
            ((FAR - RADIUS, NEAR), (FAR, NEAR + RADIUS)),
            ((FAR, FAR - RADIUS), (FAR - RADIUS, FAR)),
            ((NEAR + RADIUS, FAR), (NEAR, FAR - RADIUS)),
            ((NEAR, NEAR + RADIUS), (NEAR + RADIUS, NEAR)),
        ] {
            path.line_to(place.at(line));
            path.arc_to(radii, px(0.), false, true, place.at(corner));
        }
        path.close();
        path
    };
    draw(
        outline(PathBuilder::fill()),
        downward(color::logo::TILE),
        window,
    );
    let border = place.length(100. * layout::LOGO_BORDER_RATIO);
    draw(
        outline(PathBuilder::stroke(border)),
        color::logo::TILE_BORDER,
        window,
    );
}

fn paint_ring(place: Place, window: &mut Window) {
    let mut path = stroke(place.length(3.));
    path.move_to(place.at((17.2, 7.4)));
    path.arc_to(
        point(place.length(6.8), place.length(6.8)),
        px(0.),
        true,
        false,
        place.at((17.2, 16.6)),
    );
    // 渐变按路径的外框算，正好是 SVG 里写的 3.7 到 20.3
    draw(path, downward(color::logo::RING), window);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 自绘的几何必须和成品 SVG 一致
    #[test]
    fn geometry_matches_the_brand_svgs() {
        let large = include_str!("../../../../assets/brand/cairn-ui.svg");
        let small = include_str!("../../../../assets/brand/cairn-ui-small.svg");
        for svg in [large, small] {
            for text in [
                r#"viewBox="0 0 100 100""#,
                r#"<rect x="0.5" y="0.5" width="99" height="99" rx="22.5""#,
                r#"stroke-width="3" stroke-linecap="round""#,
                r#"<path d="M17.2 7.4A6.8 6.8 0 1 0 17.2 16.6"/>"#,
                r#"<circle cx="19.6" cy="12" r="1.9""#,
                r#"y1="3.7" x2="0" y2="20.3""#,
            ] {
                assert!(svg.contains(text), "成品 SVG 里没有：{text}");
            }
        }
        for (svg, is_small) in [(large, false), (small, true)] {
            let place = ring_place(
                Place {
                    origin: point(px(0.), px(0.)),
                    scale: 1.,
                },
                is_small,
            );
            let offset = f32::from(place.origin.x);
            let text = format!("translate({offset} {offset}) scale({})", place.scale);
            assert!(svg.contains(&text), "成品 SVG 里没有：{text}");
        }
    }
}
