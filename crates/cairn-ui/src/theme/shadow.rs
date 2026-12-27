//! 阴影和发光。窗口边缘的内发光随状态变，在 [`aurora`](super::aurora)。
//!
//! 用法：`div().shadow(shadow::PANEL.to_vec())`。

use gpui_kit::{BoxShadow, Hsla, Point, px};

use super::color::{self, with_alpha};

/// 面板顶边内侧的高光，数值见设计规格 2.4 节。面板没有投影
pub const PANEL: [BoxShadow; 1] = [BoxShadow {
    offset: Point {
        x: px(0.),
        y: px(1.),
    },
    ..glow(color::PANEL_HIGHLIGHT, 0., true)
}];

/// 审批卡片的外发光，数值见设计规格 2.2 节。减少动效时去掉，见 [`ask_card`]
const ASK_CARD: [BoxShadow; 2] = [
    glow(with_alpha(color::ASK, 0.34), 26., false),
    glow(with_alpha(color::ASK, 0.16), 70., false),
];

/// 审批卡片当前该用的外发光
pub const fn ask_card(reduced: bool) -> &'static [BoxShadow] {
    if reduced { &[] } else { &ASK_CARD }
}

/// 不偏移、不外扩的一圈光
pub(super) const fn glow(color: Hsla, blur: f32, inset: bool) -> BoxShadow {
    BoxShadow {
        color,
        offset: Point {
            x: px(0.),
            y: px(0.),
        },
        blur_radius: px(blur),
        spread_radius: px(0.),
        inset,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 规格第 7 节：审批卡片去掉外发光
    #[test]
    fn reduced_motion_removes_the_ask_card_glow() {
        let spec = include_str!("../../../../docs/design-aurora.md");
        for layer in ask_card(false) {
            let blur = f32::from(layer.blur_radius);
            let alpha = format!("{:.2}", layer.color.a);
            let alpha = alpha.trim_start_matches('0');
            let text = format!("模糊 {blur} px、不透明度 {alpha}");
            assert!(spec.contains(&text), "规格里没有：{text}");
        }
        assert_eq!(ask_card(false).len(), 2);
        assert!(ask_card(true).is_empty());
    }
}
