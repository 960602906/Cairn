//! 可重复的基准。每一帧开始时：先量上一帧的版面，再施加这一帧的动作（追加文本 / 滚动）。

use std::{
    cell::RefCell,
    fs,
    path::PathBuf,
    rc::Rc,
    time::{Duration, Instant},
};

use gpui_kit::{
    AnyWindowHandle, App, AsyncApp, Entity, ListOffset, PlatformInput, ScrollDelta, ScrollEvent,
    Window,
    component::{highlighter::SyntaxHighlighter, input::TextareaState},
    point,
    profiler::{self, FrameEvent, FrameTimingCollector},
    px,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use serde_json::{Value, json};

use crate::{
    chat::ChatView,
    effects::{CARDS, Switches},
    present,
    session::Rng,
    sys::{self, GpuMeter},
};

#[derive(Clone, Copy, PartialEq)]
enum Action {
    /// 不动，只让首屏稳定下来
    Settle,
    /// 停在底部，内容持续追加
    Follow,
    /// 停在历史里，底部持续追加
    Hold,
    /// 每帧滚动固定像素（正数向上），底部持续追加
    Scroll(f32),
    /// 每 12 帧直接跳到一个随机位置，底部持续追加
    Jump,
    /// 同上，但等目标附近的行解析完再跳
    PreparedJump,
    /// 不动也不重绘，等 [`REST`] 这么久
    Rest,
    /// 同 Follow，但每 60 帧故意卡住主线程 25ms
    Hitch,
}

struct Phase {
    name: &'static str,
    action: Action,
    /// 每帧追加的字符数
    chars: usize,
    frames: usize,
    effects: Switches,
}

const fn phase(
    name: &'static str,
    action: Action,
    chars: usize,
    frames: usize,
    effects: Switches,
) -> Phase {
    Phase {
        name,
        action,
        chars,
        frames,
        effects,
    }
}

const OFF: Switches = Switches::OFF;
const ALL: Switches = Switches::ALL;

/// 长会话本身的流畅度
const CONVERSATION: &[Phase] = &[
    phase("settle", Action::Settle, 0, 120, OFF),
    phase("follow", Action::Follow, 8, 900, OFF),
    phase("follow_burst", Action::Follow, 40, 420, OFF),
    phase("hold_history", Action::Hold, 8, 600, OFF),
    phase("scroll_up", Action::Scroll(60.), 8, 720, OFF),
    phase("scroll_down", Action::Scroll(-60.), 8, 300, OFF),
    phase("jump", Action::Jump, 8, 480, OFF),
    phase("jump_prepared", Action::PreparedJump, 8, 480, OFF),
];

/// 同样的动作，先不开特效、再全开，最后逐个单开
const EFFECTS: &[Phase] = &[
    phase("settle", Action::Settle, 0, 120, OFF),
    phase("follow_off", Action::Follow, 8, 480, OFF),
    phase("scroll_off", Action::Scroll(60.), 8, 360, OFF),
    phase("follow_all", Action::Follow, 8, 600, ALL),
    phase("scroll_all", Action::Scroll(60.), 8, 480, ALL),
    phase(
        "only_aurora",
        Action::Follow,
        8,
        240,
        Switches {
            aurora: true,
            ..OFF
        },
    ),
    phase(
        "only_glow",
        Action::Follow,
        8,
        240,
        Switches { glow: true, ..OFF },
    ),
    phase(
        "only_cards",
        Action::Follow,
        8,
        240,
        Switches { cards: true, ..OFF },
    ),
    phase(
        "only_fade",
        Action::Follow,
        8,
        240,
        Switches { fade: true, ..OFF },
    ),
    phase("all_again", Action::Follow, 8, 120, ALL),
];

/// 极光最坏情况：窗口最大化，布局不变，只切换整窗贴图。先用很重的画面把显卡频率顶上去，
/// 再测，这样开与不开是在同样的频率下比。
/// 末尾两段是对照：更多层看余量；故意卡顿看测量抓不抓得到丢帧。
const AURORA: &[Phase] = &[
    phase("settle", Action::Settle, 0, 120, SCENE),
    phase(
        "warm_up",
        Action::Follow,
        8,
        240,
        Switches {
            layers: 32,
            ..SCENE
        },
    ),
    phase("follow_off", Action::Follow, 8, 480, SCENE),
    phase("follow_aurora", Action::Follow, 8, 600, AURORA_2),
    phase("scroll_off", Action::Scroll(60.), 8, 480, SCENE),
    phase("scroll_aurora", Action::Scroll(60.), 8, 600, AURORA_2),
    phase("aurora_and_all", Action::Follow, 8, 360, AURORA_ALL),
    phase(
        "layers_16",
        Action::Follow,
        8,
        240,
        Switches {
            layers: 16,
            ..SCENE
        },
    ),
    phase("hitch_control", Action::Hitch, 8, 240, SCENE),
];

/// 每段之前先静置，让显卡降到空闲频率：这才是平时用起来的样子。
/// 依次是普通界面、极光布局不带贴图、极光布局带两层贴图（拉长，看低频会持续多久）。
const AURORA_COLD: &[Phase] = &[
    phase("settle", Action::Settle, 0, 120, SCENE),
    phase("rest_1", Action::Rest, 0, 1, OFF),
    phase("cold_plain", Action::Follow, 8, 300, OFF),
    phase("rest_2", Action::Rest, 0, 1, SCENE),
    phase("cold_off", Action::Follow, 8, 300, SCENE),
    phase("rest_3", Action::Rest, 0, 1, SCENE),
    phase("cold_aurora", Action::Follow, 8, 900, AURORA_2),
];

const REST: Duration = Duration::from_secs(10);
const AURORA_ALL: Switches = Switches {
    scene: true,
    layers: 2,
    cooling: true,
    ..ALL
};
const SCENE: Switches = Switches { scene: true, ..OFF };
const AURORA_2: Switches = Switches { layers: 2, ..SCENE };

/// 一行在窗口里的上下边。#[derive(Clone, Copy)]
struct Edge {
    row: usize,
    top: f32,
    bottom: f32,
}

#[derive(Default)]
struct Geometry {
    samples: usize,
    /// 视口内可见的内容偏离预期位置超过 1px 的帧数与最大偏离
    shifted_frames: usize,
    max_shift: f32,
    /// 位移明细（最多 20 条）：第几帧、哪一行、该行正文字节数、边界应在与实在的位置
    shift_events: Vec<Value>,
    /// 跟随底部时，最后一行底边与视口底边的最大距离
    max_tail_gap: f32,
    lost_follow_frames: usize,
    /// 流式消息变矮（内容会往下弹）的次数与最大幅度
    shrinks: usize,
    max_shrink: f32,
    /// 跟随底部时，单帧内容上移的最大幅度
    max_step: f32,
}

struct Bench {
    plan: &'static [Phase],
    file: &'static str,
    gpu: GpuMeter,
    phase_started: (Instant, Duration),
    view: Entity<ChatView>,
    out: PathBuf,
    collector: FrameTimingCollector,
    phase: usize,
    frame: usize,
    /// 上一帧刚跳转过，这一帧的位置本来就要变
    jumped: bool,
    jump_requested: usize,
    longest_jump_wait: usize,
    rng: Rng,
    previous: Vec<Edge>,
    tail_height: Option<f32>,
    geometry: Geometry,
    active_frames: usize,
    results: Vec<Value>,
    report: Value,
}

pub fn round(value: f64) -> f64 {
    (value * 1000.).round() / 1000.
}

pub fn stats(mut values: Vec<f64>) -> Value {
    if values.is_empty() {
        return Value::Null;
    }
    values.sort_by(f64::total_cmp);
    // 最近秩法：p99 是实际出现过的一帧
    let at = |q: f64| values[((values.len() as f64 * q).ceil() as usize).max(1) - 1];
    json!({
        "n": values.len(),
        "p50": round(at(0.5)),
        "p95": round(at(0.95)),
        "p99": round(at(0.99)),
        "max": round(values[values.len() - 1]),
    })
}

pub fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.
}

fn write_json(out: &PathBuf, name: &str, value: &Value) {
    fs::create_dir_all(out).expect("create output directory");
    let text = serde_json::to_string_pretty(value).expect("serialize");
    fs::write(out.join(name), text).expect("write result");
}

impl Bench {
    fn edges(&self, cx: &App) -> Vec<Edge> {
        let list = &self.view.read(cx).list;
        let viewport = list.viewport_bounds();
        let mut row = list.logical_scroll_top().item_ix;
        let mut edges = Vec::new();
        while let Some(bounds) = list.bounds_for_item(row) {
            if bounds.top() >= viewport.bottom() {
                break;
            }
            edges.push(Edge {
                row,
                top: bounds.top().as_f32(),
                bottom: bounds.bottom().as_f32(),
            });
            row += 1;
        }
        edges
    }

    /// 上一帧滚动了 `delta` 像素，看得见的行边界是否正好移动了 `delta`。
    fn measure(&mut self, action: Action, cx: &App) {
        let edges = self.edges(cx);
        let view = self.view.read(cx);
        let viewport = view.list.viewport_bounds();
        let (top, bottom) = (viewport.top().as_f32(), viewport.bottom().as_f32());
        let last = view.rows.len() - 1;
        let following = view.list.is_following_tail();

        let geometry = &mut self.geometry;
        geometry.samples += 1;
        if matches!(action, Action::Follow | Action::Hitch) {
            geometry.lost_follow_frames += usize::from(!following);
            if let Some(tail) = view.list.bounds_for_item(last) {
                let gap = (tail.bottom().as_f32() - bottom).abs();
                geometry.max_tail_gap = geometry.max_tail_gap.max(gap);
                let height = tail.size.height.as_f32();
                if let Some(before) = self.tail_height.replace(height) {
                    let grown = height - before;
                    geometry.max_step = geometry.max_step.max(grown);
                    if grown < -0.5 {
                        geometry.shrinks += 1;
                        geometry.max_shrink = geometry.max_shrink.max(-grown);
                    }
                }
            }
        } else if !self.previous.is_empty() {
            let delta = match action {
                Action::Scroll(delta) => delta,
                _ => 0.,
            };
            let inside = |y: f32| y > top && y < bottom;
            let mut shift = 0_f32;
            for before in &self.previous {
                let Some(after) = edges.iter().find(|edge| edge.row == before.row) else {
                    continue;
                };
                if before.row == last {
                    continue;
                }
                for (was, now) in [(before.top, after.top), (before.bottom, after.bottom)] {
                    if inside(was) || inside(now) {
                        let error = (now - was - delta).abs();
                        if error > 1. && geometry.shift_events.len() < 20 {
                            geometry.shift_events.push(json!({
                                "frame": self.frame,
                                "row": before.row,
                                "bytes": view.rows[before.row].bytes(),
                                "expected": was + delta,
                                "actual": now,
                            }));
                        }
                        shift = shift.max(error);
                    }
                }
            }
            geometry.max_shift = geometry.max_shift.max(shift);
            geometry.shifted_frames += usize::from(shift > 1.);
        }
        self.previous = edges;
    }

    fn enter(&mut self, phase: &Phase, cx: &mut App) {
        self.previous.clear();
        self.tail_height = None;
        self.geometry = Geometry::default();
        self.active_frames = 0;
        self.longest_jump_wait = 0;
        self.gpu.sample();
        self.phase_started = (Instant::now(), sys::process_times().1);
        self.view
            .update(cx, |view, _| view.effects.set(phase.effects));
        if !matches!(phase.action, Action::Settle | Action::Rest) {
            self.view.update(cx, |view, cx| {
                view.start_stream(200);
                match phase.action {
                    Action::Follow | Action::Hitch => {
                        view.list.set_follow_mode(gpui_kit::FollowMode::Tail)
                    }
                    // 离底部 200 行，确保追加的内容在视口之外
                    Action::Hold | Action::Scroll(_) if view.list.is_following_tail() => {
                        let target = ListOffset {
                            item_ix: view.rows.len().saturating_sub(200),
                            offset_in_item: px(40.),
                        };
                        view.jump_to(target, cx)
                    }
                    _ => {}
                }
            });
        }
    }

    fn finish_phase(&mut self, phase: &Phase) {
        let mut signal_to_submit = Vec::new();
        let mut draw = Vec::new();
        let mut present = Vec::new();
        let mut intervals = Vec::new();
        let mut signals = Vec::new();
        let mut refresh = None;
        let mut pending = None;
        let mut previous_present: Option<Instant> = None;
        let mut csv = String::from(
            "signal_to_submit_ms,draw_ms,layout_ms,prepaint_ms,paint_ms,present_ms,interval_ms\n",
        );
        for event in self.collector.collect_unseen() {
            match event {
                FrameEvent::Draw(timing) => pending = Some(timing),
                FrameEvent::Present(timing) => {
                    let Some(drawn) = pending.take() else {
                        continue;
                    };
                    refresh = drawn.refresh_interval.or(refresh);
                    let total = drawn
                        .signal_at
                        .map(|at| ms(timing.present_end.saturating_duration_since(at)));
                    let interval = previous_present
                        .replace(timing.present_start)
                        .map(|at| ms(timing.present_start.duration_since(at)));
                    signals.extend(drawn.signal_at.map(|at| (timing.present_start, at)));
                    signal_to_submit.extend(total);
                    intervals.extend(interval);
                    draw.push(ms(drawn.draw_duration()));
                    present.push(ms(timing.present_duration()));
                    let cell = |value: Option<f64>| {
                        value.map_or(String::new(), |value| format!("{value:.3}"))
                    };
                    csv.push_str(&format!(
                        "{},{:.3},{:.3},{:.3},{:.3},{:.3},{}\n",
                        cell(total),
                        ms(drawn.draw_duration()),
                        ms(drawn.phases.request_layout),
                        ms(drawn.phases.prepaint),
                        ms(drawn.phases.paint),
                        ms(timing.present_duration()),
                        cell(interval),
                    ));
                }
            }
        }
        let taken = present::take();
        if phase.action == Action::Rest {
            // 静置期间最后一次换画面不能当下一段的起点
            present::forget_shown();
        }
        let refresh_ms = refresh.map_or(1000. / 60., ms);
        let over = signal_to_submit.iter().filter(|v| **v > refresh_ms).count();
        let long = intervals.iter().filter(|v| **v > refresh_ms * 1.5).count();
        let geometry = &self.geometry;
        fs::create_dir_all(&self.out).expect("create output directory");
        fs::write(self.out.join(format!("frames-{}.csv", phase.name)), csv).expect("write csv");
        self.results.push(json!({
            "phase": phase.name,
            "chars_per_frame": phase.chars,
            "refresh_interval_ms": round(refresh_ms),
            "refresh_interval_reported": refresh.is_some(),
            "signal_to_submit_ms": stats(signal_to_submit),
            "draw_ms": stats(draw),
            "present_call_ms": stats(present),
            "present_interval_ms": stats(intervals),
            "on_screen": present::summarize(&taken, &signals),
            "longest_jump_wait_frames": self.longest_jump_wait,
            "frames_over_budget": over,
            "intervals_over_1_5_refresh": long,
            "window_active_frames": self.active_frames,
            "geometry": {
                "samples": geometry.samples,
                "shifted_frames": geometry.shifted_frames,
                "max_shift_px": geometry.max_shift,
                "shift_events": geometry.shift_events,
                "max_tail_gap_px": geometry.max_tail_gap,
                "lost_follow_frames": geometry.lost_follow_frames,
                "tail_shrinks": geometry.shrinks,
                "max_tail_shrink_px": geometry.max_shrink,
                "max_tail_step_px": geometry.max_step,
            },
            "memory": sys::memory(),
            "gpu_3d": self.gpu.sample(),
            "cpu": cpu_share(
                sys::process_times().1 - self.phase_started.1,
                self.phase_started.0.elapsed(),
            ),
        }));
    }

    fn resting(&self) -> bool {
        self.plan[self.phase].action == Action::Rest
    }

    /// 返回 false 表示全部跑完。
    fn step(&mut self, window: &mut Window, cx: &mut App) -> bool {
        let mut phase = &self.plan[self.phase];
        if self.frame > 0 {
            // 跳转当帧位置本来就要变，只看跳完之后内容还动不动。
            if std::mem::take(&mut self.jumped) {
                self.previous.clear();
            }
            self.measure(phase.action, cx);
            self.active_frames += usize::from(window.is_window_active());
        }
        if self.frame == phase.frames {
            self.finish_phase(phase);
            if self.phase == 0 {
                self.report["memory_after_load"] = sys::memory();
            }
            self.phase += 1;
            self.frame = 0;
            let Some(next) = self.plan.get(self.phase) else {
                return false;
            };
            phase = next;
        }
        if self.frame == 0 {
            self.enter(phase, cx);
        }
        if phase.chars > 0 {
            self.view.update(cx, |view, cx| {
                assert!(view.stream_chars(phase.chars, cx), "stream text ran out");
            });
        }
        if phase.effects.cards && self.frame % 20 == 0 {
            // 每 1/3 秒让下一张卡片进场或离场，始终有几张在运动中
            let card = self.frame / 20 % CARDS;
            self.view.update(cx, |view, _| {
                view.effects.shown[card] = !view.effects.shown[card];
            });
        }
        if self.view.read(cx).is_jumping() {
            let waited = self.frame - self.jump_requested;
            self.longest_jump_wait = self.longest_jump_wait.max(waited);
            self.jumped = self.view.update(cx, |view, cx| view.finish_jump(cx));
        }
        match phase.action {
            // 还在等目标行备好
            Action::Scroll(_) if self.jumped || self.view.read(cx).is_jumping() => {
                self.previous.clear();
            }
            Action::Scroll(delta) => {
                // 走真实的滚轮事件路径，而不是直接改滚动位置。
                let position = self.view.read(cx).list.viewport_bounds().center();
                window.dispatch_event(
                    PlatformInput::Scroll(ScrollEvent {
                        position,
                        delta: ScrollDelta::Pixels(point(px(0.), px(delta))),
                        ..Default::default()
                    }),
                    cx,
                );
            }
            Action::Jump if self.frame % 12 == 0 => {
                let view = self.view.read(cx);
                let row = self.rng.below(view.rows.len() - 50);
                view.list.scroll_to(ListOffset {
                    item_ix: row,
                    offset_in_item: px(0.),
                });
                self.jumped = true;
            }
            Action::PreparedJump if self.frame % 12 == 0 => {
                self.jump_requested = self.frame;
                self.view.update(cx, |view, cx| {
                    let target = ListOffset {
                        item_ix: self.rng.below(view.rows.len() - 50),
                        offset_in_item: px(0.),
                    };
                    view.jump_to(target, cx);
                });
            }
            Action::Hitch if self.frame % 60 == 30 => std::thread::sleep(Duration::from_millis(25)),
            _ => {}
        }
        self.view.update(cx, |_, cx| cx.notify());
        self.frame += 1;
        true
    }
}

fn session_info(view: &Entity<ChatView>, turns: usize, cx: &App) -> Value {
    let view = view.read(cx);
    json!({
        "turns": turns,
        "rows": view.rows.len(),
        "bytes": view.rows.iter().map(|row| row.bytes()).sum::<usize>(),
    })
}

fn schedule(bench: Rc<RefCell<Bench>>, window: &mut Window) {
    window.on_next_frame(move |window, cx| {
        if bench.borrow_mut().step(window, cx) {
            if bench.borrow().resting() {
                let handle = Window::window_handle(window);
                cx.spawn(async move |cx| {
                    cx.background_executor().timer(REST).await;
                    handle
                        .update(cx, |_, window, _| {
                            schedule(bench, window);
                            // 静置时不会有新的帧，得自己要一帧
                            window.refresh();
                        })
                        .expect("window closed");
                })
                .detach();
            } else {
                schedule(bench, window);
            }
            return;
        }
        let mut bench = bench.borrow_mut();
        let mut report = std::mem::take(&mut bench.report);
        report["phases"] = Value::Array(std::mem::take(&mut bench.results));
        report["rejected_colors"] = json!(bench.view.read(cx).rejected_colors);
        report["markdown_views"] = json!(bench.view.read(cx).markdown_views());
        report["viewport_at_end"] = json!(format!("{:?}", window.viewport_size()));
        report["log"] = json!(crate::take_log());
        let (view, out, file) = (bench.view.clone(), bench.out.clone(), bench.file);
        let handle = Window::window_handle(window);
        // 特效全部停住但仍留在画面上，看是否真的不再重绘
        view.update(cx, |view, cx| {
            view.effects.moving = false;
            cx.notify();
        });
        cx.spawn(async move |cx| {
            if file == "effects.json" {
                cx.background_executor().timer(Duration::from_secs(3)).await;
                report["still"] = measure_idle(20, cx).await;
                // 输入框失焦后连光标闪烁都没有了，此时应当一帧都不画
                handle
                    .update(cx, |_, window, cx| window.blur(cx))
                    .expect("window closed");
                report["still_without_caret"] = measure_idle(10, cx).await;
            }
            write_json(&out, file, &report);
            cx.update(|cx| cx.quit());
        })
        .detach();
    });
}

pub fn frames(
    view: Entity<ChatView>,
    turns: usize,
    bench: &str,
    out: PathBuf,
    window: &mut Window,
    cx: &App,
) {
    let (plan, file) = match bench {
        "frames" => (CONVERSATION, "frames.json"),
        "effects" => (EFFECTS, "effects.json"),
        "aurora" => (AURORA, "aurora.json"),
        "aurora-cold" => (AURORA_COLD, "aurora-cold.json"),
        other => panic!("没有逐帧基准 {other}"),
    };
    let report = json!({
        "session": session_info(&view, turns, cx),
        "display": sys::display_environment(),
        "viewport": format!("{:?}", window.viewport_size()),
        "scale_factor": window.scale_factor(),
    });
    let bench = Bench {
        plan,
        file,
        gpu: GpuMeter::new(),
        phase_started: (Instant::now(), Duration::ZERO),
        view,
        out,
        collector: FrameTimingCollector::new(),
        phase: 0,
        frame: 0,
        jumped: false,
        jump_requested: 0,
        longest_jump_wait: 0,
        rng: Rng(7),
        previous: Vec::new(),
        tail_height: None,
        geometry: Geometry::default(),
        active_frames: 0,
        results: Vec::new(),
        report,
    };
    schedule(Rc::new(RefCell::new(bench)), window);
}

/// 冷启动：从进程创建到第一帧提交完成。
pub async fn startup(
    turns: usize,
    out: PathBuf,
    mut frames: FrameTimingCollector,
    cx: &mut AsyncApp,
) {
    let first = loop {
        let presented = frames
            .collect_unseen()
            .into_iter()
            .find_map(|event| match event {
                FrameEvent::Present(timing) => Some(timing.present_end),
                _ => None,
            });
        if let Some(at) = presented {
            break at;
        }
        cx.background_executor()
            .timer(Duration::from_millis(5))
            .await;
    };
    let (age, cpu) = sys::process_times();
    let first_frame = age.saturating_sub(first.elapsed());
    let line = json!({
        "turns": turns,
        "first_frame_ms": round(ms(first_frame)),
        "main_entered_ms": round(ms(crate::main_entered())),
        "cpu_ms": round(ms(cpu)),
    });
    fs::create_dir_all(&out).expect("create output directory");
    let mut text = fs::read_to_string(out.join("startup.jsonl")).unwrap_or_default();
    text.push_str(&format!("{line}\n"));
    fs::write(out.join("startup.jsonl"), text).expect("write result");
    cx.update(|cx| cx.quit());
}

/// 会话已加载、输入框有焦点（光标在闪）、没有任何输入，持续 `seconds` 秒。
pub async fn idle(
    view: Entity<ChatView>,
    window: AnyWindowHandle,
    turns: usize,
    seconds: u64,
    out: PathBuf,
    cx: &mut AsyncApp,
) {
    cx.background_executor().timer(Duration::from_secs(5)).await;
    let mut report = measure_idle(seconds, cx).await;
    report["session"] = cx.update(|cx| session_info(&view, turns, cx));
    window
        .update(cx, |_, window, _| window.minimize_window())
        .expect("window closed");
    cx.background_executor().timer(Duration::from_secs(2)).await;
    report["minimized"] = measure_idle(seconds.min(15), cx).await;
    // 语法高亮第一次遇到某种语言时，主线程要花多久编译它的规则
    report["highlighter_build_ms"] = ["rust", "typescript", "python", "bash", "json"]
        .map(|language| {
            let started = Instant::now();
            drop(SyntaxHighlighter::new(language));
            json!({ language: round(ms(started.elapsed())) })
        })
        .into();
    write_json(&out, "idle.json", &report);
    cx.update(|cx| cx.quit());
}

/// 不做任何事，测 `seconds` 秒内的 CPU、显卡占用和实际重绘次数。
async fn measure_idle(seconds: u64, cx: &mut AsyncApp) -> Value {
    let mut collector = FrameTimingCollector::new();
    let memory_before = sys::memory();
    let mut gpu = GpuMeter::new();
    let started = Instant::now();
    let (_, cpu_before) = sys::process_times();
    let (threads_before, tsc_before) = sys::thread_cycles();
    cx.background_executor()
        .timer(Duration::from_secs(seconds))
        .await;
    let (_, cpu_after) = sys::process_times();
    let (threads_after, tsc_after) = sys::thread_cycles();
    let wall = started.elapsed();
    let mut threads: Vec<(f64, String)> = threads_after
        .into_iter()
        .map(|(id, (name, cycles))| {
            let before = threads_before.get(&id).map_or(0, |(_, cycles)| *cycles);
            let share = (cycles - before) as f64 / (tsc_after - tsc_before) as f64 * 100.;
            (share, format!("{name}#{id}"))
        })
        .collect();
    threads.sort_by(|a, b| b.0.total_cmp(&a.0));
    let all_threads: f64 = threads.iter().map(|(share, _)| share).sum();
    let draws = collector
        .collect_unseen()
        .iter()
        .filter(|event| matches!(event, FrameEvent::Draw(_)))
        .count();
    json!({
        "wall_s": round(wall.as_secs_f64()),
        "cpu": cpu_share(cpu_after - cpu_before, wall),
        "cycles_percent_of_one_core": round(all_threads),
        "busiest_threads": threads
            .iter()
            .take(6)
            .map(|(share, name)| json!({ "thread": name, "percent_of_one_core": round(*share) }))
            .collect::<Vec<_>>(),
        "gpu_3d": gpu.sample(),
        "frames_drawn": draws,
        "memory_before": memory_before,
        "memory_after": sys::memory(),
    })
}

fn cpu_share(cpu: Duration, wall: Duration) -> Value {
    let one_core = cpu.as_secs_f64() / wall.as_secs_f64() * 100.;
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    json!({
        "percent_of_one_core": round(one_core),
        "percent_of_machine": round(one_core / threads as f64),
    })
}

fn hwnd(window: &Window) -> isize {
    match HasWindowHandle::window_handle(window)
        .expect("window handle")
        .as_raw()
    {
        RawWindowHandle::Win32(handle) => handle.hwnd.get(),
        other => panic!("unexpected window handle {other:?}"),
    }
}

/// 真实窗口里的输入框自检：自动增高，以及交给输入法的候选窗位置是否跟着光标走。
pub async fn input(
    view: Entity<ChatView>,
    window: AnyWindowHandle,
    out: PathBuf,
    cx: &mut AsyncApp,
) {
    let executor = cx.background_executor().clone();
    let pause = |millis| executor.timer(Duration::from_millis(millis));
    let composer: Entity<TextareaState> = view.read_with(cx, |view, _| view.composer.clone());
    pause(800).await;
    let mut steps = Vec::new();
    for (label, text) in [
        ("空", ""),
        ("短句", "你好"),
        ("更长的一句", "你好，这是同一行里更长的一句话"),
        ("两行", "\n第二行"),
        ("五行", "\n第三行\n第四行\n第五行"),
        ("十四行，超过上限 10", "\n6\n7\n8\n9\n10\n11\n12\n13\n14"),
    ] {
        window
            .update(cx, |_, window, cx| {
                composer.update(cx, |state, cx| state.insert(text, window, cx));
            })
            .expect("window closed");
        pause(200).await;
        let handle = window
            .update(cx, |_, window, _| hwnd(window))
            .expect("window closed");
        sys::post_start_composition(handle);
        pause(200).await;
        let (active, viewport, list_height, scale) = window
            .update(cx, |_, window, cx| {
                (
                    window.is_window_active(),
                    window.viewport_size().height.as_f32(),
                    view.read(cx).list.viewport_bounds().size.height.as_f32(),
                    window.scale_factor(),
                )
            })
            .expect("window closed");
        steps.push(json!({
            "step": label,
            "composer_area_height_px": round((viewport - list_height) as f64),
            "candidate_window_px": sys::candidate_position(handle).map(|(x, y)| [x, y]),
            "scale_factor": scale,
            "window_active": active,
        }));
    }
    write_json(&out, "input.json", &json!({ "steps": steps }));
    cx.update(|cx| cx.quit());
}

pub fn enable_frame_events() -> FrameTimingCollector {
    profiler::set_trace_enabled(true);
    FrameTimingCollector::new()
}
