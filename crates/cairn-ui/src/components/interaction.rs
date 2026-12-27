//! 五种状态：由真实的鼠标、键盘操作得出，或者由陈列页强制指定。

use gpui_kit::base::transition;
use gpui_kit::{
    App, BoxShadow, Div, ElementId, Entity, FocusHandle, KeyDownEvent, KeyUpEvent, MouseButton,
    Pixels, StatefulInteractiveElement, Styled as _, Window, div,
};

use crate::theme::{color, control, motion};

use super::Effect;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ControlState {
    Normal,
    Hover,
    Pressed,
    Focused,
    Disabled,
}

impl ControlState {
    pub const ALL: [Self; 5] = [
        Self::Normal,
        Self::Hover,
        Self::Pressed,
        Self::Focused,
        Self::Disabled,
    ];
}

/// 鼠标和按键现在对组件做了什么
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Pointer {
    hovered: bool,
    pressed: bool,
}

/// 组件该显示成什么样
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Look {
    hovered: bool,
    pressed: bool,
    focused: bool,
    disabled: bool,
}

/// `focused` 是有没有焦点，`keyboard` 是最近一次操作是不是键盘
fn look(
    preview: Option<ControlState>,
    disabled: bool,
    pointer: Pointer,
    focused: bool,
    keyboard: bool,
) -> Look {
    if let Some(state) = preview {
        return Look {
            hovered: matches!(state, ControlState::Hover | ControlState::Pressed),
            pressed: state == ControlState::Pressed,
            focused: state == ControlState::Focused,
            disabled: state == ControlState::Disabled,
        };
    }
    if disabled {
        return Look {
            disabled: true,
            ..Look::default()
        };
    }
    Look {
        hovered: pointer.hovered,
        // 按住之后移出去，或者焦点被抢走，松手不会触发，也就不该再显示成按下
        pressed: pointer.pressed && (pointer.hovered || focused),
        focused: focused && keyboard,
        disabled: false,
    }
}

/// 一个组件的交互状态。悬停和按下是 0 到 1 之间的过渡值
pub(super) struct Interaction {
    pointer: Entity<Pointer>,
    pub focus: FocusHandle,
    pub hover: f32,
    pub press: f32,
    /// 要不要画焦点框
    pub focused: bool,
    pub disabled: bool,
    /// 响应真实操作；强制显示某种状态时不响应
    pub live: bool,
}

impl Interaction {
    pub fn new(
        id: &ElementId,
        preview: Option<ControlState>,
        disabled: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> Self {
        let part = |name: &'static str| ElementId::from((id.clone(), name));
        let focus = window.use_keyed_state(part("focus"), cx, |_, cx| cx.focus_handle());
        let focus = focus.read(cx).clone();
        Self::with_focus(id, focus, preview, disabled, window, cx)
    }

    /// 焦点由别处管理时用，例如输入框
    pub fn with_focus(
        id: &ElementId,
        focus: FocusHandle,
        preview: Option<ControlState>,
        disabled: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> Self {
        let part = |name: &'static str| ElementId::from((id.clone(), name));
        let pointer = window.use_keyed_state(part("pointer"), cx, |_, _| Pointer::default());
        let look = look(
            preview,
            disabled,
            *pointer.read(cx),
            focus.is_focused(window),
            window.last_input_was_keyboard(),
        );
        let mut blend = |name, on: bool| {
            let policy = motion::FEEDBACK.transition(cx);
            transition(part(name), f32::from(on), policy, window, cx)
        };
        Self {
            hover: blend("hover", look.hovered),
            press: blend("press", look.pressed),
            focused: look.focused,
            disabled: look.disabled,
            live: preview.is_none(),
            pointer,
            focus,
        }
    }

    /// 焦点从无到有的过渡，给不用焦点框、而是让描边亮起来的组件用
    pub fn focus_blend(
        &self,
        id: &ElementId,
        focused: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> f32 {
        let policy = motion::FEEDBACK.transition(cx);
        let id = ElementId::from((id.clone(), "lit"));
        transition(id, f32::from(focused), policy, window, cx)
    }

    /// 在 `element` 上接收鼠标和按键。焦点由 gpui-kit 的组件用 [`Self::focus`] 接管
    pub fn listen<E: StatefulInteractiveElement>(&self, element: E) -> E {
        if !self.live {
            return element;
        }
        let pressed = |pressed: bool| {
            let pointer = self.pointer.clone();
            move |cx: &mut App| set(&pointer, cx, |pointer| pointer.pressed = pressed)
        };
        let (down, up, up_out) = (pressed(true), pressed(false), pressed(false));
        let (key_down, key_up) = (pressed(true), pressed(false));
        let pointer = self.pointer.clone();
        element
            .on_hover(move |hovered, _, cx| {
                set(&pointer, cx, |pointer| pointer.hovered = *hovered);
            })
            .on_mouse_down(MouseButton::Left, move |_, _, cx| down(cx))
            .on_mouse_up(MouseButton::Left, move |_, _, cx| up(cx))
            .on_mouse_up_out(MouseButton::Left, move |_, _, cx| up_out(cx))
            .on_key_down(move |event: &KeyDownEvent, _, cx| {
                if activates(&event.keystroke.key) {
                    key_down(cx);
                }
            })
            .on_key_up(move |event: &KeyUpEvent, _, cx| {
                if activates(&event.keystroke.key) {
                    key_up(cx);
                }
            })
    }
}

fn set(pointer: &Entity<Pointer>, cx: &mut App, change: impl FnOnce(&mut Pointer)) {
    pointer.update(cx, |pointer, cx| {
        let before = *pointer;
        change(pointer);
        if *pointer != before {
            cx.notify();
        }
    });
}

/// gpui-kit 的组件都用这两个键触发
fn activates(key: &str) -> bool {
    matches!(key, "enter" | "space")
}

/// 焦点框。父元素要有 `relative()`，`radius` 是父元素的圆角
pub(super) fn focus_ring(radius: Pixels) -> Div {
    let outset = control::FOCUS_OFFSET + control::FOCUS_WIDTH;
    div()
        .absolute()
        .inset(-outset)
        .rounded(radius + outset)
        .border(control::FOCUS_WIDTH)
        .border_color(color::WORK)
}

/// 亮度为 `amount` 的一层光，0 时没有。显卡吃紧时只有全亮和不亮两档
pub(super) fn glow(shadow: BoxShadow, amount: f32, cx: &App) -> Option<BoxShadow> {
    let amount = if Effect::Glow.enabled(cx) {
        amount.clamp(0., 1.)
    } else {
        amount.round().clamp(0., 1.)
    };
    (amount > 0.).then(|| BoxShadow {
        color: shadow.color.opacity(amount),
        ..shadow
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOVERED: Pointer = Pointer {
        hovered: true,
        pressed: false,
    };
    const PRESSED: Pointer = Pointer {
        hovered: true,
        pressed: true,
    };

    #[test]
    fn preview_shows_exactly_the_requested_state() {
        for state in ControlState::ALL {
            // 真实的操作不影响强制显示的样子
            let look = look(Some(state), false, PRESSED, true, true);
            assert_eq!(look.pressed, state == ControlState::Pressed);
            assert_eq!(look.focused, state == ControlState::Focused);
            assert_eq!(look.disabled, state == ControlState::Disabled);
            let hovered = matches!(state, ControlState::Hover | ControlState::Pressed);
            assert_eq!(look.hovered, hovered);
        }
    }

    #[test]
    fn disabled_ignores_everything_else() {
        let look = look(None, true, PRESSED, true, true);
        assert_eq!(
            look,
            Look {
                disabled: true,
                ..Look::default()
            }
        );
    }

    #[test]
    fn focus_ring_is_for_the_keyboard() {
        let focused = |focused, keyboard| look(None, false, HOVERED, focused, keyboard).focused;
        assert!(focused(true, true));
        assert!(!focused(true, false));
        assert!(!focused(false, true));
    }

    #[test]
    fn dragging_out_cancels_the_press() {
        let pressed = |hovered, focused| {
            let pointer = Pointer {
                hovered,
                pressed: true,
            };
            look(None, false, pointer, focused, false).pressed
        };
        assert!(pressed(true, false));
        assert!(!pressed(false, false));
        // 用键盘按下时鼠标不在上面
        assert!(pressed(false, true));
    }

    #[test]
    fn only_enter_and_space_activate() {
        assert!(activates("enter") && activates("space"));
        assert!(!activates("tab") && !activates("a"));
    }
}
