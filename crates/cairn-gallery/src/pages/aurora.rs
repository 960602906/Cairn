//! 极光页：上面让出一大片天空，下面是控制台。换状态、推进一步、切换画面、换档位，
//! 旁边是实测的帧间隔和漏刷新。
//!
//! 读数只在极光动着的时候每 250 毫秒看一眼，停了就不看，所以这一页静置时也不重画。

use std::time::Duration;

use cairn_ui::aurora::{
    self, Aurora, Clock, Readings, Rung, Scene, TierSetting, rung, set_tier_setting, tier_setting,
};
use cairn_ui::components::{
    Button, Logo, Panel, PanelKind, Segmented, Status, StatusCapsule, Switch,
};
use cairn_ui::theme::aurora::{AuroraState, Tier};
use cairn_ui::theme::{TextRoleExt as _, color, layout, space, text};
use gpui_kit::component::IconName;
use gpui_kit::prelude::*;
use gpui_kit::{
    AsyncApp, Context, Div, Entity, IntoElement, Render, SharedString, Task, WeakEntity, Window,
    div, px,
};

use super::{caption, label};
use crate::copy::aurora as words;
use crate::logger;

/// 页面打开时极光的样子；其他几页也用它当背景
pub const START: Scene = Scene {
    state: AuroraState::Work,
    step: 0,
    view: 0,
};

const SETTINGS: [TierSetting; 4] = [
    TierSetting::Auto,
    TierSetting::Fixed(Tier::Full),
    TierSetting::Fixed(Tier::Lite),
    TierSetting::Fixed(Tier::Static),
];

pub struct AuroraPage {
    aurora: WeakEntity<Aurora>,
    scene: Scene,
    /// 内容换到了哪个画面。比 `scene.view` 晚一点，等光幕盖住才换
    view: usize,
    /// 模拟显卡吃紧时，多画多少层看不见的整页贴图
    load: usize,
    following: Option<Task<()>>,
    swapping: Option<Task<()>>,
    playing: Option<Task<()>>,
}

impl AuroraPage {
    pub fn new() -> Self {
        Self {
            aurora: WeakEntity::new_invalid(),
            scene: START,
            view: START.view,
            load: 0,
            following: None,
            swapping: None,
            playing: None,
        }
    }

    pub fn attach(&mut self, aurora: &Entity<Aurora>, cx: &mut Context<Self>) {
        self.aurora = aurora.downgrade();
        self.scene = aurora.read(cx).scene();
        aurora.update(cx, |aurora, _| aurora.watch(true));
    }

    pub fn scene(&self) -> Scene {
        self.scene
    }

    /// 告诉极光现在的状况；换了画面时，等光幕盖住再换内容
    pub fn set(&mut self, scene: Scene, cx: &mut Context<Self>) {
        let set = |aurora: &mut Aurora, cx: &mut Context<Aurora>| {
            // 读数从每一段动画的开头算起，中途再操作就接着数
            if !aurora.is_moving(cx) {
                aurora.reset_readings();
            }
            aurora.set(scene, cx)
        };
        let Ok(wait) = self.aurora.update(cx, set) else {
            return;
        };
        self.scene = scene;
        if wait.is_zero() {
            self.view = scene.view;
        } else {
            self.swapping = Some(cx.spawn(async move |this, cx| {
                cx.background_executor().timer(wait).await;
                this.update(cx, |this, cx| {
                    this.view = scene.view;
                    cx.notify();
                })
                .ok();
            }));
        }
        self.follow(cx);
        cx.notify();
    }

    /// 极光动着的时候看读数，停了再看最后一眼
    fn follow(&mut self, cx: &mut Context<Self>) {
        self.following = Some(cx.spawn(async move |this, cx| {
            loop {
                let pause = cx.background_executor().timer(Duration::from_millis(250));
                pause.await;
                let moving = this.update(cx, |this, cx| {
                    cx.notify();
                    let aurora = this.aurora.upgrade();
                    aurora.is_some_and(|aurora| aurora.read(cx).is_moving(cx))
                });
                if !moving.unwrap_or(false) {
                    return;
                }
            }
        }));
    }

    fn next_step(&mut self, cx: &mut Context<Self>) {
        self.set(
            Scene {
                step: self.scene.step + 1,
                ..self.scene
            },
            cx,
        );
    }

    fn next_view(&mut self, cx: &mut Context<Self>) {
        self.set(
            Scene {
                view: self.scene.view + 1,
                ..self.scene
            },
            cx,
        );
    }

    /// 五种状态各停一会儿，走一圈
    fn tour(&mut self, cx: &mut Context<Self>) {
        self.stop_load();
        self.playing = Some(cx.spawn(async move |this, cx| {
            for state in words::TOUR {
                let changed = this.update(cx, |this, cx| {
                    let step = this.scene.step + 1;
                    this.set(
                        Scene {
                            state,
                            step,
                            ..this.scene
                        },
                        cx,
                    );
                });
                if changed.is_err() {
                    return;
                }
                cx.background_executor().timer(TOUR_STOP).await;
            }
        }));
    }

    /// 实测前用它把显卡叫醒，不改档位，也不自动换状态
    pub fn set_load(&mut self, layers: usize, cx: &mut Context<Self>) {
        self.load = layers;
        cx.notify();
    }

    fn is_loaded(&self) -> bool {
        self.load > 0
    }

    fn stop_load(&mut self) {
        self.load = 0;
        self.playing = None;
    }

    /// 打开后：改成自动档，不停地换状态，同时一层层加码，直到显卡真的画不动；
    /// 降到静态档就停手
    pub fn simulate_load(&mut self, on: bool, cx: &mut Context<Self>) {
        self.stop_load();
        cx.notify();
        if !on {
            return;
        }
        set_tier_setting(TierSetting::Auto, cx);
        self.load = LOAD_STEP;
        self.playing = Some(cx.spawn(async move |this, cx| Self::push(this, cx).await));
    }

    async fn push(this: WeakEntity<Self>, cx: &mut AsyncApp) {
        let mut before = Readings::default();
        loop {
            let more = this.update(cx, |this, cx| {
                if rung(cx) == Rung::Static || tier_setting(cx) != TierSetting::Auto {
                    this.stop_load();
                    cx.notify();
                    return false;
                }
                let now = this.readings(cx);
                let missed = now.missed.saturating_sub(before.missed);
                let refreshes = now.refreshes.saturating_sub(before.refreshes).max(1);
                before = now;
                // 漏两成就够了，再加只会让整台电脑跟着卡
                if missed * 5 < refreshes && this.load < LOAD_LIMIT {
                    this.load += LOAD_STEP;
                }
                let state = match this.scene.state {
                    AuroraState::Work => AuroraState::Ask,
                    _ => AuroraState::Work,
                };
                let step = this.scene.step + 1;
                this.set(
                    Scene {
                        state,
                        step,
                        ..this.scene
                    },
                    cx,
                );
                true
            });
            if !more.unwrap_or(false) {
                return;
            }
            // 比换色短一点，中间不停，好让它连着数
            let pause = cx.background_executor().timer(Duration::from_millis(1000));
            pause.await;
        }
    }

    fn readings(&self, cx: &Context<Self>) -> Readings {
        let aurora = self.aurora.upgrade();
        aurora.map_or_else(Readings::default, |aurora| aurora.read(cx).readings())
    }

    /// 让出来的天空：左上角是当前状态，切换画面时中间换内容
    fn sky(&self, cx: &mut Context<Self>) -> Div {
        let status = match self.scene.state {
            AuroraState::Idle | AuroraState::NewSession => Status::Idle,
            AuroraState::Work => Status::Work,
            AuroraState::Ask => Status::Ask,
            AuroraState::Done => Status::Done,
        };
        let capsule = StatusCapsule::new("status", status, words::state(self.scene.state).0)
            .count(words::steps(self.scene.step));
        div()
            .relative()
            .flex_1()
            .min_h_0()
            .child(div().absolute().top_0().left_0().child(capsule))
            .when(self.view % 2 == 1, |sky| sky.child(new_session(cx)))
    }

    fn state_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let states = AuroraState::ALL;
        let selected = states.iter().position(|state| *state == self.scene.state);
        let this = cx.entity().downgrade();
        deck("aurora-state", words::STATE, cx)
            .flex_1()
            .child(
                Segmented::new("state", words::STATE, states.map(|s| words::state(s).0))
                    .selected(selected.unwrap_or_default())
                    .on_select(move |index, _, cx| {
                        this.update(cx, |this, cx| {
                            this.stop_load();
                            let state = AuroraState::ALL[index];
                            this.set(
                                Scene {
                                    state,
                                    ..this.scene
                                },
                                cx,
                            );
                        })
                        .ok();
                    }),
            )
            .child(note(words::state(self.scene.state).1, cx))
            .child(
                div()
                    .flex()
                    .gap(space::SM)
                    .child(
                        Button::new("tour", words::TOUR_BUTTON)
                            .primary()
                            .small()
                            .icon(IconName::Play)
                            .on_click(cx.listener(|this, _, _, cx| this.tour(cx))),
                    )
                    .child(
                        Button::new("step", words::STEP)
                            .small()
                            .on_click(cx.listener(|this, _, _, cx| this.next_step(cx))),
                    )
                    .child(
                        Button::new("view", words::VIEW)
                            .small()
                            .on_click(cx.listener(|this, _, _, cx| this.next_view(cx))),
                    ),
            )
    }

    fn readings_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let readings = self.readings(cx);
        let interval = readings.interval().map(|time| time.as_secs_f32() * 1000.);
        let number = |value: String, unit: String, name: &'static str| {
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .child(
                    div()
                        .text_role(text::SETTINGS_TITLE, cx)
                        .text_color(color::TEXT)
                        .child(value),
                )
                .child(note(unit, cx).text_color(color::TEXT_2))
                .child(note(name, cx))
        };
        let clock = readings.clock;
        deck("aurora-readings", words::READINGS, cx)
            .flex_1()
            .child(
                div()
                    .flex()
                    .w_full()
                    .gap(space::LG)
                    .child(number(
                        words::interval(interval),
                        words::gpu(readings.gpu().map(|time| time.as_secs_f32() * 1000.)),
                        words::INTERVAL,
                    ))
                    .child(number(
                        readings.missed.to_string(),
                        words::share(readings.refreshes, readings.missed_share()),
                        words::MISSED,
                    ))
                    .child(number(
                        words::clock(clock.map(|clock| clock.mhz)),
                        words::clock_max(clock.map(|clock| clock.max)),
                        words::CLOCK,
                    )),
            )
            .child(note(
                if clock.is_none_or(Clock::is_awake) {
                    words::READINGS_NOTE
                } else {
                    words::ASLEEP_NOTE
                },
                cx,
            ))
    }

    fn tier_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let setting = tier_setting(cx);
        let selected = SETTINGS.iter().position(|item| *item == setting);
        let this = cx.entity().downgrade();
        let current = match setting {
            TierSetting::Auto => words::rung(rung(cx)),
            TierSetting::Fixed(tier) => words::tier(tier),
        };
        deck("aurora-tier", words::TIER, cx)
            .flex_1()
            .child(
                Segmented::new("tier", words::TIER, words::TIERS)
                    .selected(selected.unwrap_or_default())
                    .on_select(move |index, _, cx| {
                        set_tier_setting(SETTINGS[index], cx);
                        this.update(cx, |this, cx| {
                            this.stop_load();
                            // 从静态换回来时，贴图会渐渐亮起，读数跟着看
                            this.follow(cx);
                            cx.notify();
                        })
                        .ok();
                    }),
            )
            .child(note(current, cx))
    }

    fn load_panel(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let this = cx.entity().downgrade();
        let lines = logger::recent(LOG_LINES);
        let log = if lines.is_empty() {
            vec![note(words::LOG_EMPTY, cx)]
        } else {
            let lines = lines.into_iter();
            lines
                .map(|line| note(line, cx).text_color(color::TEXT_2).truncate())
                .collect()
        };
        deck("aurora-load", words::LOAD, cx)
            .flex_1()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(space::MD)
                    .child(
                        Switch::new("load", words::LOAD)
                            .checked(self.is_loaded())
                            .on_change(move |on, _, cx| {
                                this.update(cx, |this, cx| this.simulate_load(on, cx)).ok();
                            }),
                    )
                    .child(note(words::load(self.load), cx)),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .w_full()
                    .min_w_0()
                    // 先把位置留够，日志一条条出现时上面的天空不会跟着缩
                    .min_h(text::CAPTION.line_height * LOG_LINES as f32)
                    .children(log),
            )
    }

    /// 压在显卡上的重量：几乎全透明的整页贴图，看不见，但每一层都要画
    fn weight(&self, cx: &Context<Self>) -> Div {
        let layers = (0..self.load).map(|_| {
            let sky = aurora::still(AuroraState::Work, cx);
            sky.opacity(LOAD_OPACITY)
        });
        div().absolute().inset_0().children(layers)
    }
}

/// 一次从完整降到静态正好三条
const LOG_LINES: usize = 3;
/// 依次演示时每种状态停多久
const TOUR_STOP: Duration = Duration::from_millis(2600);
/// 每次加多少层，最多多少层
const LOAD_STEP: usize = 24;
const LOAD_LIMIT: usize = 960;
/// 淡到不足一级灰度，叠多少层都看不出来
const LOAD_OPACITY: f32 = 0.001;

/// 控制台的一块：标题在上，内容往下排
fn deck(id: &'static str, title: &'static str, cx: &gpui_kit::App) -> Deck {
    Deck {
        id,
        body: div()
            .flex()
            .flex_col()
            .items_start()
            .gap(space::MD)
            .px(space::LG)
            .py(space::LG)
            .child(label(title, cx)),
    }
}

#[derive(IntoElement)]
struct Deck {
    id: &'static str,
    body: Div,
}

impl Styled for Deck {
    fn style(&mut self) -> &mut gpui_kit::StyleRefinement {
        self.body.style()
    }
}

impl ParentElement for Deck {
    fn extend(&mut self, elements: impl IntoIterator<Item = gpui_kit::AnyElement>) {
        self.body.extend(elements);
    }
}

impl RenderOnce for Deck {
    fn render(self, _: &mut Window, _: &mut gpui_kit::App) -> impl IntoElement {
        Panel::new(self.id)
            .kind(PanelKind::Side)
            .flex_1()
            .min_w_0()
            .child(self.body)
    }
}

/// 两侧栏那种更透的面板上，次要文字要用更亮的一档
fn note(content: impl Into<SharedString>, cx: &gpui_kit::App) -> Div {
    caption(content, cx).text_color(color::TEXT_3_SIDE)
}

/// 另一个画面：居中的一张输入卡片，logo 压在上沿
fn new_session(cx: &gpui_kit::App) -> Div {
    let card = Panel::new("new-session").w(px(560.)).child(
        div()
            .flex()
            .flex_col()
            .items_center()
            .gap(space::SM)
            .px(space::XL)
            .pt(layout::NEW_SESSION_LOGO / 2. + space::MD)
            .pb(space::XL)
            .child(
                div()
                    .text_role(text::SETTINGS_TITLE, cx)
                    .text_color(color::TEXT)
                    .child(words::NEW_SESSION),
            )
            .child(caption(words::NEW_SESSION_NOTE, cx)),
    );
    div()
        .absolute()
        .inset_0()
        .flex()
        .items_center()
        .justify_center()
        .child(
            div().relative().child(card).child(
                div()
                    .absolute()
                    .left_0()
                    .right_0()
                    .top(-layout::NEW_SESSION_LOGO / 2.)
                    .flex()
                    .justify_center()
                    .child(Logo::new("new-session-logo", layout::NEW_SESSION_LOGO)),
            ),
        )
}

impl Render for AuroraPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let row = || div().flex().gap(layout::COLUMN_GAP);
        div()
            .relative()
            .flex()
            .flex_col()
            .size_full()
            .gap(layout::COLUMN_GAP)
            .child(self.weight(cx))
            .child(self.sky(cx))
            .child(
                row()
                    .child(self.state_panel(cx))
                    .child(self.readings_panel(cx)),
            )
            .child(row().child(self.tier_panel(cx)).child(self.load_panel(cx)))
    }
}
