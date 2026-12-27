use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::prelude::*;
use gpui_kit::{
    AnyElement, App, ClickEvent, ElementId, Pixels, ScrollHandle, Window, base, div, px,
};

use crate::theme::color::{self, mix};
use crate::theme::control::disabled;
use crate::theme::{radius, shadow, space};

use super::interaction::{ControlState, Interaction, focus_ring};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PanelKind {
    /// 消息流、审阅、设置
    #[default]
    Main,
    /// 会话栏、本轮栏，更透
    Side,
}

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

/// 圆角面板。
///
/// GPUI 只能裁剪矩形：铺着底色的行滚到边上，会把圆角盖成直角。所以面板按左右缩进
/// 在上下留出够用的空白，而且留在滚动区域外面，滚到哪里都有效。
#[derive(IntoElement)]
pub struct Panel {
    id: ElementId,
    kind: PanelKind,
    inset: Pixels,
    scroll: Option<ScrollHandle>,
    disabled: bool,
    preview: Option<ControlState>,
    on_click: Option<ClickHandler>,
    style: gpui_kit::StyleRefinement,
    children: Vec<AnyElement>,
}

impl Panel {
    pub fn new(id: impl Into<ElementId>) -> Self {
        Self {
            id: id.into(),
            kind: PanelKind::Main,
            inset: space::SM,
            scroll: None,
            disabled: false,
            preview: None,
            on_click: None,
            style: gpui_kit::StyleRefinement::default(),
            children: Vec::new(),
        }
    }

    pub fn kind(mut self, kind: PanelKind) -> Self {
        self.kind = kind;
        self
    }

    /// 内容左右缩进多少，默认 8。上下的留白由它算出来
    pub fn inset(mut self, inset: impl Into<Pixels>) -> Self {
        self.inset = inset.into();
        self
    }

    /// 内容可以上下滚动，也能用方向键、翻页键滚；用 Tab 切到看不见的组件时自动滚过去。
    /// 面板的高度要由外面给定
    pub fn scroll(mut self, handle: &ScrollHandle) -> Self {
        self.scroll = Some(handle.clone());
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

    /// 整个面板当按钮用，例如一张可以选的卡片
    pub fn on_click(
        mut self,
        handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_click = Some(Box::new(handler));
        self
    }
}

impl Styled for Panel {
    fn style(&mut self) -> &mut gpui_kit::StyleRefinement {
        &mut self.style
    }
}

impl ParentElement for Panel {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(elements);
    }
}

/// 圆角为 `radius`、左右缩进为 `inset` 时，上下至少留多少，内容的直角才不会越出圆弧。
/// 算式见设计规格第 9 节
pub fn corner_clearance(radius: Pixels, inset: Pixels) -> Pixels {
    let (radius, inset) = (f32::from(radius), f32::from(inset));
    let over = (radius - inset).max(0.);
    px(radius - (radius * radius - over * over).sqrt())
}

impl RenderOnce for Panel {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = Interaction::new(&self.id, self.preview, self.disabled, window, cx);
        // 只能滚动的面板，点里面的内容时自己不跟着变
        let pressable = self.on_click.is_some();
        let (hover, press) = if pressable {
            (state.hover, state.press)
        } else {
            (0., 0.)
        };
        let border = mix(color::LINE, color::BORDER, hover);
        let border = mix(border, color::TEXT_3, press);
        let border = if state.disabled {
            disabled::BORDER
        } else {
            border
        };
        let overlay = mix(color::HOVER.opacity(0.), color::HOVER, press);
        let fill = match self.kind {
            PanelKind::Main => color::PANEL,
            PanelKind::Side => color::PANEL_SIDE,
        };
        // 取整到物理像素，免得边上露出半个像素
        let clearance = corner_clearance(radius::PANEL, self.inset).ceil();

        use gpui_kit::base::StyledExt as _;
        let mut surface = div()
            .id((self.id.clone(), "surface"))
            .relative()
            .flex()
            .flex_col()
            .size_full()
            .px(self.inset)
            .py(clearance)
            .rounded(radius::PANEL)
            .border_1()
            .border_color(border)
            .bg(fill)
            .shadow(shadow::PANEL.to_vec())
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded(radius::PANEL - px(1.))
                    .bg(overlay),
            )
            .when(state.disabled, |this| this.text_color(disabled::TEXT));
        surface = match &self.scroll {
            Some(handle) => {
                let content = div()
                    .id("content")
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .when(!state.disabled, |this| {
                        this.overflow_y_scroll().track_scroll(handle)
                    })
                    .when(state.disabled, |this| this.overflow_hidden())
                    .children(self.children);
                surface.child(content).vertical_scrollbar(handle)
            }
            None => surface.children(self.children),
        };
        let surface = surface.when(state.focused, |this| this.child(focus_ring(radius::PANEL)));

        let base = base::Button::new(self.id.clone())
            .items_stretch()
            .justify_start()
            .line_height(gpui_kit::relative(1.5))
            .refine_style(&self.style)
            .disabled(state.disabled);
        let clickable = self.on_click.filter(|_| state.live);
        let scrollable = self.scroll.filter(|_| state.live);
        if clickable.is_none() && scrollable.is_none() {
            return base.focusable(false).child(surface);
        }
        let base = state.listen(base).track_focus(&state.focus);
        let base = match clickable {
            Some(on_click) => base
                .when(!state.disabled, |this| this.cursor_pointer())
                .on_click(on_click),
            None => base.role(gpui_kit::Role::ScrollView),
        };
        base.when_some(scrollable, |this, handle| {
            this.on_key_down(move |event, window, cx| {
                if let Some(delta) = scroll_by(&event.keystroke.key, handle.bounds().size.height) {
                    scroll(&handle, delta);
                    window.refresh();
                    cx.stop_propagation();
                }
            })
        })
        .child(surface)
    }
}

/// 按键对应的滚动距离，正数往下
fn scroll_by(key: &str, page: Pixels) -> Option<Pixels> {
    /// 一次滚两三行
    const LINE: Pixels = px(48.);
    // 翻页时留一行重叠，读起来接得上
    let page = (page - LINE).max(LINE);
    Some(match key {
        "down" => LINE,
        "up" => -LINE,
        "pagedown" => page,
        "pageup" => -page,
        "end" => Pixels::MAX,
        "home" => -Pixels::MAX,
        _ => return None,
    })
}

fn scroll(handle: &ScrollHandle, delta: Pixels) {
    let mut offset = handle.offset();
    offset.y = (offset.y - delta).clamp(-handle.max_offset().y, px(0.));
    handle.set_offset(offset);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 规格第 9 节的留白表
    #[test]
    fn clearance_matches_the_spec_table() {
        let spec = include_str!("../../../../docs/design-aurora.md");
        for (inset, label) in [(0., "0（铺满整宽）"), (4., "4"), (8., "8")] {
            let written = |radius: Pixels| {
                let value = f32::from(corner_clearance(radius, px(inset)));
                format!("{}", (value * 10.).round() / 10.)
            };
            let (panel, card) = (written(radius::PANEL), written(radius::CONTROL));
            let row = format!("| {label} | {panel} | {card} |");
            assert!(spec.contains(&row), "规格里没有：{row}");
        }
        assert_eq!(corner_clearance(radius::PANEL, px(14.)), px(0.));
        assert_eq!(corner_clearance(radius::PANEL, px(24.)), px(0.));
    }

    /// 直角顶点到圆心的距离不超过半径，就说明没有越出圆弧
    #[test]
    fn corners_stay_inside_the_arc() {
        let radius = f32::from(radius::PANEL);
        for inset in 0..=14 {
            let inset = inset as f32;
            let clearance = f32::from(corner_clearance(radius::PANEL, px(inset)).ceil());
            let distance = (radius - inset).hypot(radius - clearance);
            assert!(distance <= radius + 1e-3, "缩进 {inset}：{distance}");
        }
    }

    #[test]
    fn keys_scroll_by_lines_and_pages() {
        let page = px(300.);
        assert_eq!(scroll_by("down", page), Some(px(48.)));
        assert_eq!(scroll_by("pageup", page), Some(px(-252.)));
        // 面板很矮时翻页也不会倒着走
        assert_eq!(scroll_by("pagedown", px(20.)), Some(px(48.)));
        assert_eq!(scroll_by("a", page), None);
    }
}
