//! 消息流 + 输入框。虚拟滚动直接用 GPUI 的 `list`（gpui-kit 的 MessageScroller 也是包了它），
//! 因为基准要读取每一行的位置，而 MessageScroller 不暴露这些。

use std::collections::HashMap;

use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Entity, FollowMode, FontWeight, IntoElement,
    ListAlignment, ListState, Render, Subscription, Window,
    component::{
        ActiveTheme as _,
        input::{InputEvent, Textarea, TextareaState},
        text::{TextView, TextViewState},
    },
    div, list,
    prelude::*,
    px,
};

use crate::{
    effects::Effects,
    session::{self, Rng, Row},
};

pub struct Stream {
    row: usize,
    text: String,
    position: usize,
}

pub struct ChatView {
    pub rows: Vec<Row>,
    /// 只为显示过的消息建立，之后一直留着，免得来回滚动时重复解析。
    markdown: HashMap<usize, Entity<TextViewState>>,
    pub list: ListState,
    pub composer: Entity<TextareaState>,
    pub stream: Option<Stream>,
    pub effects: Effects,
    _composer_events: Subscription,
}

impl ChatView {
    pub fn new(turns: usize, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let rows = session::generate(turns);
        let list = ListState::new(rows.len(), ListAlignment::Top, px(400.));
        list.set_follow_mode(FollowMode::Tail);
        let composer = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 10)
                .submit_on_enter(true)
                .placeholder("输入消息，Enter 发送，Shift+Enter 换行")
        });
        let events = cx.subscribe_in(
            &composer,
            window,
            |this, composer, event: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { shift: false, .. } = event {
                    let text = composer.read(cx).value().to_string();
                    if text.trim().is_empty() {
                        return;
                    }
                    composer.update(cx, |state, cx| state.set_value("", window, cx));
                    this.push(Row::User(text));
                    this.start_stream(6);
                    this.stream_every_frame(window, cx);
                    cx.notify();
                }
            },
        );
        Self {
            rows,
            markdown: HashMap::new(),
            list,
            composer,
            stream: None,
            effects: Effects::new(),
            _composer_events: events,
        }
    }

    pub fn push(&mut self, row: Row) {
        let end = self.rows.len();
        self.rows.push(row);
        self.list.splice(end..end, 1);
    }

    /// 追加一条空回答，之后由 [`Self::stream_chars`] 逐帧填充。
    pub fn start_stream(&mut self, blocks: usize) {
        let row = self.rows.len();
        self.push(Row::Assistant(String::new()));
        self.stream = Some(Stream {
            row,
            text: session::assistant(&mut Rng(row as u64), blocks),
            position: 0,
        });
    }

    /// 追加若干字符；内容用完则返回 false。
    pub fn stream_chars(&mut self, count: usize, cx: &mut Context<Self>) -> bool {
        let Some(stream) = self.stream.as_mut() else {
            return false;
        };
        let rest = &stream.text[stream.position..];
        let end = rest
            .char_indices()
            .nth(count)
            .map_or(rest.len(), |(index, _)| index);
        let chunk = rest[..end].to_string();
        let row = stream.row;
        stream.position += end;
        if chunk.is_empty() {
            self.stream = None;
            return false;
        }
        if let Row::Assistant(text) = &mut self.rows[row] {
            text.push_str(&chunk);
        }
        self.markdown_state(row, cx)
            .update(cx, |state, cx| state.push_str(&chunk, cx));
        self.list.remeasure_items(row..row + 1);
        true
    }

    fn stream_every_frame(&self, window: &mut Window, cx: &mut Context<Self>) {
        let this = cx.entity();
        window.on_next_frame(move |window, cx| {
            this.update(cx, |this, cx| {
                if this.stream_chars(8, cx) {
                    this.stream_every_frame(window, cx);
                }
                cx.notify();
            });
        });
    }

    fn markdown_state(&mut self, row: usize, cx: &mut App) -> Entity<TextViewState> {
        if let Some(state) = self.markdown.get(&row) {
            return state.clone();
        }
        // 流式消息的正文由 push_str 送入，这里只取历史消息的全文。
        let text = match &self.rows[row] {
            Row::Assistant(text) if self.stream.as_ref().is_none_or(|s| s.row != row) => {
                text.clone()
            }
            _ => String::new(),
        };
        let state = cx.new(|cx| TextViewState::markdown(&text, cx).selectable(true));
        self.markdown.insert(row, state.clone());
        state
    }

    pub fn markdown_views(&self) -> usize {
        self.markdown.len()
    }

    fn render_row(&mut self, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (muted, muted_text, border, success, danger, mono) = (
            theme.muted,
            theme.muted_foreground,
            theme.border,
            theme.success,
            theme.danger,
            theme.mono_font_family.clone(),
        );
        let content = match &self.rows[index] {
            Row::User(text) => div()
                .flex()
                .justify_end()
                .child(
                    div()
                        .max_w(px(560.))
                        .px_4()
                        .py_2()
                        .rounded_lg()
                        .bg(muted)
                        .child(text.clone()),
                )
                .into_any_element(),
            Row::Tool {
                name,
                target,
                output,
                ok,
            } => div()
                .border_1()
                .border_color(border)
                .rounded_md()
                .text_sm()
                .child(
                    div()
                        .flex()
                        .gap_2()
                        .px_3()
                        .py_1()
                        .child(
                            div()
                                .text_color(if *ok { success } else { danger })
                                .child(if *ok { "●" } else { "×" }),
                        )
                        .child(div().font_weight(FontWeight::SEMIBOLD).child(*name))
                        .child(div().text_color(muted_text).child(target.clone())),
                )
                .child(
                    div()
                        .px_3()
                        .py_2()
                        .border_t_1()
                        .border_color(border)
                        .font_family(mono)
                        .text_xs()
                        .text_color(muted_text)
                        .child(output.clone()),
                )
                .into_any_element(),
            Row::Assistant(_) => TextView::new(&self.markdown_state(index, cx))
                .motion(self.effects.text_motion())
                .into_any_element(),
        };
        div()
            .w_full()
            .flex()
            .justify_center()
            .child(div().w_full().max_w(px(860.)).px_6().py_2().child(content))
            .into_any_element()
    }
}

impl Render for ChatView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let render_row = cx.processor(|this, index: usize, _, cx| this.render_row(index, cx));
        div()
            .size_full()
            .relative()
            .flex()
            .flex_col()
            .bg(cx.theme().tokens.background)
            .text_color(cx.theme().foreground)
            .children(self.effects.aurora())
            .child(list(self.list.clone(), render_row).flex_1().w_full())
            .child(
                div()
                    .w_full()
                    .flex()
                    .justify_center()
                    .border_t_1()
                    .border_color(cx.theme().border)
                    .child(
                        div()
                            .w_full()
                            .max_w(px(860.))
                            .px_6()
                            .py_3()
                            .child(self.effects.composer(Textarea::new(&self.composer))),
                    ),
            )
            .children(self.effects.card_layer())
    }
}
