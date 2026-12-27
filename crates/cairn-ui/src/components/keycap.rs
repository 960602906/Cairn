use gpui_kit::base::StyledExt as _;
use gpui_kit::component::kbd::Kbd;
use gpui_kit::prelude::*;
use gpui_kit::{App, FontWeight, Hsla, SharedString, StyleRefinement, Window, div};

use crate::theme::control::keycap;
use crate::theme::{color, radius};

/// 一组键帽，例如 `Ctrl` `N`。颜色跟着旁边的文字走，再淡一些
#[derive(IntoElement)]
pub struct Keycaps {
    keys: Vec<SharedString>,
    color: Hsla,
    style: StyleRefinement,
}

impl Keycaps {
    pub fn new<K: Into<SharedString>>(keys: impl IntoIterator<Item = K>) -> Self {
        Self {
            keys: keys.into_iter().map(Into::into).collect(),
            color: color::TEXT,
            style: StyleRefinement::default(),
        }
    }

    /// 旁边文字的颜色
    pub fn color(mut self, color: Hsla) -> Self {
        self.color = color;
        self
    }
}

impl Styled for Keycaps {
    fn style(&mut self) -> &mut StyleRefinement {
        &mut self.style
    }
}

impl RenderOnce for Keycaps {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        let (color, border) = (
            self.color.opacity(keycap::TEXT_OPACITY),
            self.color.opacity(keycap::BORDER_OPACITY),
        );
        let group = div()
            .flex()
            .flex_none()
            .gap(keycap::GAP)
            .refine_style(&self.style);
        group.children(self.keys.into_iter().map(move |key| {
            Kbd::label(key)
                .flex()
                .items_center()
                .justify_center()
                .h(keycap::HEIGHT)
                .min_w(keycap::MIN_WIDTH)
                .p_0()
                .px(keycap::PADDING)
                .rounded(radius::KEYCAP)
                .border_1()
                .border_color(border)
                .bg(color.opacity(0.))
                .text_color(color)
                .text_size(keycap::TEXT_SIZE)
                .font_weight(FontWeight::MEDIUM)
                .whitespace_nowrap()
        }))
    }
}
