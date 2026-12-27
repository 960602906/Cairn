use gpui_kit::prelude::*;
use gpui_kit::{App, ClickEvent, ElementId, FontWeight, Hsla, SharedString, Window, base, div};

use crate::theme::color::{self, mix};
use crate::theme::control::{disabled, row};
use crate::theme::{TextRoleExt as _, layout, radius, text};

use super::interaction::{ControlState, Interaction, focus_ring};
use super::paint::rightward;

/// 行首的记号。除了颜色，形状也不同：空心、实心、方块
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Mark {
    #[default]
    Idle,
    /// 在推进
    Work,
    /// 等用户决定
    Ask,
    Failed,
}

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

/// 两行文字的列表行，用在会话列表。默认按两侧栏的底色配文字颜色
#[derive(IntoElement)]
pub struct ListRow {
    id: ElementId,
    title: SharedString,
    subtitle: SharedString,
    time: Option<SharedString>,
    mark: Mark,
    current: bool,
    disabled: bool,
    preview: Option<ControlState>,
    on_click: Option<ClickHandler>,
}

impl ListRow {
    pub fn new(
        id: impl Into<ElementId>,
        title: impl Into<SharedString>,
        subtitle: impl Into<SharedString>,
    ) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            subtitle: subtitle.into(),
            time: None,
            mark: Mark::Idle,
            current: false,
            disabled: false,
            preview: None,
            on_click: None,
        }
    }

    pub fn time(mut self, time: impl Into<SharedString>) -> Self {
        self.time = Some(time.into());
        self
    }

    pub fn mark(mut self, mark: Mark) -> Self {
        self.mark = mark;
        self
    }

    /// 正在看的那一项
    pub fn current(mut self, current: bool) -> Self {
        self.current = current;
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

    pub fn on_click(
        mut self,
        handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_click = Some(Box::new(handler));
        self
    }
}

impl RenderOnce for ListRow {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = Interaction::new(&self.id, self.preview, self.disabled, window, cx);
        let (fill, border) = match self.mark {
            _ if state.disabled => ([disabled::FILL; 2], disabled::BORDER),
            Mark::Ask => (row::CURRENT_ASK, row::CURRENT_ASK_BORDER),
            _ => (row::CURRENT, row::CURRENT_BORDER),
        };
        let overlay = mix(color::HOVER.opacity(0.), color::HOVER, state.hover);
        let overlay = mix(overlay, color::PRESSED, state.press);
        // 按下的底色和当前行的渐变上，次要文字都不到 4.5:1，换成正文色，见设计规格 2.5 节
        let quiet = if self.current {
            color::TEXT
        } else {
            mix(color::TEXT_3_SIDE, color::TEXT, state.press)
        };
        let (title, quiet) = if state.disabled {
            // 两侧栏更透，不能用 `disabled::TEXT`
            (color::TEXT_3_SIDE, color::TEXT_3_SIDE)
        } else {
            (color::TEXT, quiet)
        };

        let surface = div()
            .relative()
            .flex()
            .items_center()
            .gap(row::GAP)
            .w_full()
            .h(layout::SESSION_ROW_HEIGHT)
            .px(row::PADDING_X)
            .py(row::PADDING_Y)
            .rounded(radius::CONTROL)
            .border_1()
            .border_color(border.opacity(if self.current { 1. } else { 0. }))
            .when(self.current, |this| this.bg(rightward(fill)))
            // 悬停和按下叠在当前行的渐变上面，所以单独一层
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded(radius::CONTROL)
                    .bg(overlay),
            )
            .child(mark(self.mark, state.disabled))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(
                        div()
                            .flex()
                            .gap(row::GAP)
                            .text_role(text::UI, cx)
                            .text_color(title)
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .when(self.current, |this| {
                                        this.font_weight(FontWeight::SEMIBOLD)
                                    })
                                    .child(self.title.clone()),
                            )
                            .when_some(self.time, |this, time| {
                                this.child(
                                    div()
                                        .flex_none()
                                        .text_size(text::CAPTION.size)
                                        .text_color(quiet)
                                        .child(time),
                                )
                            }),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_role(text::CAPTION, cx)
                            .line_height(row::SUBTITLE_LINE_HEIGHT)
                            .text_color(quiet)
                            .child(self.subtitle),
                    ),
            )
            .when(state.focused, |this| {
                this.child(focus_ring(radius::CONTROL))
            });

        state
            .listen(base::Button::new(self.id))
            .accessibility_label(self.title)
            .selected(self.current)
            .disabled(state.disabled)
            .focusable(state.live)
            .track_focus(&state.focus)
            .w_full()
            .when(!state.disabled, |this| this.cursor_pointer())
            .when_some(self.on_click.filter(|_| state.live), base::Button::on_click)
            .child(surface)
    }
}

fn mark(mark: Mark, is_disabled: bool) -> impl IntoElement {
    let hollow = |border: Hsla| (border, border.opacity(0.), None);
    let (border, fill, light) = match mark {
        _ if is_disabled => hollow(disabled::TEXT),
        Mark::Idle => hollow(color::TEXT_3),
        Mark::Work => (color::WORK, color::WORK, Some(row::WORK_MARK_GLOW)),
        Mark::Ask => (color::ASK, color::ASK, Some(row::ASK_MARK_GLOW)),
        Mark::Failed => hollow(color::REMOVED_TEXT),
    };
    let radius = match mark {
        Mark::Failed => row::FAILED_MARK_RADIUS,
        _ => radius::CIRCLE,
    };
    div()
        .flex_none()
        .size(row::MARK)
        .rounded(radius)
        .border(row::MARK_BORDER)
        .border_color(border)
        .bg(fill)
        .shadow(light.into_iter().collect())
}
