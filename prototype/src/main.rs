// release 构建不带控制台窗口；结果一律写文件。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod aurora;
mod bench;
mod chat;
mod corners;
mod effects;
#[cfg(test)]
mod input_tests;
mod present;
mod session;
mod sys;

use std::{
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::Duration,
};

use chat::ChatView;
use corners::Corners;
use effects::Switches;
use gpui_kit::{
    AppContext as _, AsyncApp, Bounds, Entity, Focusable as _, TitlebarOptions,
    WindowBackgroundAppearance, WindowBounds, WindowOptions,
    component::{Theme, ThemeMode},
    hsla, px, size,
};

static MAIN_ENTERED: OnceLock<Duration> = OnceLock::new();
static LOG: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn main_entered() -> Duration {
    *MAIN_ENTERED.get().expect("set in main")
}

pub fn take_log() -> Vec<String> {
    std::mem::take(&mut LOG.lock().unwrap())
}

/// 留住 GPUI 自己报告的显卡和警告，写进结果里。
struct Capture;

impl log::Log for Capture {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Warn || metadata.target().starts_with("gpui_renderer")
    }

    fn log(&self, record: &log::Record) {
        let mut lines = LOG.lock().unwrap();
        if self.enabled(record.metadata()) && lines.len() < 200 {
            lines.push(format!(
                "{} {}: {}",
                record.level(),
                record.target(),
                record.args()
            ));
        }
    }

    fn flush(&self) {}
}

struct Options {
    bench: Option<String>,
    turns: usize,
    seconds: u64,
    out: PathBuf,
    backdrop: WindowBackgroundAppearance,
    demo: Option<String>,
}

fn options() -> Options {
    let mut options = Options {
        bench: None,
        turns: 2000,
        seconds: 60,
        out: "bench-output".into(),
        backdrop: WindowBackgroundAppearance::Opaque,
        demo: None,
    };
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().unwrap_or_else(|| panic!("{arg} 缺少参数值"));
        match arg.as_str() {
            "--bench" => options.bench = Some(value()),
            "--turns" => options.turns = value().parse().expect("--turns 需要整数"),
            "--seconds" => options.seconds = value().parse().expect("--seconds 需要整数"),
            "--out" => options.out = value().into(),
            "--effects" => options.demo = Some("effects".into()),
            "--demo" => options.demo = Some(value()),
            "--backdrop" => {
                options.backdrop = match value().as_str() {
                    "mica" => WindowBackgroundAppearance::MicaBackdrop,
                    "mica-alt" => WindowBackgroundAppearance::MicaAltBackdrop,
                    "acrylic" => WindowBackgroundAppearance::Blurred,
                    "transparent" => WindowBackgroundAppearance::Transparent,
                    other => panic!("未知背景 {other}"),
                }
            }
            _ => panic!("未知参数 {arg}"),
        }
    }
    options
}

/// 供人看的演示，不测量。
async fn demo(name: &str, view: Entity<ChatView>, cx: &mut AsyncApp) {
    let on = match name {
        // 特效全开，卡片轮流进出场
        "effects" => Switches::ALL,
        // 极光布局，两层整窗贴图；流式文字从绿色冷却
        "aurora" => Switches {
            scene: true,
            layers: 2,
            cooling: true,
            ..Switches::OFF
        },
        other => panic!("未知演示 {other}"),
    };
    view.update(cx, |view, cx| {
        view.effects.set(on);
        cx.notify();
    });
    if on.cooling {
        view.update(cx, |view, _| view.start_stream(40));
        while view.update(cx, |view, cx| {
            cx.notify();
            view.stream_chars(3, cx)
        }) {
            cx.background_executor()
                .timer(Duration::from_millis(33))
                .await;
        }
        return;
    }
    for card in (0..effects::CARDS).cycle() {
        view.update(cx, |view, cx| {
            let shown = &mut view.effects.shown[card];
            *shown = !*shown;
            cx.notify();
        });
        cx.background_executor()
            .timer(Duration::from_millis(600))
            .await;
    }
}

fn main() {
    MAIN_ENTERED.set(sys::process_times().0).unwrap();
    log::set_logger(&Capture).unwrap();
    log::set_max_level(log::LevelFilter::Info);
    let options = options();
    let frames = options.bench.is_some().then(bench::enable_frame_events);

    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            gpui_kit::init(cx);
            let bench = options.bench.as_deref();
            let maximized = matches!(bench, Some("aurora" | "aurora-cold"))
                || options.demo.as_deref() == Some("aurora");
            let dark = options.demo.is_some() || maximized || bench == Some("effects");
            if matches!(bench, Some("frames" | "effects" | "aurora" | "aurora-cold")) {
                present::install();
            }
            let translucent = options.backdrop != WindowBackgroundAppearance::Opaque;
            if dark || translucent {
                Theme::change(ThemeMode::Dark, None, cx);
            }
            if translucent {
                // gpui-kit 的根视图会铺一层不透明的主题底色，不改掉就看不到系统材质
                Theme::global_mut(cx).tokens.background = hsla(0., 0., 0., 0.12).into();
            }
            cx.on_window_closed(|cx, _| {
                if cx.windows().is_empty() {
                    cx.quit();
                }
            })
            .detach();
            let bounds = Bounds::centered(None, size(px(1200.), px(860.)), cx);
            let mut window_options = WindowOptions {
                window_bounds: Some(if maximized {
                    WindowBounds::Maximized(bounds)
                } else {
                    WindowBounds::Windowed(bounds)
                }),
                window_background: options.backdrop,
                titlebar: Some(TitlebarOptions {
                    title: Some("Cairn GPUI 验证原型".into()),
                    ..Default::default()
                }),
                ..Default::default()
            };
            if options.bench.is_some() {
                // GPUI 默认把失去焦点的窗口限到 30 帧；测量时关掉，免得中途切走窗口就作废。
                window_options.inactive_frame_interval = None;
            }
            if options.demo.as_deref() == Some("corners") {
                gpui_kit::open_window(window_options, cx, |_, cx| cx.new(|_| Corners::new()))
                    .detach();
                cx.activate(true);
                return;
            }
            let turns = options.turns;
            let opened = gpui_kit::open_window(window_options, cx, move |window, cx| {
                let view = cx.new(|cx| ChatView::new(turns, window, cx));
                let composer = view.read(cx).composer.clone();
                composer.focus_handle(cx).focus(window, cx);
                view
            });
            cx.activate(true);
            cx.spawn(async move |cx| {
                let (window, view) = opened.await.expect("open window");
                let out = options.out;
                match options.bench.as_deref() {
                    None => {
                        if let Some(name) = options.demo {
                            demo(&name, view, cx).await
                        }
                    }
                    Some(name @ ("frames" | "effects" | "aurora" | "aurora-cold")) => window
                        .update(cx, |_, window, cx| {
                            bench::frames(view, turns, name, out, window, cx)
                        })
                        .expect("window closed"),
                    Some("startup") => {
                        bench::startup(turns, out, frames.expect("enabled above"), cx).await
                    }
                    Some("idle") => {
                        bench::idle(view, window, turns, options.seconds, out, cx).await
                    }
                    Some("input") => bench::input(view, window, out, cx).await,
                    Some(other) => panic!("未知基准 {other}"),
                }
            })
            .detach();
        });
}
