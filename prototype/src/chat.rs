//! 消息流 + 输入框。虚拟滚动直接用 GPUI 的 `list`（gpui-kit 的 MessageScroller 也是包了它），
//! 因为基准要读取每一行的位置，而 MessageScroller 不暴露这些。

use std::{
    collections::HashMap,
    ops::Range,
    time::{Duration, Instant},
};

use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Entity, FollowMode, FontWeight, Hsla, IntoElement,
    ListAlignment, ListOffset, ListState, Render, Rgba, Subscription, Window,
    component::{
        ActiveTheme as _,
        input::{InputEvent, Textarea, TextareaState},
        text::{RangeHighlight, TextView, TextViewState},
    },
    div, list,
    prelude::*,
    px, rgb, transparent_black,
};

use crate::{
    aurora,
    effects::Effects,
    session::{self, Rng, Row},
};

/// 新到的文字从绿色冷却到正文色要多久
const COOLING: Duration = Duration::from_millis(900);
/// 跳转前要先备好的行数：从目标行往下，足够铺满一屏
const PREPARED_ROWS: usize = 24;
/// 语法高亮在每种语言第一次出现时要在主线程上编译一次规则，所以启动后逐帧提前做掉
const LANGUAGES: [&str; 5] = ["rust", "typescript", "python", "bash", "json"];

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
    rendered_once: bool,
    unwarmed: Vec<&'static str>,
    pending_jump: Option<ListOffset>,
    /// 还没冷却完的文字：在渲染文本里的范围、到达时刻
    arrivals: Vec<(Range<usize>, Instant)>,
    arrived: usize,
    pub rejected_colors: usize,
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
            rendered_once: false,
            unwarmed: LANGUAGES.into(),
            pending_jump: None,
            arrivals: Vec::new(),
            arrived: 0,
            rejected_colors: 0,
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
        self.arrivals.clear();
        self.arrived = 0;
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
        self.cool(cx);
        true
    }

    /// 给刚到的文字上色；每帧调用，颜色随到达后的时间变化。
    pub fn cool(&mut self, cx: &mut Context<Self>) {
        let Some(stream) = self.stream.as_ref().filter(|_| self.effects.on.cooling) else {
            return;
        };
        let state = self.markdown[&stream.row].clone();
        let (hot, cold) = (rgb(aurora::ADVANCING), rgb(aurora::TEXT));
        let rejected = state.update(cx, |state, cx| {
            let text = state.rendered_text();
            let text = text.as_str();
            // 渲染文本总以换行收尾，它会随着追加后移，不能算进已到达的部分
            let length = text.trim_end().len();
            if length > self.arrived {
                self.arrivals.push((self.arrived..length, Instant::now()));
            }
            self.arrived = length;
            self.arrivals
                .retain(|(range, at)| at.elapsed() < COOLING && range.start < length);
            let colors = self.arrivals.iter().map(|(range, at)| {
                let t = at.elapsed().as_secs_f32() / COOLING.as_secs_f32();
                let mix = |from: f32, to: f32| from + (to - from) * t;
                let color = Hsla::from(Rgba {
                    r: mix(hot.r, cold.r),
                    g: mix(hot.g, cold.g),
                    b: mix(hot.b, cold.b),
                    a: 1.,
                });
                // 标记补全（如 `**` 闭合）会让渲染文本变短，旧的范围可能落在半个字上
                let start = text.floor_char_boundary(range.start);
                let end = text.ceil_char_boundary(range.end.min(length));
                RangeHighlight::new(start..end, transparent_black()).with_foreground(color)
            });
            state.set_range_highlights(colors, cx).is_err()
        });
        self.rejected_colors += usize::from(rejected);
    }

    /// 跳到某处。超过 4 KiB 的回答在后台解析，没解析完时行高是假的，
    /// 所以先把目标附近的行备好，由 [`Self::finish_jump`] 等它们都解析完再动。
    pub fn jump_to(&mut self, target: ListOffset, cx: &mut Context<Self>) {
        let end = (target.item_ix + PREPARED_ROWS).min(self.rows.len());
        for row in target.item_ix..end {
            if matches!(self.rows[row], Row::Assistant(_)) {
                self.markdown_state(row, cx);
            }
        }
        self.pending_jump = Some(target);
    }

    pub fn is_jumping(&self) -> bool {
        self.pending_jump.is_some()
    }

    /// 备好了就跳过去并返回 true；每帧调用。
    pub fn finish_jump(&mut self, cx: &App) -> bool {
        let Some(target) = self.pending_jump else {
            return false;
        };
        let waiting = (target.item_ix..target.item_ix + PREPARED_ROWS).any(|row| {
            self.markdown
                .get(&row)
                .is_some_and(|state| state.read(cx).is_parsing())
        });
        if waiting {
            return false;
        }
        self.pending_jump = None;
        self.list.scroll_to(target);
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
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // 一帧编译一种语言。第一帧不做，免得拖慢首屏。
        let warming = self
            .rendered_once
            .then(|| self.unwarmed.pop())
            .flatten()
            .map(|language| {
                let sample = format!("```{language}\nx\n```");
                let state = cx.new(|cx| TextViewState::markdown(&sample, cx));
                div()
                    .absolute()
                    .size_0()
                    .overflow_hidden()
                    .child(TextView::new(&state))
            });
        self.rendered_once = true;
        if !self.unwarmed.is_empty() {
            window.request_animation_frame();
        }
        let render_row = cx.processor(|this, index: usize, _, cx| this.render_row(index, cx));
        let on = self.effects.on;
        let background = cx.theme().tokens.background;
        let conversation = div()
            .size_full()
            .relative()
            .flex()
            .flex_col()
            .when(!on.scene, |this| this.bg(background))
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
            .children(warming);
        if !on.scene {
            return conversation.into_any_element();
        }
        let layers = aurora::layers(
            &self.effects.curtains,
            on.layers,
            self.effects.moving,
            window.viewport_size(),
        );
        aurora::frame(layers, conversation.text_color(rgb(aurora::TEXT)))
    }
}
