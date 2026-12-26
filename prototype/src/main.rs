// release 构建不带控制台窗口；结果一律写文件。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bench;
mod chat;
mod effects;
#[cfg(test)]
mod input_tests;
mod session;
mod sys;

use std::{
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::Duration,
};

use chat::ChatView;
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
    effects: bool,
}

fn options() -> Options {
    let mut options = Options {
        bench: None,
        turns: 2000,
        seconds: 60,
        out: "bench-output".into(),
        backdrop: WindowBackgroundAppearance::Opaque,
        effects: false,
    };
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().unwrap_or_else(|| panic!("{arg} 缺少参数值"));
        match arg.as_str() {
            "--bench" => options.bench = Some(value()),
            "--turns" => options.turns = value().parse().expect("--turns 需要整数"),
            "--seconds" => options.seconds = value().parse().expect("--seconds 需要整数"),
            "--out" => options.out = value().into(),
            "--effects" => options.effects = true,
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

/// `--effects`：供人看的演示，特效全开，卡片轮流进出场。
async fn demo(view: Entity<ChatView>, cx: &mut AsyncApp) {
    view.update(cx, |view, _| view.effects.set(effects::Switches::ALL));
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
            let effects = options.effects || options.bench.as_deref() == Some("effects");
            let translucent = options.backdrop != WindowBackgroundAppearance::Opaque;
            if effects || translucent {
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
            let mut window_options = WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                    None,
                    size(px(1200.), px(860.)),
                    cx,
                ))),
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
                    None if effects => demo(view, cx).await,
                    None => {}
                    Some("frames" | "effects") => window
                        .update(cx, |_, window, cx| {
                            bench::frames(view, turns, effects, out, window, cx)
                        })
                        .expect("window closed"),
                    Some("startup") => {
                        bench::startup(turns, out, frames.expect("enabled above"), cx).await
                    }
                    Some("idle") => bench::idle(view, turns, options.seconds, out, cx).await,
                    Some("input") => bench::input(view, window, out, cx).await,
                    Some(other) => panic!("未知基准 {other}"),
                }
            })
            .detach();
        });
}
