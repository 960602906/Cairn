//! 组件陈列页：开发时用来看每个组件的全部状态、重播动作、切换减少动效。
//! 不进发布包：`cargo build --release` 只构建主程序。
//!
//! ```text
//! cargo run -p cairn-gallery
//! cargo run -p cairn-gallery -- --page motions
//! cargo run --release -p cairn-gallery -- --count-frames
//! ```

mod backdrop;
mod copy;
mod frames;
mod gallery;
mod pages;

use cairn_ui::theme::{self, ReduceMotion};
use gpui_kit::{AppContext as _, Bounds, TitlebarOptions, WindowBounds, WindowOptions, px, size};

use gallery::Gallery;
use pages::Page;

#[derive(Debug, Default, PartialEq)]
struct Options {
    page: Page,
    reduce_motion: ReduceMotion,
    /// 逐页数静止时的重画次数，数完退出
    count_frames: bool,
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
            "--count-frames" => options.count_frames = true,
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
    let app = gpui_kit::application().with_assets(gpui_kit::assets::Assets);
    app.run(move |cx| {
        gpui_kit::init(cx);
        theme::init(cx);
        theme::set_reduce_motion_setting(options.reduce_motion, cx);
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
        let opened = gpui_kit::open_window(window, cx, move |window, cx| {
            cx.new(|cx| {
                theme::follow_system_settings(window, cx);
                Gallery::new(options.page, window, cx)
            })
        });
        cx.activate(true);
        cx.spawn(async move |cx| {
            let (window, gallery) = opened.await.expect("打开窗口失败");
            if options.count_frames {
                frames::report(window, gallery, cx).await;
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
    }

    #[test]
    fn rejects_what_it_does_not_know() {
        for args in [
            &["--page"][..],
            &["--page", "nope"],
            &["--reduce-motion", "maybe"],
            &["--what"],
        ] {
            assert!(parse(args).is_err(), "{args:?}");
        }
    }
}
