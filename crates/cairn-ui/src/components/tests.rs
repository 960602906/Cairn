//! 在不显示出来的窗口里真的点击、按键，检查组件的反应，以及动作播完之后不再要新的一帧。

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use gpui_kit::component::input::InputState;
use gpui_kit::prelude::*;
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{
    AnyWindowHandle, App, Context, Entity, Focusable as _, ScrollHandle, TestAppContext, Window,
    WindowOptions, div, px,
};

use super::*;
use crate::theme::{self, ReduceMotion, set_reduce_motion_setting};

/// 各种组件排在一起，操作了哪个就记下它的名字
struct Board {
    log: Rc<RefCell<Vec<String>>>,
    field: Entity<InputState>,
    scroll: ScrollHandle,
    disabled: bool,
    preview: Option<ControlState>,
    step: StepStatus,
    number: u32,
    accepted: usize,
    on: bool,
    segment: usize,
    status: Status,
}

impl Render for Board {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let log = |name: &'static str| {
            let log = self.log.clone();
            move |detail: String| log.borrow_mut().push(format!("{name}{detail}"))
        };
        let clicked = |name: &'static str| {
            let log = log(name);
            move |_: &gpui_kit::ClickEvent, _: &mut Window, _: &mut App| log(String::new())
        };
        let (switched, selected) = (log("switch "), log("segment "));
        let (disabled, preview) = (self.disabled, self.preview);
        let lines = (0..60).map(|line| div().h(px(20.)).child(line.to_string()));
        // 留出边距：测试里鼠标一开始停在左上角，不能碰到第一个按钮
        div()
            .p(px(20.))
            .w(px(600.))
            .flex()
            .flex_col()
            .items_start()
            .gap(px(8.))
            .child(
                Button::new("button", "按钮")
                    .disabled(disabled)
                    .preview(preview)
                    .on_click(clicked("button")),
            )
            .child(
                Capsule::new("capsule", "胶囊")
                    .disabled(disabled)
                    .preview(preview)
                    .on_click(clicked("capsule")),
            )
            .child(
                ListRow::new("row", "标题", "说明")
                    .disabled(disabled)
                    .preview(preview)
                    .on_click(clicked("row")),
            )
            .child(
                StepRow::new("step", self.step, "运行", "cargo test")
                    .disabled(disabled)
                    .preview(preview)
                    .on_click(clicked("step")),
            )
            .child(
                Panel::new("panel")
                    .disabled(disabled)
                    .preview(preview)
                    .on_click(clicked("panel"))
                    .child("面板"),
            )
            .child(
                Switch::new("switch", "开关")
                    .checked(self.on)
                    .disabled(disabled)
                    .preview(preview)
                    .on_change(move |on, _, _| switched(on.to_string())),
            )
            .child(
                Segmented::new("segments", "分段", ["一", "二", "三"])
                    .selected(self.segment)
                    .disabled(disabled)
                    .preview(preview)
                    .on_select(move |index, _, _| selected(index.to_string())),
            )
            .child(
                TextField::new("field", &self.field, "输入")
                    .disabled(disabled)
                    .preview(preview),
            )
            .child(
                Panel::new("list")
                    .scroll(&self.scroll)
                    .disabled(disabled)
                    .preview(preview)
                    .h(px(100.))
                    .children(lines),
            )
            .child(RollingNumber::new("number", self.number))
            .child(StatusCapsule::new("status", self.status, "状态"))
            .child(Logo::new("logo", px(24.)).ask(self.status == Status::Ask))
            .child(
                div()
                    .relative()
                    .child("改动")
                    .child(Sweep::accept("accept", self.accepted)),
            )
    }
}

/// 一个滚动面板，按钮在很下面
struct Tall(ScrollHandle);

impl Render for Tall {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        Panel::new("tall")
            .scroll(&self.0)
            .w(px(300.))
            .h(px(200.))
            .child(div().h(px(900.)))
            .child(Button::new("far", "远处的按钮").on_click(|_, _, _| {}))
            .child(div().h(px(300.)))
    }
}

#[gpui_kit::test]
async fn tab_scrolls_the_focused_control_into_view(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    cx.update(theme::init);
    let opened = cx.update(|cx| {
        gpui_kit::open_window(WindowOptions::default(), cx, |_, cx| {
            cx.new(|_| Tall(ScrollHandle::new()))
        })
    });
    let (window, tall) = opened.await.unwrap();
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        // 先到面板自己，再到按钮
        window.press("tab", cx);
        window.press("tab", cx);
    })
    .unwrap();
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        let (button, view) = (window.find("far").bounds(), tall.read(cx).0.bounds());
        assert!(button.top() >= view.top() && button.bottom() <= view.bottom());
    })
    .unwrap();
}

type Log = Rc<RefCell<Vec<String>>>;

async fn open(cx: &mut TestAppContext) -> (AnyWindowHandle, Entity<Board>, Log) {
    cx.update(gpui_kit::init);
    cx.update(theme::init);
    // 不受测试所在电脑的系统设置影响
    cx.update(|cx| set_reduce_motion_setting(ReduceMotion::Off, cx));
    let log = Log::default();
    let opened = cx.update(|cx| {
        let log = log.clone();
        gpui_kit::open_window(WindowOptions::default(), cx, |window, cx| {
            cx.new(|cx| Board {
                log,
                field: cx.new(|cx| InputState::new(window, cx)),
                scroll: ScrollHandle::new(),
                disabled: false,
                preview: None,
                step: StepStatus::Pending,
                number: 12,
                accepted: 0,
                on: false,
                segment: 0,
                status: Status::Idle,
            })
        })
    });
    let (window, board) = opened.await.unwrap();
    (window, board, log)
}

const IDS: [&str; 6] = ["button", "capsule", "row", "step", "panel", "switch"];

#[gpui_kit::test]
async fn the_mouse_reaches_every_control(cx: &mut TestAppContext) {
    let (window, _, log) = open(cx).await;
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        for id in IDS {
            window.click(id, cx);
        }
    })
    .unwrap();
    let expected = ["button", "capsule", "row", "step", "panel", "switch true"];
    assert_eq!(*log.borrow(), expected);
}

#[gpui_kit::test]
async fn disabled_and_previewed_controls_do_nothing(cx: &mut TestAppContext) {
    let (window, board, log) = open(cx).await;
    let mut looks = vec![(true, None)];
    looks.extend(ControlState::ALL.map(|state| (false, Some(state))));
    for (disabled, preview) in looks {
        board.update(cx, |board, cx| {
            (board.disabled, board.preview) = (disabled, preview);
            cx.notify();
        });
        cx.update_window(window, |_, window, cx| {
            window.render_frame(cx);
            for id in IDS {
                window.click(id, cx);
            }
            for _ in 0..12 {
                window.press("tab", cx);
                let field = board.read(cx).field.focus_handle(cx);
                assert!(!field.is_focused(window), "{preview:?} 输入框拿到了焦点");
                window.press("enter", cx);
                window.press("space", cx);
            }
            window.input("x", cx);
        })
        .unwrap();
        assert!(log.borrow().is_empty(), "{preview:?} {:?}", log.borrow());
        let typed = board.read_with(cx, |board, cx| board.field.read(cx).value());
        assert_eq!(typed.as_ref(), "", "{preview:?}");
    }
}

#[gpui_kit::test]
async fn the_keyboard_alone_is_enough(cx: &mut TestAppContext) {
    let (window, board, log) = open(cx).await;
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        for id in IDS {
            window.press("tab", cx);
            for key in ["enter", "space"] {
                window.press(key, cx);
            }
            let name = log.borrow().last().cloned().unwrap_or_default();
            assert!(name.starts_with(id), "{id}: {:?}", log.borrow());
        }

        // 分段选择整组占一个 Tab 位，用方向键换
        log.borrow_mut().clear();
        window.press("tab", cx);
        window.press("right", cx);
        assert_eq!(*log.borrow(), ["segment 1"]);

        window.press("tab", cx);
        window.input("ab", cx);
        assert_eq!(board.read(cx).field.read(cx).value().as_ref(), "ab");

        // 可滚动的面板也能停下来滚
        window.press("tab", cx);
        window.press("down", cx);
        let scrolled = |cx: &App| -board.read(cx).scroll.offset().y;
        assert!(scrolled(cx) > px(0.));
        window.press("end", cx);
        window.render_frame(cx);
        assert_eq!(scrolled(cx), board.read(cx).scroll.max_offset().y);
        window.press("home", cx);
        window.render_frame(cx);
        assert_eq!(scrolled(cx), px(0.));
    })
    .unwrap();
}

/// 让所有动作同时发生
fn change_everything(board: &mut Board, step: StepStatus) {
    board.step = step;
    board.number = 3456;
    board.accepted += 1;
    board.on = !board.on;
    board.segment = (board.segment + 1) % 3;
    board.status = Status::Ask;
}

/// 画一次，返回有多少个元素在等下一帧
fn waiting(window: AnyWindowHandle, cx: &mut TestAppContext) -> usize {
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        window.simulate_next_frame(cx)
    })
    .unwrap()
}

#[gpui_kit::test]
async fn motions_stop_asking_for_frames_when_finished(cx: &mut TestAppContext) {
    let (window, board, _) = open(cx).await;
    // 第一帧之后，gpui-kit 的单选组会多要一帧来更新 Tab 位
    waiting(window, cx);
    assert_eq!(waiting(window, cx), 0, "刚打开就在动");
    for step in [StepStatus::Done, StepStatus::Failed] {
        board.update(cx, |board, cx| {
            change_everything(board, step);
            cx.notify();
        });
        assert!(waiting(window, cx) > 0, "没有播放");
        cx.executor().advance_clock(Duration::from_secs(2));
        // 时间到了还要再画一次，停在最终状态
        waiting(window, cx);
        assert_eq!(waiting(window, cx), 0, "播完没有停");
    }
}

#[gpui_kit::test]
async fn a_running_step_keeps_asking_for_frames(cx: &mut TestAppContext) {
    let (window, board, _) = open(cx).await;
    board.update(cx, |board, cx| {
        board.step = StepStatus::Running;
        cx.notify();
    });
    waiting(window, cx);
    cx.executor().advance_clock(Duration::from_secs(5));
    assert!(waiting(window, cx) > 0);
}

/// 开启减少动效后，变化当帧就到位
#[gpui_kit::test]
async fn reduced_motion_shows_the_final_state_at_once(cx: &mut TestAppContext) {
    let (window, board, _) = open(cx).await;
    cx.update(|cx| set_reduce_motion_setting(ReduceMotion::On, cx));
    waiting(window, cx);
    // 分段选择换了选项，gpui-kit 会多要一帧来更新 Tab 位，之后也要停
    for step in [StepStatus::Running, StepStatus::Done, StepStatus::Failed] {
        board.update(cx, |board, cx| {
            change_everything(board, step);
            cx.notify();
        });
        waiting(window, cx);
        assert_eq!(waiting(window, cx), 0, "{step:?}");
    }
    // 悬停、按下也没有过渡
    cx.update_window(window, |_, window, cx| {
        window.hover("button", cx);
        window.render_frame(cx);
        assert_eq!(window.simulate_next_frame(cx), 0);
    })
    .unwrap();
}
