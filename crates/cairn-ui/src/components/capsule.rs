use gpui_kit::component::{Icon, IconName};
use gpui_kit::prelude::*;
use gpui_kit::{
    AnyElement, App, ClickEvent, ElementId, FontWeight, SharedString, Window, base, div,
};

use crate::theme::color::{self, mix};
use crate::theme::control::{capsule, disabled, status};
use crate::theme::text::Family;
use crate::theme::{TextRoleExt as _, layout, radius, text};

use super::interaction::{ControlState, Interaction, focus_ring};
use super::keycap::Keycaps;

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

/// 标题栏里的胶囊：品牌、会话标题、按钮。设了 [`Capsule::on_click`] 的才能操作
#[derive(IntoElement)]
pub struct Capsule {
    id: ElementId,
    label: Option<SharedString>,
    accessibility_label: Option<SharedString>,
    strong: bool,
    subtitle: Option<SharedString>,
    leading: Option<AnyElement>,
    icon: Option<IconName>,
    count: Option<usize>,
    keys: Vec<SharedString>,
    disabled: bool,
    preview: Option<ControlState>,
    on_click: Option<ClickHandler>,
}

impl Capsule {
    pub fn new(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Self {
        Self {
            label: Some(label.into()),
            ..Self::empty(id.into())
        }
    }

    /// 只有图标的圆形胶囊，`label` 只给读屏软件
    pub fn icon_only(
        id: impl Into<ElementId>,
        icon: IconName,
        label: impl Into<SharedString>,
    ) -> Self {
        Self {
            icon: Some(icon),
            accessibility_label: Some(label.into()),
            ..Self::empty(id.into())
        }
    }

    fn empty(id: ElementId) -> Self {
        Self {
            id,
            label: None,
            accessibility_label: None,
            strong: false,
            subtitle: None,
            leading: None,
            icon: None,
            count: None,
            keys: Vec::new(),
            disabled: false,
            preview: None,
            on_click: None,
        }
    }

    /// 标题：加粗，字号大一号
    pub fn title(mut self) -> Self {
        self.strong = true;
        self
    }

    pub fn subtitle(mut self, subtitle: impl Into<SharedString>) -> Self {
        self.subtitle = Some(subtitle.into());
        self
    }

    /// 放在最左边的 20 px 图形，例如 [`Logo`](super::Logo)
    pub fn leading(mut self, leading: impl IntoElement) -> Self {
        self.leading = Some(leading.into_any_element());
        self
    }

    pub fn icon(mut self, icon: IconName) -> Self {
        self.icon = Some(icon);
        self
    }

    /// 0 不显示
    pub fn count(mut self, count: usize) -> Self {
        self.count = (count > 0).then_some(count);
        self
    }

    pub fn keys<K: Into<SharedString>>(mut self, keys: impl IntoIterator<Item = K>) -> Self {
        self.keys = keys.into_iter().map(Into::into).collect();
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

impl RenderOnce for Capsule {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = Interaction::new(&self.id, self.preview, self.disabled, window, cx);
        let fill = mix(capsule::FILL, capsule::HOVER, state.hover);
        let fill = mix(fill, capsule::PRESSED, state.press);
        let icon_only = self.label.is_none();
        let (main, quiet) = if state.disabled {
            (color::TEXT_3_SIDE, color::TEXT_3_SIDE)
        } else {
            (color::TEXT, mix(color::TEXT_2, color::TEXT, state.hover))
        };
        let role = if self.strong { text::BODY } else { text::UI };

        let surface = div()
            .relative()
            .flex()
            .items_center()
            .justify_center()
            .gap(capsule::GAP)
            .h(layout::CAPSULE_HEIGHT)
            .map(|this| match (icon_only, self.leading.is_some()) {
                (true, _) => this.w(layout::CAPSULE_HEIGHT),
                (false, true) => this.pl(capsule::LOGO_PADDING).pr(capsule::PADDING),
                (false, false) => this.px(capsule::PADDING),
            })
            .rounded(radius::CAPSULE)
            .bg(fill)
            .text_role(role, cx)
            .text_color(main)
            .whitespace_nowrap()
            .children(self.leading)
            .when_some(self.icon, |this, icon| {
                let color = if icon_only { quiet } else { main };
                this.child(Icon::new(icon).size_4().text_color(color))
            })
            .when_some(self.label.clone(), |this, label| {
                let label = div().child(label);
                this.child(label.when(self.strong, |this| this.font_weight(FontWeight::SEMIBOLD)))
            })
            .when_some(self.subtitle, |this, subtitle| {
                this.child(div().text_color(capsule::SUBTITLE).child(subtitle))
            })
            .when_some(self.count, |this, count| {
                this.child(badge(count, state.disabled, cx))
            })
            .when(!self.keys.is_empty(), |this| {
                this.child(Keycaps::new(self.keys).color(quiet))
            })
            .when(state.focused, |this| {
                this.child(focus_ring(radius::CAPSULE))
            });

        let label = self.accessibility_label.or(self.label);
        let base = base::Button::new(self.id).flex_none();
        let Some(on_click) = self.on_click.filter(|_| state.live) else {
            // 只显示内容的胶囊不是按钮，不参与 Tab 切换
            return base.focusable(false).child(surface);
        };
        state
            .listen(base)
            .when_some(label, base::Button::accessibility_label)
            .disabled(state.disabled)
            .track_focus(&state.focus)
            .when(!state.disabled, |this| this.cursor_pointer())
            .on_click(on_click)
            .child(surface)
    }
}

fn badge(count: usize, disabled: bool, cx: &App) -> impl IntoElement {
    let (fill, text) = if disabled {
        (disabled::BORDER, color::TEXT_3_SIDE)
    } else {
        (capsule::COUNT_FILL, capsule::COUNT_TEXT)
    };
    div()
        .text_role(text::CAPTION, cx)
        .font(Family::Mono.font(cx).clone())
        .font_weight(FontWeight::SEMIBOLD)
        .px(capsule::COUNT_PADDING)
        .rounded(capsule::COUNT_RADIUS)
        .bg(fill)
        .text_color(text)
        .child(count.to_string())
}

/// 圆点，用在状态胶囊里
pub(super) fn dot(color: gpui_kit::Hsla) -> gpui_kit::Div {
    div()
        .flex_none()
        .size(status::DOT)
        .rounded(radius::CIRCLE)
        .bg(color)
}
