use gpui_kit::prelude::*;
use gpui_kit::{App, FontWeight, Hsla, SharedString, Window, div};

use crate::theme::control::tag;
use crate::theme::{TextRoleExt as _, color, radius, text};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TagKind {
    #[default]
    Neutral,
    /// 新增、已接受
    Added,
    /// 删除、已拒绝、出错
    Removed,
    /// 在推进
    Work,
    /// 等用户决定
    Ask,
}

impl TagKind {
    pub const ALL: [Self; 5] = [
        Self::Neutral,
        Self::Added,
        Self::Removed,
        Self::Work,
        Self::Ask,
    ];

    fn color(self) -> Hsla {
        match self {
            Self::Neutral => color::TEXT_2,
            Self::Added => color::ADDED_TEXT,
            Self::Removed => color::REMOVED_TEXT,
            Self::Work => color::WORK,
            Self::Ask => color::ASK_TEXT,
        }
    }
}

/// 一小段说明状态的文字
#[derive(IntoElement)]
pub struct Tag {
    kind: TagKind,
    label: SharedString,
}

impl Tag {
    pub fn new(kind: TagKind, label: impl Into<SharedString>) -> Self {
        Self {
            kind,
            label: label.into(),
        }
    }
}

impl RenderOnce for Tag {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let color = self.kind.color();
        div()
            .flex_none()
            .px(tag::PADDING)
            .rounded(radius::KEYCAP)
            .bg(color.opacity(tag::FILL_OPACITY))
            .text_role(text::CAPTION, cx)
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(color)
            .whitespace_nowrap()
            .child(self.label)
    }
}
