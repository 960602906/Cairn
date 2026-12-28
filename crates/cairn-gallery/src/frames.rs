//! 数重画次数。GPUI 每画一次窗口就记一条 `FrameEvent::Draw`，数这个，
//! 不数系统发来的重绘消息：没有内容要画时系统也会发，但不会真的去画。

use std::time::Duration;

use cairn_ui::aurora::Aurora;
use gpui_kit::{AnyWindowHandle, AsyncApp, Entity, FrameEvent, FrameTimingCollector};

use crate::copy;
use crate::gallery::Gallery;
use crate::pages::Page;

/// 停止操作之后先等这么久，让最后一次过渡播完
pub const SETTLE: Duration = Duration::from_secs(2);
/// 数多久
pub const WINDOW: Duration = Duration::from_secs(10);

/// 等画面静下来，再数 `duration` 之内画了几次。期间不能改动界面
pub async fn count_draws(settle: Duration, duration: Duration, cx: &AsyncApp) -> usize {
    gpui_kit::profiler::set_trace_enabled(true);
    let timer = |duration| cx.background_executor().timer(duration);
    timer(settle).await;
    let mut collector = FrameTimingCollector::new();
    timer(duration).await;
    let events = collector.collect_unseen();
    let draws = events
        .iter()
        .filter(|event| matches!(event, FrameEvent::Draw(_)));
    draws.count()
}

/// 命令行里的检查：逐页数，最后让一条弧线转着再数一次，证明数法本身是有效的
pub async fn report(
    window: AnyWindowHandle,
    gallery: Entity<Gallery>,
    aurora: &Entity<Aurora>,
    cx: &mut AsyncApp,
) {
    // 极光的贴图在后台画，调试版要一秒多，画好后还会亮起来一次。等它停下来再数第一页
    while !aurora.read_with(cx, |aurora, cx| aurora.is_settled(cx)) {
        let pause = Duration::from_millis(100);
        cx.background_executor().timer(pause).await;
    }
    println!("{}", copy::frames::INTRO);
    for page in Page::ALL {
        gallery.update(cx, |gallery, cx| gallery.open(page, cx));
        let draws = count_undisturbed(window, cx).await;
        println!("{}", copy::frames::page(page.title(), draws));
    }
    gallery.update(cx, |gallery, cx| gallery.open(Page::Selection, cx));
    window
        .update(cx, |_, window, cx| {
            gallery.update(cx, |gallery, cx| gallery.focus_field(window, cx));
        })
        .ok();
    let draws = count_undisturbed(window, cx).await;
    println!("{}", copy::frames::page(copy::frames::WITH_CARET, draws));

    gallery.update(cx, |gallery, cx| {
        gallery.open(Page::Motions, cx);
        gallery.keep_running(cx);
    });
    let control = Duration::from_secs(3);
    let draws = count_draws(Duration::from_millis(500), control, cx).await;
    println!("{}", copy::frames::control(draws, control));
}

/// 数的时候有人把鼠标移进窗口，或者切换了窗口，就不算数，重来一次。
/// 五次都被打断就返回 `None`，不拿被打断的次数当结果
async fn count_undisturbed(window: AnyWindowHandle, cx: &mut AsyncApp) -> Option<usize> {
    let input = |cx: &mut AsyncApp| {
        let state = window.update(cx, |_, window, _| {
            (window.mouse_position(), window.is_window_active())
        });
        state.ok()
    };
    for _ in 0..5 {
        let before = input(cx);
        let draws = count_draws(SETTLE, WINDOW, cx).await;
        if input(cx) == before {
            return Some(draws);
        }
        println!("{}", copy::frames::disturbed(draws));
    }
    None
}
