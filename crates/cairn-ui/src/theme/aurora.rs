//! 极光各状态的图层不透明度和窗口边缘光，数值见设计规格第 5 节；减少动效时见第 7 节。
//!
//! 这里只有数值，画法在 M1-05。

use gpui_kit::{BoxShadow, Hsla, Pixels, px};

use super::color::{self, with_alpha};
use super::shadow::glow;

/// 除新会话页外，窗口底部由透明到它的压暗
pub const DIM: Hsla = with_alpha(color::GROUND, 0.5);

/// 完成时闪亮的峰值不透明度
pub const DONE_FLASH_PEAK: f32 = 1.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuroraState {
    Idle,
    Work,
    Ask,
    Done,
    NewSession,
}

/// 绿、玫红两层贴图的不透明度
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layers {
    pub work: f32,
    pub ask: f32,
}

/// 窗口边缘：一圈线，加内发光
#[derive(Clone, Debug, PartialEq)]
pub struct Edge {
    pub width: Pixels,
    pub line: Hsla,
    pub glow: Option<BoxShadow>,
}

impl AuroraState {
    pub const ALL: [Self; 5] = [
        Self::Idle,
        Self::Work,
        Self::Ask,
        Self::Done,
        Self::NewSession,
    ];

    pub const fn layers(self, reduced: bool) -> Layers {
        let (work, ask) = match (self, reduced) {
            (Self::Work, true) => (0.30, 0.),
            (Self::Ask, true) => (0.06, 0.34),
            (Self::NewSession, true) => (0.50, 0.),
            // 这两个状态在减少动效时和平时一样
            (Self::Idle, _) => (0.34, 0.),
            (Self::Done, _) => (0.55, 0.),
            (Self::Work, false) => (0.85, 0.),
            (Self::Ask, false) => (0.06, 0.95),
            (Self::NewSession, false) => (1., 0.),
        };
        Layers { work, ask }
    }

    pub const fn edge(self) -> Edge {
        let (width, line, glow) = match self {
            Self::Idle | Self::NewSession => (1., color::rgba(170, 225, 205, 0.18), None),
            Self::Work => (
                1.,
                with_alpha(color::WORK, 0.50),
                Some(glow(with_alpha(color::WORK, 0.20), 26., true)),
            ),
            Self::Ask => (
                1.5,
                with_alpha(color::ASK, 0.75),
                Some(glow(with_alpha(color::ASK, 0.30), 42., true)),
            ),
            Self::Done => (
                1.,
                with_alpha(color::WORK, 0.65),
                Some(glow(with_alpha(color::WORK, 0.18), 20., true)),
            ),
        };
        Edge {
            width: px(width),
            line,
            glow,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 规格第 7 节：极光不移动并调暗
    #[test]
    fn reduced_motion_dims_the_aurora() {
        use AuroraState::*;
        assert_eq!(Work.layers(true).work, 0.30);
        assert_eq!(Ask.layers(true).ask, 0.34);
        assert_eq!(NewSession.layers(true).work, 0.50);
        assert_eq!(Idle.layers(true), Idle.layers(false));
        assert_eq!(Done.layers(true), Done.layers(false));
        for state in AuroraState::ALL {
            let (normal, reduced) = (state.layers(false), state.layers(true));
            assert!(reduced.work <= normal.work && reduced.ask <= normal.ask);
        }
    }
}
