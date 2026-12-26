//! 可执行文件：组装各层，打开主窗口。

// release 版不带控制台窗口；debug 版保留，方便看日志
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// 先把依赖边立好；真正用到后删掉这一行
use cairn_ui as _;
use gpui_kit::{AppContext as _, EmptyView, TitlebarOptions, WindowOptions};

fn main() {
    gpui_kit::application().run(|cx| {
        gpui_kit::init(cx);
        let options = WindowOptions {
            titlebar: Some(TitlebarOptions {
                title: Some("Cairn".into()),
                ..Default::default()
            }),
            ..Default::default()
        };
        let opened = gpui_kit::open_window(options, cx, |_, cx| cx.new(|_| EmptyView));
        cx.activate(true);
        // 窗口没开成就直接崩溃退出，不留一个看不见的进程
        cx.spawn(async move |_| {
            opened.await.expect("打开主窗口失败");
        })
        .detach();
    });
}
