use std::time::Duration;

use gpui_kit::prelude::*;
use gpui_kit::{App, Div, ElementId, Hsla, Window, div, relative};

use crate::theme::control::sweep;
use crate::theme::motion;

use super::effects::Effect;
use super::paint::rightward;
use super::playback::{progress, since_change};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Step,
    Accept,
}

/// 光带从左到右扫过一次。盖在一行上面用，父元素要有 `relative()`。
///
/// `count` 每变一次就扫一次。没在扫的时候什么都不画。
#[derive(IntoElement)]
pub struct Sweep {
    id: ElementId,
    kind: Kind,
    count: usize,
}

impl Sweep {
    /// 步骤完成
    pub fn step(id: impl Into<ElementId>, count: usize) -> Self {
        Self {
            id: id.into(),
            kind: Kind::Step,
            count,
        }
    }

    /// 接受改动：更宽，前缘有一道很窄的亮边
    pub fn accept(id: impl Into<ElementId>, count: usize) -> Self {
        Self {
            kind: Kind::Accept,
            ..Self::step(id, count)
        }
    }
}

/// 一段光带：左端位置和宽度都是占整行的比例
#[derive(Clone, Copy, Debug, PartialEq)]
struct Band {
    left: f32,
    width: f32,
    colors: [Hsla; 2],
}

/// 扫到 `t` 时的光带。渐变只有两个色标，亮边单独一段
fn bands(kind: Kind, t: f32) -> Vec<Band> {
    // 从完全在左边，到完全移出右边
    let travel = |width: f32, from: f32, to: f32| width * (from + (to - from) * t);
    let clear = |color: Hsla| color.opacity(0.);
    match kind {
        Kind::Step => vec![Band {
            left: travel(sweep::STEP_WIDTH, -1., 4.2),
            width: sweep::STEP_WIDTH,
            colors: [clear(sweep::STEP), sweep::STEP],
        }],
        Kind::Accept => {
            let end = 1. / sweep::ACCEPT_WIDTH;
            let head = 1. + sweep::ACCEPT_HEAD_WIDTH / sweep::ACCEPT_WIDTH;
            let left = travel(sweep::ACCEPT_WIDTH, -head, end);
            vec![
                Band {
                    left,
                    width: sweep::ACCEPT_WIDTH,
                    colors: [clear(sweep::ACCEPT), sweep::ACCEPT],
                },
                Band {
                    left: left + sweep::ACCEPT_WIDTH,
                    width: sweep::ACCEPT_HEAD_WIDTH,
                    colors: [sweep::ACCEPT_HEAD, clear(sweep::ACCEPT)],
                },
            ]
        }
    }
}

impl RenderOnce for Sweep {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let elapsed = since_change(self.id, self.count, window, cx);
        light(self.kind, elapsed, window, cx)
    }
}

/// 开始扫之后经过 `elapsed` 时的光带
pub(super) fn light(kind: Kind, elapsed: Option<Duration>, window: &Window, cx: &App) -> Div {
    let motion = match kind {
        Kind::Step => motion::STEP_SWEEP,
        Kind::Accept => motion::ACCEPT_SWEEP,
    };
    let elapsed = elapsed.filter(|_| Effect::Sweep.enabled(cx));
    let bands = progress(elapsed, &motion, window, cx)
        .map(|t| bands(kind, t))
        .unwrap_or_default();
    div()
        .absolute()
        .inset_0()
        .overflow_hidden()
        .children(bands.into_iter().map(|band| {
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .left(relative(band.left))
                .w(relative(band.width))
                .bg(rightward(band.colors))
        }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 起点和终点都完全在行外，出现和消失时不会突然闪一下
    #[test]
    fn starts_and_ends_outside_the_row() {
        for kind in [Kind::Step, Kind::Accept] {
            for band in bands(kind, 0.) {
                assert!(band.left + band.width <= 1e-6, "{kind:?} {band:?}");
            }
            for band in bands(kind, 1.) {
                assert!(band.left >= 1. - 1e-6 || kind == Kind::Step, "{band:?}");
            }
        }
        assert!(bands(Kind::Step, 1.)[0].left >= 1.);
    }
}
