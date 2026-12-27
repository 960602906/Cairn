//! 可执行文件：组装各层，打开主窗口。

// release 版不带控制台窗口；debug 版保留，方便看日志
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use cairn_ui::theme;
use gpui_kit::{AppContext as _, EmptyView, TitlebarOptions, WindowOptions};

fn main() {
    gpui_kit::application().run(|cx| {
        gpui_kit::init(cx);
        // 窗口底色由 gpui-kit 的窗口根元素按主题铺
        theme::init(cx);
        let options = WindowOptions {
            titlebar: Some(TitlebarOptions {
                title: Some("Cairn".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        let opened = gpui_kit::open_window(options, cx, |window, cx| {
            cx.new(|cx| {
                theme::follow_system_settings(window, cx);
                EmptyView
            })
        });
        cx.activate(true);
        // 窗口没开成就直接崩溃退出，不留一个看不见的进程
        cx.spawn(async move |_| {
            opened.await.expect("打开主窗口失败");
        })
        .detach();
    });
}
