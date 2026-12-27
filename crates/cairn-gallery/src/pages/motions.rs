//! 每个动作一张卡片，点一下重播一次。播完停在最后的样子，不循环。

use std::time::Duration;

use cairn_ui::components::{
    Button, ControlState, Logo, RollingNumber, Segmented, Status, StatusCapsule, StepNode, StepRow,
    StepStatus, Sweep, Switch,
};
use cairn_ui::theme::{TextRoleExt as _, color, layout, radius, space, text};
use gpui_kit::component::IconName;
use gpui_kit::prelude::*;
use gpui_kit::{Context, Div, IntoElement, Pixels, Task, Window, div, px};

use super::{caption, label, well};
use crate::copy::{motions as words, states};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Demo {
    Step,
    Failure,
    Accept,
    Number,
    Status,
    Toggle,
    Feedback,
}

/// 等多久，再把画面改成什么样
type Beat = (u64, fn(&mut Motions));

impl Demo {
    const ALL: [Self; 7] = [
        Self::Step,
        Self::Failure,
        Self::Accept,
        Self::Number,
        Self::Status,
        Self::Toggle,
        Self::Feedback,
    ];

    fn words(self) -> (&'static str, &'static str) {
        match self {
            Self::Step => words::STEP,
            Self::Failure => words::FAILURE,
            Self::Accept => words::SWEEP,
            Self::Number => words::NUMBER,
            Self::Status => words::STATUS,
            Self::Toggle => words::TOGGLE,
            Self::Feedback => words::FEEDBACK,
        }
    }

    fn script(self) -> &'static [Beat] {
        match self {
            Self::Step => &[
                (0, |this| this.step = StepStatus::Running),
                (1300, |this| this.step = StepStatus::Done),
            ],
            Self::Failure => &[
                (0, |this| this.failure = StepStatus::Running),
                (1300, |this| this.failure = StepStatus::Failed),
            ],
            Self::Accept => &[(0, |this| this.accepted += 1)],
            Self::Number => &[(0, |this| this.number = (this.number + 1) % NUMBERS.len())],
            Self::Status => &[
                (0, |this| this.status = Status::Work),
                (900, |this| this.status = Status::Ask),
                (900, |this| this.status = Status::Done),
            ],
            Self::Toggle => &[(0, |this| this.toggled = !this.toggled)],
            Self::Feedback => &[
                (0, |this| this.feedback = ControlState::Hover),
                (600, |this| this.feedback = ControlState::Pressed),
                (300, |this| this.feedback = ControlState::Hover),
                (400, |this| this.feedback = ControlState::Normal),
            ],
        }
    }
}

/// 位数有多有少，能看到最高位展开和收起
const NUMBERS: [(u32, u32); 3] = [(86, 128), (7, 9), (342, 57)];

pub struct Motions {
    step: StepStatus,
    failure: StepStatus,
    accepted: usize,
    number: usize,
    status: Status,
    toggled: bool,
    feedback: ControlState,
    /// 每个动作一个任务，重播时换掉旧的
    playing: [Option<Task<()>>; Demo::ALL.len()],
}

impl Motions {
    pub fn new() -> Self {
        Self {
            step: StepStatus::Done,
            failure: StepStatus::Failed,
            accepted: 0,
            number: 0,
            status: Status::Done,
            toggled: true,
            feedback: ControlState::Normal,
            playing: Default::default(),
        }
    }

    /// 步骤停在运行中，弧线一直转
    pub fn keep_running(&mut self, cx: &mut Context<Self>) {
        self.playing = Default::default();
        self.step = StepStatus::Running;
        cx.notify();
    }

    fn play(&mut self, demo: Demo, cx: &mut Context<Self>) {
        if cx.reduce_motion() {
            self.playing[demo as usize] = None;
            for (_, change) in demo.script() {
                change(self);
            }
            cx.notify();
            return;
        }
        self.playing[demo as usize] = Some(cx.spawn(async move |this, cx| {
            for (wait, change) in demo.script() {
                let wait = Duration::from_millis(*wait);
                cx.background_executor().timer(wait).await;
                let changed = this.update(cx, |this, cx| {
                    change(this);
                    cx.notify();
                });
                if changed.is_err() {
                    return;
                }
            }
        }));
    }

    fn card(&self, demo: Demo, cx: &mut Context<Self>) -> Div {
        let (title, note) = demo.words();
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_w_0()
            .gap(space::MD)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(space::LG)
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .flex_1()
                            .min_w_0()
                            .child(label(title, cx))
                            .child(caption(note, cx)),
                    )
                    .child(
                        Button::new(("replay", demo as usize), words::REPLAY)
                            .small()
                            .icon(IconName::RotateCw)
                            .on_click(cx.listener(move |this, _, _, cx| this.play(demo, cx))),
                    ),
            )
            .child(self.stage(demo, cx))
    }

    fn stage(&self, demo: Demo, cx: &mut Context<Self>) -> Div {
        let stage = well()
            .flex()
            .items_center()
            .h(STAGE_HEIGHT)
            .px(px(28.))
            .gap(px(28.))
            .overflow_hidden();
        match demo {
            Demo::Step => stage
                .child(StepNode::new("large-step", self.step).size(NODE_SIZE))
                .child(
                    div().flex_1().min_w_0().child(
                        StepRow::new("step", self.step, words::RUN, words::RUN_TARGET)
                            .icon(IconName::SquareTerminal)
                            .meta(words::RUN_TIME)
                            .last(),
                    ),
                ),
            Demo::Failure => stage
                .child(StepNode::new("large-failure", self.failure).size(NODE_SIZE))
                .child(
                    div().flex_1().min_w_0().child(
                        StepRow::new("failure", self.failure, words::EDIT, words::EDIT_TARGET)
                            .icon(IconName::File)
                            .meta(words::EDIT_FAILED)
                            .last(),
                    ),
                ),
            Demo::Accept => stage.child(self.diff(cx)),
            Demo::Number => {
                let (added, total) = NUMBERS[self.number];
                stage
                    .justify_center()
                    .child(
                        RollingNumber::new("total", total)
                            .role(text::BIG_NUMBER)
                            .color(color::WORK)
                            .finale(),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(space::UNIT)
                            .text_color(color::ADDED_TEXT)
                            .child("+")
                            .child(
                                RollingNumber::new("added", added)
                                    .role(text::CODE)
                                    .color(color::ADDED_TEXT),
                            )
                            .child(div().text_color(color::TEXT_2).child(words::LINES)),
                    )
            }
            Demo::Status => {
                let index = Status::ALL.iter().position(|item| *item == self.status);
                let (name, count) = states::STATUS_NAMES[index.unwrap_or_default()];
                stage
                    .justify_center()
                    .child(
                        Logo::new("status-logo", layout::NEW_SESSION_LOGO * 0.75)
                            .ask(self.status == Status::Ask),
                    )
                    .child(
                        StatusCapsule::new("status", self.status, name)
                            .count(count.unwrap_or_default()),
                    )
            }
            Demo::Toggle => {
                let this = cx.entity().downgrade();
                let select = this.clone();
                stage
                    .justify_center()
                    .child(
                        Switch::new("toggle", words::TOGGLE.0)
                            .checked(self.toggled)
                            .on_change(move |toggled, _, cx| {
                                set_toggled(&this, toggled, cx);
                            }),
                    )
                    .child(
                        Segmented::new("segments", words::TOGGLE.0, states::MODES)
                            .selected(usize::from(self.toggled))
                            .on_select(move |index, _, cx| {
                                set_toggled(&select, index == 1, cx);
                            }),
                    )
            }
            Demo::Feedback => {
                let state = self.feedback;
                stage
                    .justify_center()
                    .gap(space::LG)
                    .child(Button::new("normal", states::VIEW_CHANGES).preview(state))
                    .child(
                        Button::new("primary", states::ACCEPT)
                            .primary()
                            .preview(state),
                    )
                    .child(Button::new("ask", states::APPROVE).ask().preview(state))
            }
        }
    }

    fn diff(&self, cx: &Context<Self>) -> Div {
        let lines = words::DIFF.map(|(added, line)| {
            let (sign, text_color, fill) = if added {
                ("+", color::ADDED_TEXT, color::ADDED_BG)
            } else {
                ("−", color::REMOVED_TEXT, color::REMOVED_BG)
            };
            div()
                .flex()
                .items_center()
                .h(layout::CODE_ROW_HEIGHT)
                .px(space::MD)
                .gap(space::MD)
                .bg(fill)
                .child(div().flex_none().text_color(text_color).child(sign))
                .child(line)
        });
        div()
            .relative()
            .flex_1()
            .py(space::SM)
            .rounded(radius::CONTROL)
            .overflow_hidden()
            .text_role(text::CODE, cx)
            .children(lines)
            .child(Sweep::accept("accept", self.accepted))
    }
}

const STAGE_HEIGHT: Pixels = px(108.);
const NODE_SIZE: Pixels = px(48.);

fn set_toggled(this: &gpui_kit::WeakEntity<Motions>, toggled: bool, cx: &mut gpui_kit::App) {
    this.update(cx, |this, cx| {
        this.toggled = toggled;
        cx.notify();
    })
    .ok();
}

impl Render for Motions {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let row = || div().flex().gap(space::XL * 1.5);
        div()
            .flex()
            .flex_col()
            .gap(px(24.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(space::XL)
                    .child(caption(words::HINT, cx))
                    .child(
                        Button::new("replay-all", words::REPLAY_ALL)
                            .primary()
                            .icon(IconName::Play)
                            .on_click(cx.listener(|this, _, _, cx| {
                                for demo in Demo::ALL {
                                    this.play(demo, cx);
                                }
                            })),
                    ),
            )
            .child(
                row()
                    .child(self.card(Demo::Step, cx))
                    .child(self.card(Demo::Failure, cx)),
            )
            .child(row().child(self.card(Demo::Accept, cx)))
            .child(
                row()
                    .child(self.card(Demo::Number, cx))
                    .child(self.card(Demo::Status, cx)),
            )
            .child(
                row()
                    .child(self.card(Demo::Toggle, cx))
                    .child(self.card(Demo::Feedback, cx)),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 播完要停在最终状态，不能停在运行中或者按下
    #[test]
    fn every_script_ends_at_rest() {
        let mut motions = Motions::new();
        for demo in Demo::ALL {
            for (_, change) in demo.script() {
                change(&mut motions);
            }
        }
        assert_eq!(motions.step, StepStatus::Done);
        assert_eq!(motions.failure, StepStatus::Failed);
        assert_eq!(motions.status, Status::Done);
        assert_eq!(motions.feedback, ControlState::Normal);
        assert_eq!(motions.accepted, 1);
    }

    #[test]
    fn demos_index_their_own_task() {
        for (index, demo) in Demo::ALL.into_iter().enumerate() {
            assert_eq!(demo as usize, index);
        }
    }
}
