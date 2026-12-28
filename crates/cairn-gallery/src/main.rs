//! 组件陈列页：开发时用来看每个组件的全部状态、重播动作、切换减少动效。
//! 不进发布包：`cargo build --release` 只构建主程序。
//!
//! ```text
//! cargo run -p cairn-gallery
//! cargo run -p cairn-gallery -- --page motions
//! cargo run --release -p cairn-gallery -- --count-frames
//! cargo run --release -p cairn-gallery -- --bench 结果.json
//! ```

mod bench;
mod copy;
mod frames;
mod gallery;
mod logger;
mod pages;
mod present;

use std::path::PathBuf;
use std::time::Duration;

use cairn_ui::aurora::{self, Aurora, Scene, TierSetting};
use cairn_ui::theme::aurora::{AuroraState, Tier};
use cairn_ui::theme::{self, ReduceMotion};
use gpui_kit::{AppContext as _, Bounds, TitlebarOptions, WindowBounds, WindowOptions, px, size};

use bench::Bench;
use gallery::Gallery;
use pages::Page;

#[derive(Debug, Default, PartialEq)]
struct Options {
    page: Page,
    reduce_motion: ReduceMotion,
    tier: TierSetting,
    /// 打开时极光是哪种状态
    state: Option<AuroraState>,
    /// 逐页数静止时的重画次数，数完退出
    count_frames: bool,
    /// 实测极光的性能，把结果写到这个文件，然后退出
    bench: Option<PathBuf>,
    /// 压上越来越多的贴图，看从哪里开始漏刷新，然后退出
    sweep: Option<PathBuf>,
    /// 静置这么久再换状态，看会不会误降档；结果写到后面的文件，然后退出
    rest: Option<(Duration, PathBuf)>,
}

fn options(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut options = Options::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let mut value = || args.next().ok_or(format!("{arg} 后面少了一个值"));
        match arg.as_str() {
            "--page" => {
                let slug = value()?;
                let page = Page::ALL.into_iter().find(|page| page.slug() == slug);
                options.page = page.ok_or(format!("没有这一页：{slug}"))?;
            }
            "--reduce-motion" => {
                options.reduce_motion = match value()?.as_str() {
                    "system" => ReduceMotion::System,
                    "on" => ReduceMotion::On,
                    "off" => ReduceMotion::Off,
                    other => return Err(format!("只能是 system、on、off，不能是 {other}")),
                };
            }
            "--tier" => {
                options.tier = match value()?.as_str() {
                    "auto" => TierSetting::Auto,
                    "full" => TierSetting::Fixed(Tier::Full),
                    "lite" => TierSetting::Fixed(Tier::Lite),
                    "static" => TierSetting::Fixed(Tier::Static),
                    other => {
                        return Err(format!("只能是 auto、full、lite、static，不能是 {other}"));
                    }
                };
            }
            "--state" => {
                options.state = Some(match value()?.as_str() {
                    "idle" => AuroraState::Idle,
                    "work" => AuroraState::Work,
                    "ask" => AuroraState::Ask,
                    "done" => AuroraState::Done,
                    "new" => AuroraState::NewSession,
                    other => {
                        return Err(format!("只能是 idle、work、ask、done、new，不能是 {other}"));
                    }
                });
            }
            "--count-frames" => options.count_frames = true,
            "--bench" => options.bench = Some(value()?.into()),
            "--sweep" => options.sweep = Some(value()?.into()),
            "--rest" => {
                let seconds = value()?;
                let seconds = seconds.parse();
                let seconds = seconds.map_err(|_| "--rest 后面要写秒数".to_owned())?;
                options.rest = Some((Duration::from_secs(seconds), value()?.into()));
            }
            _ => return Err(format!("不认识的参数：{arg}")),
        }
    }
    Ok(options)
}

fn main() {
    let options = match options(std::env::args().skip(1)) {
        Ok(options) => options,
        Err(reason) => {
            eprintln!("{reason}\n{}", copy::USAGE);
            std::process::exit(2);
        }
    };
    logger::install();
    let measuring = options.bench.is_some() || options.sweep.is_some() || options.rest.is_some();
    if measuring {
        present::install();
    }
    let app = gpui_kit::application().with_assets(gpui_kit::assets::Assets);
    app.run(move |cx| {
        gpui_kit::init(cx);
        theme::init(cx);
        theme::set_reduce_motion_setting(options.reduce_motion, cx);
        aurora::set_tier_setting(options.tier, cx);
        aurora::init(cx);
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();

        let bounds = Bounds::centered(None, size(px(1400.), px(900.)), cx);
        let window = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(1120.), px(640.))),
            titlebar: Some(TitlebarOptions {
                title: Some(copy::WINDOW_TITLE.into()),
                ..Default::default()
            }),
            // 默认会把失去焦点的窗口限到 30 帧，数帧时会看错
            inactive_frame_interval: None,
            ..Default::default()
        };
        let scene = Scene {
            state: options.state.unwrap_or(pages::aurora::START.state),
            ..pages::aurora::START
        };
        let opened = gpui_kit::open_window(window, cx, move |window, cx| {
            let gallery = cx.new(|cx| Gallery::new(options.page, window, cx));
            let aurora = cx.new(|cx| {
                theme::follow_system_settings(window, cx);
                Aurora::new(gallery.clone(), scene, cx)
            });
            gallery.update(cx, |gallery, cx| gallery.attach(&aurora, cx));
            aurora
        });
        cx.activate(true);
        cx.spawn(async move |cx| {
            let (window, aurora) = opened.await.expect("打开窗口失败");
            let content = aurora.read_with(cx, |aurora, _| aurora.content().clone());
            let gallery = content.downcast::<Gallery>().expect("最外层包着陈列页");
            let checking = options.count_frames || measuring;
            if options.count_frames {
                frames::report(window, gallery.clone(), &aurora, cx).await;
            }
            if measuring {
                let page = gallery.update(cx, |gallery, cx| {
                    gallery.open(Page::Aurora, cx);
                    gallery.aurora_page()
                });
                let bench = Bench::new(window, page, aurora, cx);
                if let Some(out) = options.bench {
                    bench.run(out, cx).await;
                }
                if let Some(out) = options.sweep {
                    bench.sweep(out, cx).await;
                }
                if let Some((rest, out)) = options.rest {
                    bench.rest(rest, out, cx).await;
                }
            }
            if checking {
                cx.update(|cx| cx.quit());
            }
        })
        .detach();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Options, String> {
        options(args.iter().map(ToString::to_string))
    }

    #[test]
    fn reads_the_command_line() {
        assert_eq!(parse(&[]), Ok(Options::default()));
        for page in Page::ALL {
            assert_eq!(parse(&["--page", page.slug()]).unwrap().page, page);
        }
        let on = parse(&["--reduce-motion", "on", "--count-frames"]).unwrap();
        assert_eq!(on.reduce_motion, ReduceMotion::On);
        assert!(on.count_frames);
        assert_eq!(on.tier, TierSetting::Fixed(Tier::Full));
        let ask = parse(&["--state", "ask"]).unwrap();
        assert_eq!(ask.state, Some(AuroraState::Ask));
        let auto = parse(&["--tier", "auto", "--rest", "300", "rest.json"]).unwrap();
        assert_eq!(auto.tier, TierSetting::Auto);
        let rest = (Duration::from_secs(300), PathBuf::from("rest.json"));
        assert_eq!(auto.rest, Some(rest));
    }

    #[test]
    fn rejects_what_it_does_not_know() {
        for args in [
            &["--page"][..],
            &["--page", "nope"],
            &["--reduce-motion", "maybe"],
            &["--what"],
            &["--tier", "ultra"],
            &["--state", "asleep"],
            &["--rest", "soon", "rest.json"],
            &["--rest", "300"],
        ] {
            assert!(parse(args).is_err(), "{args:?}");
        }
    }
}
