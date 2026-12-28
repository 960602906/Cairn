//! 极光各状态的图层不透明度、位置和窗口边缘光，数值见设计规格第 5 节；减少动效时见第 7 节，
//! 降级的档位见第 8 节。
//!
//! 这里只有数值，画法在 [`crate::aurora`]。

use gpui_kit::{BoxShadow, Hsla, Pixels, px};

use super::color::{self, hex, mix, with_alpha};
use super::shadow::glow;

/// 除新会话页外，窗口底部由透明到它的压暗
pub const DIM: Hsla = with_alpha(color::GROUND, 0.5);

/// 压暗从窗口高度的几分之几开始
pub const DIM_FROM: f32 = 0.45;

/// 完成时闪亮的峰值不透明度
pub const DONE_FLASH_PEAK: f32 = 1.;
/// 闪亮到峰值用掉整段时间的几分之几，剩下的时间落回去
pub const DONE_FLASH_RISE: f32 = 0.35;

/// 贴图里一条光带的颜色：下沿、中段、末梢。下沿最亮，用状态色；往上渐渐变成别的颜色
pub type Ribbon = [Hsla; 3];

/// 绿色贴图的三条光带，从最亮的一条起
pub const WORK_RIBBONS: [Ribbon; 3] = [
    [color::WORK, hex(0x35D6B0), hex(0x2F6FB8)],
    [hex(0x5CF5BE), hex(0x23B4B4), hex(0x2A62B4)],
    [hex(0x3AD0B4), hex(0x2C86BE), hex(0x5448B4)],
];
/// 玫红贴图的三条光带。第二条的下沿和审批卡片描边的一端同色
pub const ASK_RIBBONS: [Ribbon; 3] = [
    [color::ASK, hex(0xD0489A), hex(0x6A3FA8)],
    [color::ASK_BORDER[1], hex(0xF2607A), hex(0xA03E9A)],
    [hex(0xE04C94), hex(0x9444B4), hex(0x4E3CA6)],
];
/// 光幕从上到下的颜色
pub const CURTAIN: [Hsla; 4] = [color::ASK, hex(0x9A6CE0), hex(0x5FD8E0), color::WORK];

/// 贴图四边相对窗口的位置，单位是窗口的宽或高。负数表示伸到窗口外面
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub top: f32,
    pub bottom: f32,
    pub side: f32,
}

/// 会话画面：光带的下沿落在标题栏后面和面板之间
pub const PLACE: Placement = Placement {
    top: -0.50,
    bottom: 0.13,
    side: -0.09,
};
/// 新会话页：整条光带都看得见
pub const PLACE_NEW_SESSION: Placement = Placement {
    top: -0.24,
    bottom: -0.14,
    side: -0.09,
};

/// 平移一次，贴图左右两边各走窗口宽度的几分之几。两边略有差别，光带会跟着舒展一点
pub const DRIFT: [f32; 2] = [0.03, 0.04];

/// 光幕的宽度，以及从哪里扫到哪里。单位都是窗口宽度
pub const CURTAIN_WIDTH: f32 = 0.72;
pub const CURTAIN_PATH: [f32; 2] = [-1.20 * CURTAIN_WIDTH, 2.15 * CURTAIN_WIDTH];

/// 特效的档位，显卡吃紧时往下降
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tier {
    /// 完整
    #[default]
    Full,
    /// 精简：只画当前状态的一层，不平移，没有大面积特效
    Lite,
    /// 静态：不画贴图，其他等同减少动效
    Static,
}

impl Tier {
    pub const ALL: [Self; 3] = [Self::Full, Self::Lite, Self::Static];
}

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
            (Self::Idle, true) => (0.20, 0.),
            (Self::Work, true) => (0.30, 0.),
            (Self::Ask, true) => (0.06, 0.34),
            (Self::NewSession, true) => (0.50, 0.),
            // 完成在减少动效时和平时一样
            (Self::Done, _) => (0.55, 0.),
            (Self::Idle, false) => (0.34, 0.),
            (Self::Work, false) => (0.85, 0.),
            (Self::Ask, false) => (0.06, 0.95),
            (Self::NewSession, false) => (1., 0.),
        };
        Layers { work, ask }
    }

    /// 这个档位实际画出来的两层
    pub fn layers_at(self, tier: Tier, reduced: bool) -> Layers {
        let Layers { work, ask } = self.layers(reduced);
        match tier {
            Tier::Full => Layers { work, ask },
            Tier::Lite if ask > work => Layers { work: 0., ask },
            Tier::Lite => Layers { work, ask: 0. },
            Tier::Static => Layers { work: 0., ask: 0. },
        }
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

impl Edge {
    /// 过渡中途的样子，`t` 是进度
    pub fn mix(from: &Self, to: &Self, t: f32) -> Self {
        let lerp = |from: Pixels, to: Pixels| from + (to - from) * t;
        let glow = match (&from.glow, &to.glow) {
            (None, None) => None,
            // 有一头没有发光：范围不变，只改深浅
            (Some(from), None) => Some(faded(from, 1. - t)),
            (None, Some(to)) => Some(faded(to, t)),
            (Some(from), Some(to)) => Some(BoxShadow {
                color: mix(from.color, to.color, t),
                blur_radius: lerp(from.blur_radius, to.blur_radius),
                ..to.clone()
            }),
        };
        Self {
            width: lerp(from.width, to.width),
            line: mix(from.line, to.line, t),
            glow,
        }
    }
}

fn faded(glow: &BoxShadow, amount: f32) -> BoxShadow {
    BoxShadow {
        color: with_alpha(glow.color, glow.color.a * amount),
        ..glow.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: &str = include_str!("../../../../docs/design-aurora.md");

    #[test]
    fn numbers_match_the_spec() {
        for text in [
            "平移窗口宽度的 3% 到 4%",
            "由透明到 `rgba(5,9,11,.5)` 的压暗",
            "| 完成 | .55，先闪亮到 1（2200 ms） |",
            "| 精简 | 只画当前状态的一层，不平移，换色仍有过渡 |",
            "| 静态 | 不画贴图，底色加静态窗口边缘色 |",
        ] {
            assert!(SPEC.contains(text), "规格里没有：{text}");
        }
        assert_eq!(DRIFT, [0.03, 0.04]);
    }

    #[test]
    fn tiers_keep_fewer_layers() {
        for state in AuroraState::ALL {
            for reduced in [false, true] {
                let layers = state.layers(reduced);
                assert_eq!(state.layers_at(Tier::Full, reduced), layers);
                let Layers { work, ask } = state.layers_at(Tier::Lite, reduced);
                assert!(work == 0. || ask == 0., "{state:?} 只能有一层");
                assert_eq!(work.max(ask), layers.work.max(layers.ask));
                let Layers { work, ask } = state.layers_at(Tier::Static, reduced);
                assert_eq!((work, ask), (0., 0.));
            }
        }
        assert_eq!(AuroraState::Ask.layers_at(Tier::Lite, false).ask, 0.95);
    }

    #[test]
    fn edges_mix_from_one_end_to_the_other() {
        for from in AuroraState::ALL {
            for to in AuroraState::ALL {
                let (from, to) = (from.edge(), to.edge());
                assert_eq!(Edge::mix(&from, &to, 0.).line, from.line);
                let end = Edge::mix(&from, &to, 1.);
                assert_eq!((end.width, end.line), (to.width, to.line));
                let alpha = |edge: &Edge| edge.glow.as_ref().map_or(0., |glow| glow.color.a);
                assert!((alpha(&end) - alpha(&to)).abs() < 1e-6);
                // 中途不会比两头都亮
                let half = Edge::mix(&from, &to, 0.5);
                assert!(alpha(&half) <= alpha(&from).max(alpha(&to)) + 1e-6);
            }
        }
    }

    /// 规格第 7 节：极光不移动并调暗
    #[test]
    fn reduced_motion_dims_the_aurora() {
        use AuroraState::*;
        assert_eq!(Idle.layers(true).work, 0.20);
        assert_eq!(Work.layers(true).work, 0.30);
        assert_eq!(Ask.layers(true).ask, 0.34);
        assert_eq!(NewSession.layers(true).work, 0.50);
        assert_eq!(Done.layers(true), Done.layers(false));
        assert_eq!(Idle.layers(false).work, 0.34);
        for state in AuroraState::ALL {
            let (normal, reduced) = (state.layers(false), state.layers(true));
            assert!(reduced.work <= normal.work && reduced.ask <= normal.ask);
        }
    }
}
