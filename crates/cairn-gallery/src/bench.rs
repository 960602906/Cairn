//! 极光的性能实测：最大化窗口，先让显卡升频，再按固定的脚本换状态、平移、扫光幕，
//! 记下屏幕上实际的漏刷新。跑一轮约一分钟。
//!
//! 两轮的显卡频率不同就不能直接比；期间有人动了鼠标或切换了窗口，那一段作废。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cairn_ui::aurora::{Aurora, Clock, Gpu, Rung, Scene, TierSetting, rung, set_tier_setting};
use cairn_ui::theme::aurora::AuroraState;
use gpui_kit::{AnyWindowHandle, AsyncApp, Entity, FrameEvent, FrameTimingCollector};
use serde_json::{Value, json};

use crate::copy::bench as words;
use crate::pages::aurora::AuroraPage;
use crate::present;

pub struct Bench {
    pub window: AnyWindowHandle,
    pub page: Entity<AuroraPage>,
    pub aurora: Entity<Aurora>,
    clocks: Clocks,
}

/// 后台每 50 毫秒记一次显卡频率
type Clocks = Arc<Mutex<Vec<Clock>>>;

/// 相邻两次操作隔多久，以及第几次操作时把状况改成什么样。间隔都比动作本身短一点：
/// 中间停下来的话，空着的刷新会被算成漏掉的
struct Phase {
    name: &'static str,
    every: u64,
    times: usize,
    change: fn(&mut Scene, usize),
}

const PHASES: [Phase; 4] = [
    Phase {
        name: "换色",
        every: 1080,
        times: 10,
        change: |scene, turn| scene.state = AuroraState::ALL[(turn + 1) % 5],
    },
    Phase {
        name: "平移",
        every: 4980,
        times: 2,
        change: |scene, _| scene.step += 1,
    },
    Phase {
        name: "光幕",
        every: 700,
        times: 10,
        change: |scene, _| scene.view += 1,
    },
    Phase {
        name: "换色、平移、光幕一起",
        every: 700,
        times: 14,
        change: |scene, turn| {
            scene.state = AuroraState::ALL[(turn + 1) % 5];
            scene.step += 1;
            scene.view += 1;
        },
    },
];

/// 每种动作单独放一次，看播完之后多久停
const STOPS: [Phase; 4] = [
    Phase {
        name: "换色",
        every: 1100,
        times: 1,
        change: |scene, _| scene.state = AuroraState::Ask,
    },
    Phase {
        name: "完成时闪亮",
        every: 2200,
        times: 1,
        change: |scene, _| scene.state = AuroraState::Done,
    },
    Phase {
        name: "光幕",
        every: 720,
        times: 1,
        change: |scene, _| scene.view += 1,
    },
    Phase {
        name: "平移",
        every: 5000,
        times: 1,
        change: |scene, _| scene.step += 1,
    },
];

impl Bench {
    /// 先最大化，再开始记频率
    pub fn new(
        window: AnyWindowHandle,
        page: Entity<AuroraPage>,
        aurora: Entity<Aurora>,
        cx: &mut AsyncApp,
    ) -> Self {
        gpui_kit::profiler::set_trace_enabled(true);
        let clocks = Clocks::default();
        let gpu = window.update(cx, |_, window, _| {
            if !window.is_maximized() {
                window.zoom_window();
            }
            window.activate_window();
            window.gpu_specs().map(|specs| specs.device_name)
        });
        if let Ok(Some(name)) = gpu {
            println!("{}", words::gpu(&name));
            let clocks = clocks.clone();
            std::thread::spawn(move || {
                let Some(gpu) = Gpu::open(&name) else { return };
                loop {
                    if let Some(clock) = gpu.clock() {
                        clocks.lock().unwrap().push(clock);
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            });
        }
        Self {
            window,
            page,
            aurora,
            clocks,
        }
    }

    pub async fn run(&self, out: PathBuf, cx: &mut AsyncApp) {
        // 第一帧可能还没画
        let mut first = None;
        for _ in 0..50 {
            first = present::first_frame().map(|time| time.as_millis() as u64);
            if first.is_some() {
                break;
            }
            sleep(Duration::from_millis(100), cx).await;
        }
        println!("{}", words::first_frame(first));
        self.warm_up(cx).await;
        let mut rows = Vec::new();
        for phase in &PHASES {
            rows.push(self.phase(phase, cx).await);
        }
        let mut stops = Vec::new();
        for phase in &STOPS {
            stops.push(self.stop(phase, cx).await);
        }
        save(
            &out,
            &json!({ "first_frame_ms": first, "phases": rows, "stops": stops }),
        );
    }

    /// 静置 `rest` 之后换一次状态，看开头的卡顿会不会触发降级
    pub async fn rest(&self, rest: Duration, out: PathBuf, cx: &mut AsyncApp) {
        cx.update(|cx| set_tier_setting(TierSetting::Auto, cx));
        sleep(Duration::from_secs(8), cx).await;
        println!("{}", words::resting(rest));
        self.begin(cx);
        sleep(rest, cx).await;
        let resting = self.end(cx);
        // `begin` 会先取走旧的记录，静置那一段也就跟着丢掉
        present::restart();
        let mut seconds = Vec::new();
        for second in 0..12 {
            // 每 3 秒推进一次，让画面一直动着，够判断两回
            if second % 3 == 0 {
                self.change(cx, |scene| {
                    scene.state = match scene.state {
                        AuroraState::Ask => AuroraState::Work,
                        _ => AuroraState::Ask,
                    };
                    scene.step += 1;
                });
            }
            self.begin(cx);
            sleep(Duration::from_secs(1), cx).await;
            let row = self.end(cx);
            println!("{}", words::second(second + 1, &row));
            seconds.push(row);
        }
        let rung = cx.update(|cx| rung(cx));
        println!("{}", words::after_rest(rung == Rung::Full));
        let result = json!({
            "rest_seconds": rest.as_secs(),
            "resting": resting,
            "seconds": seconds,
            "rung": format!("{rung:?}"),
        });
        save(&out, &result);
    }

    /// 压上越来越多的贴图，看从哪里开始漏，极光自己的计数准不准也看这个。
    /// 最后打开“模拟显卡吃紧”，记下每次降档隔了多久
    pub async fn sweep(&self, out: PathBuf, cx: &mut AsyncApp) {
        self.warm_up(cx).await;
        let mut rows = Vec::new();
        for layers in (0..=60).step_by(6) {
            self.page.update(cx, |page, cx| page.set_load(layers, cx));
            self.change(cx, |scene| scene.step += 1);
            sleep(Duration::from_millis(300), cx).await;
            self.begin(cx);
            sleep(Duration::from_secs(3), cx).await;
            let mut row = self.end(cx);
            row["name"] = json!(words::layers(layers));
            println!("{}", words::phase(&row));
            rows.push(row);
        }
        let demotions = self.overload(cx).await;
        save(&out, &json!({ "sweep": rows, "demotions": demotions }));
    }

    async fn overload(&self, cx: &mut AsyncApp) -> Vec<Value> {
        self.page
            .update(cx, |page, cx| page.simulate_load(true, cx));
        let start = Instant::now();
        let mut last = Rung::Full;
        let mut demotions = Vec::new();
        while last != Rung::Static && start.elapsed() < Duration::from_secs(60) {
            sleep(Duration::from_millis(100), cx).await;
            let now = cx.update(|cx| rung(cx));
            if now != last {
                last = now;
                demotions.push(json!({
                    "rung": format!("{now:?}"),
                    "after_ms": start.elapsed().as_millis() as u64,
                }));
                println!("{}", words::demoted(now, start.elapsed()));
            }
        }
        demotions
    }

    /// 多画几十层贴图，把显卡从空闲频率叫醒，直到频率连着一秒都在最高值的八成以上。
    /// 驱动有时迟迟不升频，最多等 40 秒，之后照样往下测，由结果里的频率说明情况
    async fn warm_up(&self, cx: &mut AsyncApp) {
        const LAYERS: usize = 40;
        self.page.update(cx, |page, cx| page.set_load(LAYERS, cx));
        for _ in 0..40 {
            self.clocks.lock().unwrap().clear();
            self.change(cx, |scene| scene.step += 1);
            sleep(Duration::from_secs(1), cx).await;
            let clocks = self.clocks.lock().unwrap();
            if !clocks.is_empty() && clocks.iter().all(|clock| clock.ratio() > 0.8) {
                break;
            }
        }
        let last = self.clocks.lock().unwrap().last().copied();
        println!("{}", words::awake(last));
        self.page.update(cx, |page, cx| page.set_load(0, cx));
    }

    async fn phase(&self, phase: &Phase, cx: &mut AsyncApp) -> Value {
        // 上一段的最后一次动作还没播完就接上，不留空当
        self.change(cx, |scene| (phase.change)(scene, 0));
        self.begin(cx);
        for turn in 1..=phase.times {
            sleep(Duration::from_millis(phase.every), cx).await;
            if turn < phase.times {
                self.change(cx, |scene| (phase.change)(scene, turn));
            }
        }
        let mut row = self.end(cx);
        row["name"] = json!(phase.name);
        println!("{}", words::phase(&row));
        row
    }

    async fn stop(&self, phase: &Phase, cx: &mut AsyncApp) -> Value {
        // 前一个动作要先完全停下来
        while self.aurora.read_with(cx, |aurora, cx| aurora.is_moving(cx)) {
            sleep(Duration::from_millis(100), cx).await;
        }
        sleep(Duration::from_secs(1), cx).await;
        let input = self.input(cx);
        let mut collector = FrameTimingCollector::new();
        let start = Instant::now();
        self.change(cx, |scene| (phase.change)(scene, 0));
        let motion = Duration::from_millis(phase.every);
        sleep(motion + Duration::from_secs(2), cx).await;
        let last = collector
            .collect_unseen()
            .into_iter()
            .filter_map(|event| match event {
                FrameEvent::Draw(timing) => Some(timing.draw_end),
                FrameEvent::Present(_) => None,
            });
        let last = last.max().unwrap_or(start);
        let after = last.saturating_duration_since(start + motion);
        let disturbed = self.input(cx) != input;
        println!("{}", words::stopped(phase.name, after, disturbed));
        json!({
            "name": phase.name,
            "stopped_after_ms": after.as_millis() as u64,
            "disturbed": disturbed,
        })
    }

    fn change(&self, cx: &mut AsyncApp, change: impl FnOnce(&mut Scene)) {
        self.page.update(cx, |page, cx| {
            let mut scene = page.scene();
            change(&mut scene);
            page.set(scene, cx);
        });
    }

    /// 从这里开始记
    fn begin(&self, cx: &mut AsyncApp) {
        present::take();
        self.clocks.lock().unwrap().clear();
        self.aurora.update(cx, |aurora, _| aurora.reset_readings());
        let mark = Mark {
            input: self.input(cx),
            frames: FrameTimingCollector::new(),
            start: Instant::now(),
        };
        *MARK.lock().unwrap() = Some(mark);
    }

    /// 到这里为止的一段
    fn end(&self, cx: &mut AsyncApp) -> Value {
        let mut mark = MARK.lock().unwrap().take().expect("先调用 begin");
        let shown = present::take();
        let readings = self.aurora.read_with(cx, |aurora, _| aurora.readings());
        let mut clocks = std::mem::take(&mut *self.clocks.lock().unwrap());
        clocks.sort_unstable_by_key(|clock| clock.mhz);
        let clock = |share: f32| {
            let last = clocks.len().saturating_sub(1);
            let clock = clocks.get((last as f32 * share) as usize);
            clock.map(|clock| clock.mhz)
        };
        let (mut cpu, mut signal) = (Vec::new(), None);
        for event in mark.frames.collect_unseen() {
            match event {
                FrameEvent::Draw(timing) => signal = timing.signal_at,
                FrameEvent::Present(timing) => {
                    let at = signal.take();
                    cpu.extend(
                        at.map(|at| millis(timing.present_end.saturating_duration_since(at))),
                    );
                }
            }
        }
        json!({
            "seconds": mark.start.elapsed().as_secs_f32(),
            "refreshes": shown.refreshes,
            "missed": shown.missed,
            "longest_miss": shown.longest,
            "meter": {
                "refreshes": readings.refreshes,
                "missed": readings.missed,
                "gpu_ms": readings.gpu().map(|time| (millis(time) * 100.).round() / 100.),
            },
            "gpu_ms": spread(shown.gpu),
            "cpu_ms": spread(cpu),
            "clock_mhz": { "min": clock(0.), "median": clock(0.5), "max": clock(1.) },
            "disturbed": self.input(cx) != mark.input,
        })
    }

    /// 鼠标位置和窗口焦点。变了说明有人在用这台电脑
    fn input(&self, cx: &mut AsyncApp) -> Option<String> {
        let state = self.window.update(cx, |_, window, _| {
            format!(
                "{:?} {}",
                window.mouse_position(),
                window.is_window_active()
            )
        });
        state.ok()
    }
}

struct Mark {
    input: Option<String>,
    frames: FrameTimingCollector,
    start: Instant,
}

static MARK: Mutex<Option<Mark>> = Mutex::new(None);

async fn sleep(duration: Duration, cx: &AsyncApp) {
    cx.background_executor().timer(duration).await;
}

fn millis(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.
}

/// 中位数、p99 和最大值，取实际出现过的一帧
fn spread(mut values: Vec<f64>) -> Value {
    values.sort_by(f64::total_cmp);
    let at = |share: f64| {
        let rank = (values.len() as f64 * share).ceil() as usize;
        let value = values.get(rank.max(1) - 1).copied();
        value.map(|value| (value * 100.).round() / 100.)
    };
    json!({ "count": values.len(), "p50": at(0.5), "p99": at(0.99), "max": at(1.) })
}

fn save(path: &Path, value: &Value) {
    let text = serde_json::to_string_pretty(value).expect("能写成 JSON");
    match std::fs::write(path, text) {
        Ok(()) => println!("{}", words::saved(path)),
        Err(reason) => eprintln!("{}", words::not_saved(path, &reason)),
    }
}
