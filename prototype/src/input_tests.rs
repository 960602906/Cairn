//! 输入法协议层的自动检查：不经过真实输入法，直接调用 GPUI 交给系统的那套接口。
//! 候选窗、下划线的观感仍要人手确认，见 README 的手测清单。

use gpui_kit::{
    AppContext as _, ElementInputHandler, Entity, InputHandler as _, TestAppContext, Window,
    WindowOptions, component::input::TextareaState, test::TestWindowExt as _,
};

use crate::chat::ChatView;

fn handler(
    composer: &Entity<TextareaState>,
    window: &Window,
) -> ElementInputHandler<TextareaState> {
    let id: gpui_kit::ElementId = ("input", composer.entity_id()).into();
    ElementInputHandler::new(window.find(id).bounds(), composer.clone())
}

#[gpui_kit::test]
async fn pinyin_composition_commits_and_grows(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let (window, view) = cx
        .update(|cx| {
            gpui_kit::open_window(WindowOptions::default(), cx, |window, cx| {
                cx.new(|cx| ChatView::new(3, window, cx))
            })
        })
        .await
        .unwrap();
    let composer = view.read_with(cx, |view, _| view.composer.clone());

    let (one_line, rows) = cx
        .update_window(window, |_, window, cx| {
            composer.update(cx, |state, cx| state.focus(window, cx));
            window.render_frame(cx);
            let height = |window: &Window| {
                let id: gpui_kit::ElementId = ("input", composer.entity_id()).into();
                window.find(id).bounds().size.height
            };
            let one_line = height(window);

            // 组合态：拼音可反复替换，处于标记状态，且不触发发送
            let mut ime = handler(&composer, window);
            for preedit in ["n", "ni", "ni'hao"] {
                ime.replace_and_mark_text_in_range(None, preedit, None, window, cx);
                window.render_frame(cx);
            }
            assert_eq!(composer.read(cx).value().as_ref(), "ni'hao");
            assert_eq!(ime.marked_text_range(window, cx), Some(0..6));

            // 组合态里能取到光标位置，候选窗靠它定位
            let start = ime.bounds_for_range(0..0, window, cx).unwrap();
            let end = ime.bounds_for_range(6..6, window, cx).unwrap();
            assert!(end.origin.x > start.origin.x);

            // 上屏：拼音被汉字替换，标记清除
            ime.replace_text_in_range(None, "你好", window, cx);
            window.render_frame(cx);
            assert_eq!(composer.read(cx).value().as_ref(), "你好");
            assert_eq!(ime.marked_text_range(window, cx), None);

            // Shift+Enter 换行并增高；到上限后不再增高
            window.press("shift-enter", cx);
            window.render_frame(cx);
            assert_eq!(composer.read(cx).value().as_ref(), "你好\n");
            let two_lines = height(window);
            assert!(two_lines > one_line);
            for _ in 0..8 {
                window.press("shift-enter", cx);
            }
            window.render_frame(cx);
            let ten_lines = height(window);
            assert!(ten_lines > two_lines);
            for _ in 0..5 {
                window.press("shift-enter", cx);
            }
            window.render_frame(cx);
            assert_eq!(height(window), ten_lines);

            window.press("enter", cx);
            (one_line, view.read(cx).rows.len())
        })
        .unwrap();

    // Enter 发送：清空、缩回一行、消息进入列表。订阅回调在上面的 update 结束时才触发。
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert_eq!(composer.read(cx).value().as_ref(), "");
        let id: gpui_kit::ElementId = ("input", composer.entity_id()).into();
        assert_eq!(window.find(id).bounds().size.height, one_line);
        assert_eq!(view.read(cx).rows.len(), rows + 2);
    })
    .unwrap();
}
