use gpui_kit::base::transition;
use gpui_kit::prelude::*;
use gpui_kit::{App, BoxShadow, ElementId, FontWeight, Hsla, Role, SharedString, Window, div};

use crate::theme::color::{self, mix};
use crate::theme::control::status;
use crate::theme::text::Family;
use crate::theme::{TextRoleExt as _, layout, motion, radius, text};

use super::capsule::dot;
use super::interaction::glow;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Status {
    #[default]
    Idle,
    /// 在推进
    Work,
    /// 等用户决定
    Ask,
    Done,
}

impl Status {
    pub const ALL: [Self; 4] = [Self::Idle, Self::Work, Self::Ask, Self::Done];

    fn look(self) -> Look {
        match self {
            Self::Idle => Look {
                text: color::TEXT,
                border: color::BORDER,
                dot: color::TEXT_3,
                light: None,
            },
            Self::Work => Look {
                text: color::WORK,
                border: status::WORK_BORDER,
                dot: color::WORK,
                light: Some(status::WORK_GLOW),
            },
            Self::Ask => Look {
                text: color::ASK_TEXT,
                border: status::ASK_BORDER,
                dot: color::ASK,
                light: Some(status::ASK_GLOW),
            },
            Self::Done => Look {
                text: color::WORK,
                border: status::DONE_BORDER,
                dot: color::WORK,
                light: None,
            },
        }
    }
}

struct Look {
    text: Hsla,
    border: Hsla,
    dot: Hsla,
    light: Option<BoxShadow>,
}

/// 标题栏里的状态胶囊：说明 agent 在干什么。只显示，不能操作
#[derive(IntoElement)]
pub struct StatusCapsule {
    id: ElementId,
    status: Status,
    label: SharedString,
    count: Option<SharedString>,
}

impl StatusCapsule {
    pub fn new(id: impl Into<ElementId>, status: Status, label: impl Into<SharedString>) -> Self {
        Self {
            id: id.into(),
            status,
            label: label.into(),
            count: None,
        }
    }

    /// 步数，例如 `8 步`
    pub fn count(mut self, count: impl Into<SharedString>) -> Self {
        self.count = Some(count.into());
        self
    }
}

/// 换状态时，从哪一种过渡到哪一种
struct Change {
    from: Status,
    to: Status,
    /// 换过几次，用来让每次变化都从头过渡
    count: usize,
}

impl RenderOnce for StatusCapsule {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let change = window.use_keyed_state((self.id.clone(), "change"), cx, |_, _| Change {
            from: self.status,
            to: self.status,
            count: 0,
        });
        if change.read(cx).to != self.status {
            change.update(cx, |change, _| {
                change.from = change.to;
                change.to = self.status;
                change.count += 1;
            });
        }
        let (from, to, count) = {
            let Change { from, to, count } = change.read(cx);
            (from.look(), to.look(), *count as f32)
        };
        let policy = motion::STATUS.transition(cx);
        let id = ElementId::from((self.id.clone(), "color"));
        let left = count - transition(id, count, policy, window, cx);
        let t = 1. - left.clamp(0., 1.);
        let lights = [(from.light, 1. - t), (to.light, t)];
        let lights = lights
            .into_iter()
            .filter_map(|(light, amount)| glow(light?, amount, cx));

        div()
            .id(self.id)
            .role(Role::Status)
            .aria_label(self.label.clone())
            .flex()
            .flex_none()
            .items_center()
            .gap(status::GAP)
            .h(layout::CAPSULE_HEIGHT)
            .px(status::PADDING)
            .rounded(radius::CAPSULE)
            .border_1()
            .border_color(mix(from.border, to.border, t))
            .bg(status::FILL)
            .shadow(lights.collect())
            .text_role(text::UI, cx)
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(mix(from.text, to.text, t))
            .whitespace_nowrap()
            .child(dot(mix(from.dot, to.dot, t)))
            .child(self.label)
            .when_some(self.count, |this, count| {
                this.child(
                    div()
                        .font(Family::Mono.font(cx).clone())
                        .text_size(text::CAPTION.size)
                        .text_color(color::TEXT_2)
                        .child(count),
                )
            })
    }
}
