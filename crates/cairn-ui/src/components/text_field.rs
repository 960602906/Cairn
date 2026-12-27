use gpui_kit::component::input::{Input, InputState};
use gpui_kit::prelude::*;
use gpui_kit::{App, ElementId, Entity, Focusable as _, Role, SharedString, Window, div};

use crate::theme::color::{self, mix};
use crate::theme::control::{button, disabled, field};
use crate::theme::{TextRoleExt as _, radius, text};

use super::interaction::{ControlState, Interaction, glow};

/// 单行输入。编辑、选中、输入法都由 gpui-kit 的输入框处理，这里只画外框
#[derive(IntoElement)]
pub struct TextField {
    id: ElementId,
    state: Entity<InputState>,
    label: SharedString,
    disabled: bool,
    preview: Option<ControlState>,
}

impl TextField {
    /// `label` 只给读屏软件，旁边的文字由外面自己放
    pub fn new(
        id: impl Into<ElementId>,
        state: &Entity<InputState>,
        label: impl Into<SharedString>,
    ) -> Self {
        Self {
            id: id.into(),
            state: state.clone(),
            label: label.into(),
            disabled: false,
            preview: None,
        }
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn preview(mut self, state: impl Into<Option<ControlState>>) -> Self {
        self.preview = state.into();
        self
    }
}

impl RenderOnce for TextField {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let focus = self.state.focus_handle(cx);
        // 输入框和按钮不同：用鼠标点进来，也要看得出正在输入
        let editing = self.preview.is_none() && !self.disabled && focus.is_focused(window);
        let state =
            Interaction::with_focus(&self.id, focus, self.preview, self.disabled, window, cx);
        let focused = editing || state.focused;
        let lit = state.focus_blend(&self.id, focused, window, cx);

        let border = mix(color::BORDER, button::BORDER_HOVER, state.hover);
        let border = mix(border, field::FOCUS_BORDER, lit.max(state.press));
        let border = if state.disabled {
            disabled::BORDER
        } else {
            border
        };
        let fill = if state.disabled {
            disabled::FILL
        } else {
            color::CODE_BG
        };
        let frame = div()
            .id(self.id)
            .flex()
            .items_center()
            .w_full()
            .h(field::HEIGHT)
            .px(field::PADDING)
            .rounded(radius::CONTROL)
            .border_1()
            .border_color(border)
            .bg(fill)
            .shadow(glow(field::FOCUS_GLOW, lit, cx).into_iter().collect())
            .text_role(text::UI, cx);
        // 禁用或强制显示时只写出文字：gpui-kit 的输入框禁用后仍占一个 Tab 位，而且关不掉
        if !state.live || state.disabled {
            let text = self.state.read(cx).value();
            let color = if state.disabled {
                disabled::TEXT
            } else {
                color::TEXT
            };
            return frame
                .role(Role::TextInput)
                .aria_label(self.label)
                .aria_value(text.clone())
                .text_color(color)
                .child(div().truncate().child(text));
        }
        state.listen(frame).child(
            Input::new(&self.state)
                .appearance(false)
                .aria_label(self.label)
                .p_0()
                .text_size(text::UI.size)
                .text_color(color::TEXT),
        )
    }
}
