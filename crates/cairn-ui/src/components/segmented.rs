use std::rc::Rc;

use gpui_kit::base::{Radio, RadioGroup, transition};
use gpui_kit::prelude::*;
use gpui_kit::{App, Axis, ElementId, Pixels, SharedString, TextRun, Window, div, px};

use crate::theme::color::{self, mix};
use crate::theme::control::{disabled, segmented};
use crate::theme::{TextRoleExt as _, motion, radius, text};

use super::interaction::{ControlState, Interaction, focus_ring};

type SelectHandler = Rc<dyn Fn(usize, &mut Window, &mut App)>;

/// 分段选择：几项里选一项。整组只占一个 Tab 位，用方向键换选项
#[derive(IntoElement)]
pub struct Segmented {
    id: ElementId,
    label: SharedString,
    items: Vec<SharedString>,
    selected: usize,
    disabled: bool,
    preview: Option<ControlState>,
    on_select: Option<SelectHandler>,
}

impl Segmented {
    /// `label` 只给读屏软件
    pub fn new<I: Into<SharedString>>(
        id: impl Into<ElementId>,
        label: impl Into<SharedString>,
        items: impl IntoIterator<Item = I>,
    ) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            items: items.into_iter().map(Into::into).collect(),
            selected: 0,
            disabled: false,
            preview: None,
            on_select: None,
        }
    }

    pub fn selected(mut self, selected: usize) -> Self {
        self.selected = selected;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    /// 悬停、按下、焦点显示在没选中的第一项上
    pub fn preview(mut self, state: impl Into<Option<ControlState>>) -> Self {
        self.preview = state.into();
        self
    }

    pub fn on_select(mut self, handler: impl Fn(usize, &mut Window, &mut App) + 'static) -> Self {
        self.on_select = Some(Rc::new(handler));
        self
    }
}

impl RenderOnce for Segmented {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        // 每一项一样宽，底板才能在中间平滑移动
        let widths = self.items.iter().map(|item| label_width(item, window, cx));
        let width = widths.fold(px(0.), Pixels::max).ceil() + segmented::PADDING_X * 2.;
        let slide = motion::SWITCH.transition(cx);
        let slide_id = ElementId::from((self.id.clone(), "slide"));
        let position = transition(slide_id, self.selected as f32, slide, window, cx);
        let inactive = self.disabled || self.preview == Some(ControlState::Disabled);
        let previewed = if self.selected == 0 { 1 } else { 0 };
        let inner_radius = radius::CONTROL - segmented::INSET;

        let thumb = div()
            .absolute()
            .top_0()
            .bottom_0()
            .left(width * position)
            .w(width)
            .rounded(inner_radius)
            .bg(if inactive {
                disabled::FILL
            } else {
                color::PRESSED
            });

        let mut items = Vec::with_capacity(self.items.len());
        for (index, label) in self.items.into_iter().enumerate() {
            let id = ElementId::from((self.id.clone(), index.to_string()));
            // 强制显示时，只有一项是那种状态，其余照常但也不响应操作
            let preview = self.preview.map(|state| match state {
                ControlState::Disabled => state,
                _ if index == previewed => state,
                _ => ControlState::Normal,
            });
            let state = Interaction::new(&id, preview, self.disabled, window, cx);
            let selected = index == self.selected;
            let quiet = mix(color::TEXT_2, color::TEXT, state.hover);
            let text_color = match (state.disabled, selected) {
                (true, _) => disabled::TEXT,
                (false, true) => color::TEXT,
                (false, false) => quiet,
            };
            let overlay = mix(color::HOVER.opacity(0.), color::HOVER, state.hover);
            let overlay = mix(overlay, color::PRESSED, state.press);
            let on_select = self.on_select.clone().filter(|_| state.live);

            let item = state
                .listen(Radio::new(id))
                .accessibility_label(label.clone())
                .checked(selected)
                .disabled(state.disabled)
                .tab_stop(state.live)
                .track_focus(&state.focus)
                .relative()
                .flex()
                .items_center()
                .justify_center()
                .w(width)
                .rounded(inner_radius)
                .when(!selected, |this| this.bg(overlay))
                .text_color(text_color)
                .when(!state.disabled, |this| this.cursor_pointer())
                .when_some(on_select, |this, on_select| {
                    this.on_change(move |_, _, window, cx| on_select(index, window, cx))
                })
                .child(label)
                .when(state.focused, |this| this.child(focus_ring(inner_radius)));
            items.push(item);
        }

        let track = div().relative().flex().child(thumb).children(items);
        RadioGroup::new(self.id)
            .axis(Axis::Horizontal)
            .aria_label(self.label)
            .flex()
            .flex_none()
            .p(segmented::INSET - px(1.))
            .rounded(radius::CONTROL)
            .border_1()
            .border_color(if inactive {
                disabled::BORDER
            } else {
                color::BORDER
            })
            .text_role(text::UI, cx)
            .whitespace_nowrap()
            .child(track)
    }
}

fn label_width(label: &SharedString, window: &Window, cx: &App) -> Pixels {
    let run = TextRun {
        len: label.len(),
        font: text::UI.family.font(cx).clone(),
        color: color::TEXT,
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    let line = window
        .text_system()
        .shape_line(label.clone(), text::UI.size, &[run], None);
    line.width
}
