use std::time::Instant;

use gpui_kit::prelude::*;
use gpui_kit::{App, ElementId, Hsla, Pixels, Role, Window, div};

use crate::theme::motion::{self, Motion};
use crate::theme::text::TextRole;
use crate::theme::{TextRoleExt as _, color, text};

use super::playback::progress;

/// 滚动数字：每一位各自滚到新的数字。第一次出现时直接显示，不滚动
#[derive(IntoElement)]
pub struct RollingNumber {
    id: ElementId,
    value: u32,
    role: TextRole,
    color: Hsla,
    motion: Motion,
}

impl RollingNumber {
    pub fn new(id: impl Into<ElementId>, value: u32) -> Self {
        Self {
            id: id.into(),
            value,
            role: text::UI,
            color: color::TEXT,
            motion: motion::NUMBER,
        }
    }

    pub fn role(mut self, role: TextRole) -> Self {
        self.role = role;
        self
    }

    pub fn color(mut self, color: Hsla) -> Self {
        self.color = color;
        self
    }

    /// 任务完成时用，滚得更久
    pub fn finale(mut self) -> Self {
        self.motion = motion::DONE_NUMBER;
        self
    }
}

/// 数字里的一位
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Place {
    /// 转到哪个数字，3.5 表示 3 和 4 各露一半
    digit: f32,
    /// 这一位展开了多少：位数变多或变少时，在 0 和 1 之间
    shown: f32,
}

/// 停稳之后的各位，从个位开始，补齐到 `count` 位
fn places(value: u32, count: usize) -> Vec<Place> {
    let mut places = Vec::new();
    let mut rest = value;
    while rest > 0 || places.is_empty() {
        places.push(Place {
            digit: (rest % 10) as f32,
            shown: 1.,
        });
        rest /= 10;
    }
    places.resize(places.len().max(count), Place::default());
    places
}

/// 从 `from` 滚到 `value`，进度为 `t` 时的各位
fn between(from: &[Place], value: u32, t: f32) -> Vec<Place> {
    let target = places(value, from.len());
    let mix = |from: f32, to: f32| from + (to - from) * t;
    target
        .iter()
        .enumerate()
        .map(|(index, to)| {
            let from = from.get(index).copied().unwrap_or_default();
            Place {
                digit: mix(from.digit, to.digit),
                shown: mix(from.shown, to.shown),
            }
        })
        .collect()
}

struct Reel {
    value: u32,
    from: Vec<Place>,
    /// 现在画出来的样子。滚到一半又换了数，就从这里接着滚
    current: Vec<Place>,
    started: Option<Instant>,
}

impl RenderOnce for RollingNumber {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let now = cx.background_executor().now();
        let value = self.value;
        let reel = window.use_keyed_state(self.id.clone(), cx, |_, _| Reel {
            value,
            from: Vec::new(),
            current: places(value, 0),
            started: None,
        });
        if reel.read(cx).value != value {
            reel.update(cx, |reel, _| {
                reel.value = value;
                reel.from = reel.current.clone();
                reel.started = Some(now);
            });
        }
        let started = reel.read(cx).started;
        let elapsed = started.map(|at| now.saturating_duration_since(at));
        let t = progress(elapsed, &self.motion, window, cx);
        let current = match t {
            Some(t) => between(&reel.read(cx).from, value, t),
            None => places(value, 0),
        };
        reel.update(cx, |reel, _| reel.current.clone_from(&current));

        let mut font = self.role.family.font(cx).clone();
        font.weight = self.role.weight;
        let text_system = cx.text_system();
        let font = text_system.resolve_font(&font);
        let digit = text_system
            .ch_advance(font, self.role.size)
            .unwrap_or(self.role.size * 0.6);

        div()
            .id(self.id)
            .role(Role::Label)
            .aria_label(value.to_string())
            .flex()
            .flex_none()
            .text_role(self.role, cx)
            .text_color(self.color)
            .children(
                current
                    .into_iter()
                    .rev()
                    .map(|place| wheel(place, digit, self.role.line_height)),
            )
    }
}

/// 一位的转轮。只画露出来的一两个数字，越靠边越淡
fn wheel(place: Place, width: Pixels, height: Pixels) -> impl IntoElement {
    let digit = place.digit.clamp(0., 9.);
    let (first, passed) = (digit.floor(), digit.fract());
    let glyph = |digit: f32, offset: f32| {
        div()
            .absolute()
            .left_0()
            .top(height * offset)
            .w(width)
            .text_center()
            .opacity((1. - offset.abs()) * place.shown)
            .child((digit as u8).to_string())
    };
    div()
        .relative()
        .flex_none()
        .overflow_hidden()
        .w(width * place.shown)
        .h(height)
        .child(glyph(first, -passed))
        .when(passed > 0., |this| {
            this.child(glyph(first + 1., 1. - passed))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn digits(places: &[Place]) -> Vec<(f32, f32)> {
        places.iter().map(|p| (p.digit, p.shown)).collect()
    }

    #[test]
    fn splits_numbers_into_digits() {
        assert_eq!(digits(&places(0, 0)), [(0., 1.)]);
        assert_eq!(digits(&places(86, 0)), [(6., 1.), (8., 1.)]);
        // 补齐的高位不显示
        assert_eq!(digits(&places(7, 3)), [(7., 1.), (0., 0.), (0., 0.)]);
    }

    #[test]
    fn rolls_each_digit_straight_to_its_target() {
        let from = places(12, 0);
        assert_eq!(between(&from, 86, 0.), from);
        assert_eq!(digits(&between(&from, 86, 0.5)), [(4., 1.), (4.5, 1.)]);
        assert_eq!(between(&from, 86, 1.), places(86, 0));
    }

    #[test]
    fn grows_and_shrinks_when_the_length_changes() {
        // 9 到 10：十位从看不见展开
        let grown = between(&places(9, 0), 10, 0.5);
        assert_eq!(digits(&grown), [(4.5, 1.), (0.5, 0.5)]);
        // 100 到 99：百位收起
        let shrunk = between(&places(100, 0), 99, 1.);
        assert_eq!(digits(&shrunk), [(9., 1.), (9., 1.), (0., 0.)]);
    }

    #[test]
    fn interrupting_continues_from_the_current_position() {
        let halfway = between(&places(0, 0), 8, 0.5);
        assert_eq!(digits(&halfway), [(4., 1.)]);
        assert_eq!(between(&halfway, 2, 0.), halfway);
        assert_eq!(digits(&between(&halfway, 2, 0.5)), [(3., 1.)]);
    }
}
