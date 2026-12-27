use gpui_kit::component::{Icon, IconName};
use gpui_kit::prelude::*;
use gpui_kit::{App, ClickEvent, ElementId, FontWeight, Hsla, SharedString, Window, base, div};

use crate::theme::color::{self, mix};
use crate::theme::control::{button, disabled};
use crate::theme::{TextRoleExt as _, layout, radius, text};

use super::interaction::{ControlState, Interaction, focus_ring, glow};
use super::keycap::Keycaps;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ButtonKind {
    #[default]
    Normal,
    /// 主要操作，一处画面最多一个
    Primary,
    /// 等用户决定时的主要操作，只用在审批里
    Ask,
}

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

/// 按钮。悬停时上浮并发光，按下时落回去
#[derive(IntoElement)]
pub struct Button {
    id: ElementId,
    label: SharedString,
    kind: ButtonKind,
    small: bool,
    icon: Option<IconName>,
    keys: Vec<SharedString>,
    disabled: bool,
    preview: Option<ControlState>,
    on_click: Option<ClickHandler>,
}

impl Button {
    pub fn new(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            kind: ButtonKind::Normal,
            small: false,
            icon: None,
            keys: Vec::new(),
            disabled: false,
            preview: None,
            on_click: None,
        }
    }

    pub fn kind(mut self, kind: ButtonKind) -> Self {
        self.kind = kind;
        self
    }

    pub fn primary(self) -> Self {
        self.kind(ButtonKind::Primary)
    }

    pub fn ask(self) -> Self {
        self.kind(ButtonKind::Ask)
    }

    pub fn small(mut self) -> Self {
        self.small = true;
        self
    }

    pub fn icon(mut self, icon: IconName) -> Self {
        self.icon = Some(icon);
        self
    }

    /// 写在文字后面的快捷键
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

/// 一种按钮在平时、悬停、按下时的底色，以及描边和文字
struct Palette {
    fill: [Hsla; 3],
    border: [Hsla; 3],
    text: Hsla,
}

fn palette(kind: ButtonKind, is_disabled: bool) -> Palette {
    let clear = color::HOVER.opacity(0.);
    match (kind, is_disabled) {
        (ButtonKind::Normal, true) => Palette {
            fill: [clear; 3],
            border: [disabled::BORDER; 3],
            text: disabled::TEXT,
        },
        (_, true) => Palette {
            fill: [disabled::FILL; 3],
            border: [disabled::BORDER; 3],
            text: disabled::TEXT,
        },
        (ButtonKind::Normal, false) => Palette {
            fill: [clear, color::HOVER, color::PRESSED],
            border: [color::BORDER, button::BORDER_HOVER, button::BORDER_HOVER],
            text: color::TEXT,
        },
        (ButtonKind::Primary, false) => {
            let fill = [color::WORK, button::PRIMARY_HOVER, button::PRIMARY_PRESSED];
            Palette {
                fill,
                border: fill,
                text: color::ON_WORK,
            }
        }
        (ButtonKind::Ask, false) => {
            let fill = [color::ASK, button::ASK_HOVER, button::ASK_PRESSED];
            Palette {
                fill,
                border: fill,
                text: color::ON_ASK,
            }
        }
    }
}

impl RenderOnce for Button {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = Interaction::new(&self.id, self.preview, self.disabled, window, cx);
        let palette = palette(self.kind, state.disabled);
        let blend = |[normal, hover, pressed]: [Hsla; 3]| {
            mix(mix(normal, hover, state.hover), pressed, state.press)
        };
        let light = match self.kind {
            ButtonKind::Normal => None,
            ButtonKind::Primary => Some(button::PRIMARY_GLOW),
            ButtonKind::Ask => Some(button::ASK_GLOW),
        };
        // 按下时光收回去一半
        let light = light.filter(|_| !state.disabled);
        let light = light.and_then(|light| glow(light, state.hover * (1. - state.press / 2.), cx));
        let (height, padding) = if self.small {
            (layout::SMALL_BUTTON_MIN_HEIGHT, button::SMALL_PADDING)
        } else {
            (layout::BUTTON_MIN_HEIGHT, button::PADDING)
        };

        // 上浮的是里面这一层。点击范围不动，否则鼠标停在下沿时会反复进出
        let surface = div()
            .relative()
            .top(-button::LIFT * (state.hover * (1. - state.press)))
            .flex()
            .items_center()
            .justify_center()
            .gap(button::GAP)
            .min_h(height)
            .px(padding)
            .rounded(radius::CONTROL)
            .border_1()
            .border_color(blend(palette.border))
            .bg(blend(palette.fill))
            .shadow(light.into_iter().collect())
            .text_role(text::UI, cx)
            .text_color(palette.text)
            .when(self.kind != ButtonKind::Normal, |this| {
                this.font_weight(FontWeight::SEMIBOLD)
            })
            .whitespace_nowrap()
            .when_some(self.icon, |this, icon| {
                this.child(Icon::new(icon).size_4().text_color(palette.text))
            })
            .child(self.label.clone())
            .when(!self.keys.is_empty(), |this| {
                this.child(Keycaps::new(self.keys).color(palette.text).ml_0p5())
            })
            .when(state.focused, |this| {
                this.child(focus_ring(radius::CONTROL))
            });

        state
            .listen(base::Button::new(self.id))
            .accessibility_label(self.label)
            .disabled(state.disabled)
            .focusable(state.live)
            .track_focus(&state.focus)
            .flex_none()
            .when(!state.disabled, |this| this.cursor_pointer())
            .when_some(self.on_click.filter(|_| state.live), base::Button::on_click)
            .child(surface)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 三种按钮在三种状态下都看得出变化；禁用后没有任何一种还亮着
    #[test]
    fn states_look_different() {
        for kind in [ButtonKind::Normal, ButtonKind::Primary, ButtonKind::Ask] {
            let [normal, hover, pressed] = palette(kind, false).fill;
            assert_ne!(normal, hover, "{kind:?}");
            assert_ne!(hover, pressed, "{kind:?}");
            assert_ne!(normal, pressed, "{kind:?}");

            let disabled = palette(kind, true);
            assert!(disabled.fill.iter().all(|fill| fill.a < 0.1), "{kind:?}");
            assert_eq!(disabled.text, color::TEXT_3);
        }
    }
}
