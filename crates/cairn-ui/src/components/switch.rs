use gpui_kit::base::transition;
use gpui_kit::prelude::*;
use gpui_kit::{App, ElementId, SharedString, Window, base, div, px};

use crate::theme::color::mix;
use crate::theme::control::switch;
use crate::theme::{motion, radius};

use super::interaction::{ControlState, Interaction, focus_ring, glow};

type ChangeHandler = Box<dyn Fn(bool, &mut Window, &mut App)>;

/// 开关。滑块回弹到位，按住时微微拉长
#[derive(IntoElement)]
pub struct Switch {
    id: ElementId,
    label: SharedString,
    checked: bool,
    disabled: bool,
    preview: Option<ControlState>,
    on_change: Option<ChangeHandler>,
}

impl Switch {
    /// `label` 只给读屏软件，旁边的文字由外面自己放
    pub fn new(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            checked: false,
            disabled: false,
            preview: None,
            on_change: None,
        }
    }

    pub fn checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn preview(mut self, state: impl Into<Option<ControlState>>) -> Self {
        self.preview = state.into();
        self
    }

    pub fn on_change(mut self, handler: impl Fn(bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_change = Some(Box::new(handler));
        self
    }
}

impl RenderOnce for Switch {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = Interaction::new(&self.id, self.preview, self.disabled, window, cx);
        let part = |name: &'static str| ElementId::from((self.id.clone(), name));
        let target = f32::from(self.checked);
        // 位置会回弹，颜色不能跟着越过终点，所以分开过渡
        let slide = motion::SWITCH.transition(cx);
        let slide = transition(part("slide"), target, slide, window, cx);
        let tint = motion::FEEDBACK.transition(cx);
        let tint = transition(part("tint"), target, tint, window, cx);

        let off = mix(switch::OFF, switch::OFF_HOVER, state.hover);
        let (track, thumb) = if state.disabled {
            (switch::DISABLED, switch::DISABLED_THUMB)
        } else {
            (
                mix(off, switch::ON, tint),
                mix(switch::OFF_THUMB, switch::ON_THUMB, tint),
            )
        };
        let light = glow(switch::HOVER_GLOW, state.hover * tint, cx);
        let light = light.filter(|_| !state.disabled);
        // 靠右时向左拉长，不会顶出轨道
        let squash = switch::SQUASH * state.press;
        let left = switch::PADDING + switch::TRAVEL * slide - squash * slide;

        let surface = div()
            .relative()
            .w(switch::WIDTH)
            .h(switch::HEIGHT)
            .rounded(radius::CIRCLE)
            .bg(track)
            .shadow(light.into_iter().collect())
            .child(
                div()
                    .absolute()
                    .top(switch::PADDING)
                    .left(left.max(px(0.)))
                    .w(switch::THUMB + squash)
                    .h(switch::THUMB)
                    .rounded(radius::CIRCLE)
                    .bg(thumb),
            )
            .when(state.focused, |this| {
                this.child(focus_ring(switch::HEIGHT / 2.))
            });

        state
            .listen(base::Switch::new(self.id.clone()))
            .accessibility_label(self.label)
            .checked(self.checked)
            .disabled(state.disabled)
            .tab_stop(state.live)
            .track_focus(&state.focus)
            .flex_none()
            .when(!state.disabled, |this| this.cursor_pointer())
            .when_some(self.on_change.filter(|_| state.live), |this, on_change| {
                this.on_change(move |checked, _, window, cx| on_change(checked, window, cx))
            })
            .child(surface)
    }
}
