//! 每个组件的五种状态，旁边放一个能实际操作的。

use cairn_ui::components::{
    Button, Capsule, ControlState, Keycaps, ListRow, Logo, Mark, Panel, Segmented, Status,
    StatusCapsule, StepNode, StepRow, StepStatus, Switch, Tag, TagKind, TextField,
};
use cairn_ui::theme::control::disabled;
use cairn_ui::theme::{TextRoleExt as _, color, layout, space, text};
use gpui_kit::component::IconName;
use gpui_kit::component::input::InputState;
use gpui_kit::prelude::*;
use gpui_kit::{
    AnyElement, App, Context, Div, ElementId, Entity, SharedString, Window, div, point, px,
    relative,
};

use super::{caption, label, section, sky, well};
use crate::copy::{self, states as words};

pub struct States {
    /// 强制显示的五个输入框，加上能实际操作的一个
    fields: [Entity<InputState>; 6],
    switch_on: bool,
    switch_off: bool,
    segment: usize,
    row: usize,
    panel: usize,
}

/// 一种样子：强制显示某个状态，或者实际操作
type Look = Option<ControlState>;

const LOOKS: [Look; 6] = [
    Some(ControlState::Normal),
    Some(ControlState::Hover),
    Some(ControlState::Pressed),
    Some(ControlState::Focused),
    Some(ControlState::Disabled),
    None,
];

fn look_name(look: Look) -> &'static str {
    look.map_or(words::LIVE, copy::state)
}

impl States {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let fields = LOOKS.map(|look| {
            cx.new(|cx| {
                let state = InputState::new(window, cx).placeholder(words::FIELD_PLACEHOLDER);
                match look {
                    Some(_) => state.default_value(words::FIELD_TEXT),
                    None => state,
                }
            })
        });
        Self {
            fields,
            switch_on: true,
            switch_off: false,
            segment: 0,
            row: 0,
            panel: 0,
        }
    }

    fn buttons(&self, cx: &mut Context<Self>) -> Div {
        let on = |set: fn(&mut Self, bool)| {
            let this = cx.entity().downgrade();
            move |checked: bool, _: &mut Window, cx: &mut App| {
                this.update(cx, |this, cx| {
                    set(this, checked);
                    cx.notify();
                })
                .ok();
            }
        };
        let (set_on, set_off) = (
            on(|this, checked| this.switch_on = checked),
            on(|this, checked| this.switch_off = checked),
        );
        let this = cx.entity().downgrade();
        let select = move |index: usize, _: &mut Window, cx: &mut App| {
            this.update(cx, |this, cx| {
                this.segment = index;
                cx.notify();
            })
            .ok();
        };

        table(cx)
            .child(row(words::BUTTON, cx, |id, look| {
                Button::new(id, words::VIEW_CHANGES)
                    .preview(look)
                    .on_click(|_, _, _| {})
            }))
            .child(row(words::PRIMARY, cx, |id, look| {
                Button::new(id, words::ACCEPT)
                    .primary()
                    .preview(look)
                    .on_click(|_, _, _| {})
            }))
            .child(row(words::ASK, cx, |id, look| {
                Button::new(id, words::APPROVE)
                    .ask()
                    .keys(["Enter"])
                    .preview(look)
                    .on_click(|_, _, _| {})
            }))
            .child(row(words::SMALL, cx, |id, look| {
                Button::new(id, words::ADD)
                    .small()
                    .icon(IconName::Plus)
                    .preview(look)
                    .on_click(|_, _, _| {})
            }))
            .child(row(words::KEYCAP, cx, |id, look| {
                Button::new(id, words::NEW_SESSION)
                    .keys(["Ctrl", "N"])
                    .preview(look)
                    .on_click(|_, _, _| {})
            }))
            .child(row(words::SWITCH_ON, cx, |id, look| {
                Switch::new(id, words::SWITCH_ON)
                    .checked(look.is_some() || self.switch_on)
                    .preview(look)
                    .on_change(set_on.clone())
            }))
            .child(row(words::SWITCH_OFF, cx, |id, look| {
                Switch::new(id, words::SWITCH_OFF)
                    .checked(look.is_none() && self.switch_off)
                    .preview(look)
                    .on_change(set_off.clone())
            }))
            .child(row(words::SEGMENTED, cx, |id, look| {
                Segmented::new(id, words::SEGMENTED, words::MODES)
                    .selected(if look.is_some() { 0 } else { self.segment })
                    .preview(look)
                    .on_select(select.clone())
            }))
    }

    /// 标题栏里的胶囊
    fn title_bar(&self, cx: &App) -> Div {
        let statuses = Status::ALL.into_iter().zip(words::STATUS_NAMES);
        let capsules = table(cx)
            .child(row(words::CAPSULE, cx, |id, look| {
                Capsule::new(id, words::REVIEW)
                    .count(3)
                    .preview(look)
                    .on_click(|_, _, _| {})
            }))
            .child(row(words::ICON_CAPSULE, cx, |id, look| {
                Capsule::icon_only(id, IconName::Settings, words::SETTINGS)
                    .preview(look)
                    .on_click(|_, _, _| {})
            }));
        let rest = div()
            .flex()
            .flex_col()
            .gap(space::MD)
            .pt(space::MD)
            .child(line(
                words::STATUS,
                statuses
                    .map(|(status, (name, count))| {
                        let capsule = StatusCapsule::new(("status", status as usize), status, name);
                        match count {
                            Some(count) => capsule.count(count).into_any_element(),
                            None => capsule.into_any_element(),
                        }
                    })
                    .collect(),
                cx,
            ))
            .child(line(
                words::TITLE_CAPSULE,
                vec![
                    Capsule::new("sample-brand", copy::BRAND)
                        .title()
                        .leading(Logo::new("sample-logo", layout::TITLE_BAR_LOGO))
                        .into_any_element(),
                    Capsule::new("sample-title", words::SESSION)
                        .title()
                        .subtitle(words::PROJECT)
                        .into_any_element(),
                ],
                cx,
            ));
        sky(point(px(NAME_WIDTH), px(44.)), cx)
            .p(space::XL)
            .child(capsules.relative())
            .child(rest.relative())
    }

    fn rows(&self, cx: &mut Context<Self>) -> Div {
        let select = |index: usize| {
            cx.listener(move |this, _, _, cx| {
                this.row = index;
                cx.notify();
            })
        };
        // 实际操作的一格放两行，点哪一行，哪一行就变成当前行
        let list = |index: usize, id: ElementId, look: Look, current: bool| {
            let (title, subtitle, mark) = if index == 0 {
                (words::ROW_TITLE, words::ROW_SUBTITLE, Mark::Work)
            } else {
                (words::ASK_TITLE, words::ASK_SUBTITLE, Mark::Ask)
            };
            ListRow::new(id, title, subtitle)
                .time(words::ROW_TIME)
                .mark(mark)
                .current(current)
                .preview(look)
        };
        div()
            .flex()
            .flex_col()
            .gap(space::XL)
            .child(grid(words::LIST_ROW, cx, |id, look| {
                list(0, id, look, look.is_none() && self.row == 0)
                    .on_click(select(0))
                    .into_any_element()
            }))
            .child(grid(words::CURRENT_ROW, cx, |id, look| {
                list(1, id, look, look.is_some() || self.row == 1)
                    .on_click(select(1))
                    .into_any_element()
            }))
            .child(grid(words::STEP_ROW, cx, |id, look| {
                StepRow::new(id, StepStatus::Done, words::READ, words::READ_TARGET)
                    .icon(IconName::File)
                    .meta(words::READ_TIME)
                    .last()
                    .preview(look)
                    .on_click(|_, _, _| {})
                    .into_any_element()
            }))
    }

    fn inputs(&self, cx: &mut Context<Self>) -> Div {
        let select = cx.listener(|this, _, _, cx| {
            this.panel = 1 - this.panel;
            cx.notify();
        });
        let select = std::rc::Rc::new(select);
        div()
            .flex()
            .flex_col()
            .gap(space::XL)
            .child(grid(words::FIELD, cx, |id, look| {
                let index = LOOKS.iter().position(|item| *item == look).unwrap_or(5);
                TextField::new(id, &self.fields[index], words::FIELD)
                    .preview(look)
                    .into_any_element()
            }))
            .child(grid(words::PANEL, cx, |id, look| {
                let select = select.clone();
                // 里面的文字自己指定了颜色，禁用时要跟着换
                let off = look == Some(ControlState::Disabled);
                let dim = |text: Div| text.when(off, |this| this.text_color(disabled::TEXT));
                Panel::new(id)
                    .inset(space::LG)
                    .preview(look)
                    .w_full()
                    .on_click(move |event, window, cx| select(event, window, cx))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .py(space::MD)
                            .child(dim(label(words::PANEL_TITLE, cx)))
                            .child(dim(caption(words::PANEL_BODY, cx))),
                    )
                    .into_any_element()
            }))
    }

    fn read_only(&self, cx: &App) -> Div {
        let tags = TagKind::ALL.into_iter().zip(words::TAG_NAMES);
        let nodes = StepStatus::ALL.into_iter().zip(words::NODE_NAMES);
        div()
            .flex()
            .flex_col()
            .gap(space::MD)
            .child(line(
                words::TAGS,
                tags.map(|(kind, name)| Tag::new(kind, name).into_any_element())
                    .collect(),
                cx,
            ))
            .child(line(
                words::KEYCAP,
                vec![
                    Keycaps::new(["Esc"]).into_any_element(),
                    Keycaps::new(["Ctrl", "Shift", "P"]).into_any_element(),
                    Keycaps::new(["Alt", "1"])
                        .color(color::TEXT_2)
                        .into_any_element(),
                ],
                cx,
            ))
            .child(line(
                words::NODES,
                nodes
                    .map(|(status, name)| {
                        div()
                            .flex()
                            .items_center()
                            .gap(space::SM)
                            .child(StepNode::new(("node", status as usize), status).frozen())
                            .child(div().text_color(color::TEXT_2).child(name))
                            .into_any_element()
                    })
                    .collect(),
                cx,
            ))
    }
}

const NAME_WIDTH: f32 = 108.;

fn row_name(name: &'static str, cx: &App) -> Div {
    div()
        .flex_none()
        .w(px(NAME_WIDTH))
        .text_role(text::UI, cx)
        .text_color(color::TEXT_2)
        .child(name)
}

/// 一行里并排放几个
fn line(name: &'static str, items: Vec<AnyElement>, cx: &App) -> Div {
    let items = div()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(space::XL)
        .children(items);
    div()
        .flex()
        .items_center()
        .min_h(px(36.))
        .child(row_name(name, cx))
        .child(items)
}

/// 小组件用表格：一行一个组件，一列一种状态
fn table(cx: &App) -> Div {
    let head = LOOKS.map(|look| cell(look).child(caption(look_name(look), cx)));
    div().flex().flex_col().child(
        div()
            .flex()
            .pb(space::SM)
            .border_b_1()
            .border_color(color::LINE)
            .child(row_name("", cx))
            .children(head),
    )
}

/// 最后一列是实际操作，用一条竖线和前面隔开
fn cell(look: Look) -> Div {
    div()
        .flex()
        .flex_1()
        .min_w_0()
        .items_center()
        .when(look.is_none(), |this| {
            this.pl(space::XL).border_l_1().border_color(color::LINE)
        })
}

fn row<E: IntoElement>(name: &'static str, cx: &App, build: impl Fn(ElementId, Look) -> E) -> Div {
    let cells = LOOKS.iter().enumerate().map(|(index, look)| {
        let id = ElementId::from((SharedString::from(name), index));
        cell(*look).h(px(52.)).child(build(id, *look))
    });
    div()
        .flex()
        .items_center()
        .child(row_name(name, cx))
        .children(cells)
}

/// 宽的组件一行放三个，状态写在上面
fn grid(name: &'static str, cx: &App, build: impl Fn(ElementId, Look) -> AnyElement) -> Div {
    let cells = LOOKS.iter().enumerate().map(|(index, look)| {
        let id = ElementId::from((SharedString::from(name), index));
        let live = look.is_none();
        let title = caption(look_name(*look), cx);
        div()
            .flex()
            .flex_col()
            .gap(space::SM)
            .flex_basis(relative(0.31))
            .flex_1()
            .min_w_0()
            .child(title.when(live, |this| this.text_color(color::WORK)))
            .child(build(id, *look))
    });
    let mut cells = cells.collect::<Vec<_>>();
    let second = cells.split_off(3);
    let line = |cells: Vec<Div>| div().flex().gap(space::XL).children(cells);
    div()
        .flex()
        .flex_col()
        .gap(space::MD)
        .child(label(name, cx))
        .child(
            well()
                .flex()
                .flex_col()
                .gap(space::LG)
                .p(space::LG)
                .child(line(cells))
                .child(line(second)),
        )
}

impl Render for States {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .gap(px(40.))
            .child(section(words::BUTTONS.0, words::BUTTONS.1, cx).child(self.buttons(cx)))
            .child(section(words::TITLE_BAR.0, words::TITLE_BAR.1, cx).child(self.title_bar(cx)))
            .child(section(words::ROWS.0, words::ROWS.1, cx).child(self.rows(cx)))
            .child(section(words::INPUTS.0, words::INPUTS.1, cx).child(self.inputs(cx)))
            .child(section(words::READ_ONLY.0, words::READ_ONLY.1, cx).child(self.read_only(cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_every_state_and_the_live_one() {
        for state in ControlState::ALL {
            assert!(LOOKS.contains(&Some(state)));
        }
        assert_eq!(LOOKS.len(), ControlState::ALL.len() + 1);
        assert_eq!(LOOKS.last(), Some(&None));
    }
}
