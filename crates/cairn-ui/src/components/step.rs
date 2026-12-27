use std::time::Duration;

use gpui_kit::component::{Icon, IconName};
use gpui_kit::prelude::*;
use gpui_kit::{
    App, ClickEvent, Div, ElementId, Hsla, PathBuilder, Pixels, SharedString, Window, base, canvas,
    div, px,
};

use crate::theme::color::{self, mix};
use crate::theme::control::{disabled, node, step};
use crate::theme::{TextRoleExt as _, layout, motion, radius, text as roles};

use super::effects::Effect;
use super::interaction::{ControlState, Interaction, focus_ring};
use super::paint::{Place, arc, circle, downward, draw, line, partial, stroke};
use super::playback::{cycle, progress, since_change};
use super::sweep;
use super::text;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StepStatus {
    #[default]
    Pending,
    Running,
    Done,
    Failed,
}

impl StepStatus {
    pub const ALL: [Self; 4] = [Self::Pending, Self::Running, Self::Done, Self::Failed];
}

/// 节点里画什么
#[derive(Clone, Copy, Debug, PartialEq)]
enum Drawing {
    Empty,
    /// 弧线，从这个角度开始
    Arc(f32),
    /// 减少动效时，静止的虚线弧
    DashedArc,
    /// 对勾画了多少，扩散环扩散了多少
    Check {
        drawn: f32,
        ripple: Option<f32>,
    },
    Cross {
        drawn: f32,
    },
}

/// 步骤节点：待开始是空心圈，运行中转弧线，完成描出对勾并扩散一圈，失败描出叉
#[derive(IntoElement)]
pub struct StepNode {
    id: ElementId,
    status: StepStatus,
    size: Pixels,
    frozen: bool,
}

impl StepNode {
    pub fn new(id: impl Into<ElementId>, status: StepStatus) -> Self {
        Self {
            id: id.into(),
            status,
            size: layout::TOOL_NODE,
            frozen: false,
        }
    }

    /// 默认 20，整个图形等比放大。扩散环会画到外面去，周围要留出一倍多的空
    pub fn size(mut self, size: Pixels) -> Self {
        self.size = size;
        self
    }

    /// 弧线停在原地，给陈列页的静止对照用。产品里不要用
    pub fn frozen(mut self) -> Self {
        self.frozen = true;
        self
    }

    /// 这一帧该画什么。需要继续播放时请求下一帧
    fn drawing(&self, elapsed: Option<Duration>, window: &Window, cx: &App) -> Drawing {
        match self.status {
            StepStatus::Pending => Drawing::Empty,
            StepStatus::Running if cx.reduce_motion() => Drawing::DashedArc,
            StepStatus::Running if self.frozen => Drawing::Arc(0.),
            StepStatus::Running => {
                window.request_animation_frame();
                let period = motion::STEP_SPIN.duration(cx);
                Drawing::Arc(360. * cycle(elapsed.unwrap_or_default(), period))
            }
            StepStatus::Done => Drawing::Check {
                drawn: progress(elapsed, &motion::STEP_CHECK, window, cx).unwrap_or(1.),
                ripple: progress(
                    elapsed.filter(|_| Effect::Ripple.enabled(cx)),
                    &motion::STEP_RIPPLE,
                    window,
                    cx,
                ),
            },
            StepStatus::Failed => Drawing::Cross {
                drawn: progress(elapsed, &motion::STEP_CHECK, window, cx).unwrap_or(1.),
            },
        }
    }
}

/// 第一次出现时就在运行的步骤没有"变化时刻"，弧线从出现时开始转
#[derive(Clone, Copy, PartialEq)]
struct Appeared(std::time::Instant);

impl RenderOnce for StepNode {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let part = |name: &'static str| ElementId::from((self.id.clone(), name));
        let elapsed = since_change(part("status"), self.status, window, cx);
        let elapsed = elapsed.or_else(|| {
            if self.status != StepStatus::Running {
                return None;
            }
            let now = cx.background_executor().now();
            let appeared = window.use_keyed_state(part("appeared"), cx, |_, _| Appeared(now));
            Some(now.saturating_duration_since(appeared.read(cx).0))
        });
        let drawing = self.drawing(elapsed, window, cx);
        let status = self.status;
        canvas(
            |_, _, _| {},
            move |bounds, _, window, _| {
                let place = Place {
                    origin: bounds.origin,
                    scale: bounds.size.width / layout::TOOL_NODE,
                };
                paint(place, status, drawing, window);
            },
        )
        .flex_none()
        .size(self.size)
    }
}

const CENTER: (f32, f32) = (10., 10.);

fn paint(place: Place, status: StepStatus, drawing: Drawing, window: &mut Window) {
    let border = match status {
        StepStatus::Pending => node::PENDING_BORDER,
        StepStatus::Running => node::RUNNING_BORDER,
        StepStatus::Done => node::DONE_BORDER,
        StepStatus::Failed => node::FAILED_BORDER,
    };
    let mut fill = PathBuilder::fill();
    circle(&mut fill, place, CENTER, node::RADIUS);
    draw(fill, node::FILL, window);
    let mut outline = stroke(place.length(node::STROKE));
    circle(&mut outline, place, CENTER, node::RADIUS);
    draw(outline, border, window);

    let spin = |mut path: PathBuilder, start, sweep, window: &mut Window| {
        arc(&mut path, place, CENTER, node::RADIUS, start, sweep);
        draw(path, color::WORK, window);
    };
    let mark = |points: &[(f32, f32)], color: Hsla, window: &mut Window| {
        // 只有一个点时没有线可画，圆头描边会留下一个小圆点
        if points.len() > 1 {
            let mut path = stroke(place.length(node::MARK_STROKE));
            line(&mut path, place, points);
            draw(path, color, window);
        }
    };
    match drawing {
        Drawing::Empty => {}
        Drawing::Arc(start) => {
            spin(
                stroke(place.length(node::ARC_STROKE)),
                start,
                node::ARC,
                window,
            );
        }
        Drawing::DashedArc => {
            let dash = node::DASH.map(|length| place.length(length));
            let path = PathBuilder::stroke(place.length(node::ARC_STROKE)).dash_array(&dash);
            spin(path, 0., 3. * node::ARC, window);
        }
        Drawing::Check { drawn, ripple } => {
            mark(&partial(&node::CHECK, drawn), color::WORK, window);
            if let Some(t) = ripple {
                let [from, to] = node::RIPPLE_RADIUS;
                let mut path = stroke(place.length(node::RIPPLE_STROKE));
                circle(&mut path, place, CENTER, from + (to - from) * t);
                let color = color::WORK.opacity(node::RIPPLE_OPACITY * (1. - t));
                draw(path, color, window);
            }
        }
        Drawing::Cross { drawn } => {
            // 两笔依次画
            for (index, line) in node::CROSS.iter().enumerate() {
                let drawn = drawn * 2. - index as f32;
                mark(&partial(line, drawn), color::REMOVED_TEXT, window);
            }
        }
    }
}

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App)>;

/// 工具行：左边是竖线和节点，右边是动作、目标和用时
#[derive(IntoElement)]
pub struct StepRow {
    id: ElementId,
    status: StepStatus,
    verb: SharedString,
    target: SharedString,
    meta: Option<SharedString>,
    icon: Option<IconName>,
    last: bool,
    disabled: bool,
    preview: Option<ControlState>,
    on_click: Option<ClickHandler>,
}

impl StepRow {
    /// 例如动作"读取"，目标 `src/sync/cursor.rs`
    pub fn new(
        id: impl Into<ElementId>,
        status: StepStatus,
        verb: impl Into<SharedString>,
        target: impl Into<SharedString>,
    ) -> Self {
        Self {
            id: id.into(),
            status,
            verb: verb.into(),
            target: target.into(),
            meta: None,
            icon: None,
            last: false,
            disabled: false,
            preview: None,
            on_click: None,
        }
    }

    /// 完成后写在右侧，例如用时。运行中、失败时自动换成对应的文字
    pub fn meta(mut self, meta: impl Into<SharedString>) -> Self {
        self.meta = Some(meta.into());
        self
    }

    pub fn icon(mut self, icon: IconName) -> Self {
        self.icon = Some(icon);
        self
    }

    /// 后面没有别的行，竖线到这里为止
    pub fn last(mut self) -> Self {
        self.last = true;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn preview(mut self, state: impl Into<Option<ControlState>>) -> Self {
        self.preview = state.into();
        self
    }

    pub fn on_click(
        mut self,
        handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_click = Some(Box::new(handler));
        self
    }
}

/// 右侧的说明文字
fn meta(status: StepStatus, given: Option<SharedString>) -> Option<SharedString> {
    match status {
        StepStatus::Pending => Some(text::PENDING.into()),
        StepStatus::Running => Some(text::RUNNING.into()),
        StepStatus::Failed => Some(given.unwrap_or_else(|| text::FAILED.into())),
        StepStatus::Done => given,
    }
}

impl RenderOnce for StepRow {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let state = Interaction::new(&self.id, self.preview, self.disabled, window, cx);
        let part = |name: &'static str| ElementId::from((self.id.clone(), name));
        let elapsed = since_change(part("row"), self.status, window, cx);
        // 刚开始运行时淡入，竖线从上往下长
        let entering = elapsed.filter(|_| self.status == StepStatus::Running);
        let entered = progress(entering, &motion::STEP_ENTER, window, cx).unwrap_or(1.);
        let running = self.status == StepStatus::Running;
        let frozen = !state.live;

        let accent = |normal: Hsla| match self.status {
            _ if state.disabled => disabled::TEXT,
            StepStatus::Running => color::WORK,
            StepStatus::Pending => color::TEXT_3,
            _ => normal,
        };
        let target = match self.status {
            _ if state.disabled => disabled::TEXT,
            StepStatus::Pending => color::TEXT_3,
            _ => mix(color::TEXT, step::TARGET_HOVER, state.hover),
        };
        let meta_color = match self.status {
            StepStatus::Failed if !state.disabled => color::REMOVED_TEXT,
            _ => accent(color::TEXT_3),
        };
        let pressed = mix(color::HOVER.opacity(0.), color::HOVER, state.press);

        let mut spinner = StepNode::new(part("node"), self.status);
        spinner.frozen = frozen;
        let gutter = div()
            .absolute()
            .left_0()
            .top_0()
            .h(if self.last {
                layout::TOOL_ROW_HEIGHT
            } else {
                layout::TOOL_ROW_PITCH
            })
            .w(layout::TOOL_ROW_INDENT)
            .child(
                div()
                    .absolute()
                    .left(layout::TOOL_LINE_X)
                    .top_0()
                    .w(step::LINE_WIDTH)
                    .h(gpui_kit::relative(entered))
                    .bg(step::LINE),
            )
            .when(running && !frozen, |this| {
                this.children(comet(elapsed, window, cx))
            })
            .child(
                div()
                    .absolute()
                    .left(step::NODE_X)
                    .top(step::NODE_Y)
                    .child(spinner),
            );

        let content = div()
            .relative()
            .flex()
            .items_center()
            .gap_2()
            .w_full()
            .h(layout::TOOL_ROW_HEIGHT)
            .pr_2()
            .rounded(radius::KEYCAP)
            .bg(pressed)
            .opacity(entered)
            .text_role(roles::UI, cx)
            .when_some(self.icon, |this, icon| {
                this.child(Icon::new(icon).size_4().text_color(accent(color::TEXT_3)))
            })
            .child(
                div()
                    .flex_none()
                    .text_color(accent(color::TEXT_2))
                    .child(self.verb.clone()),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_role(roles::CODE, cx)
                    .text_color(target)
                    .child(self.target.clone()),
            )
            .when_some(meta(self.status, self.meta), |this, meta| {
                this.child(
                    div()
                        .flex_none()
                        .text_size(roles::CAPTION.size)
                        .text_color(meta_color)
                        .child(meta),
                )
            })
            .child(sweep::light(
                sweep::Kind::Step,
                elapsed.filter(|_| self.status == StepStatus::Done),
                window,
                cx,
            ))
            .when(state.focused, |this| this.child(focus_ring(radius::KEYCAP)));

        let label = format!("{} {}", self.verb, self.target);
        let base = base::Button::new(self.id)
            .relative()
            .w_full()
            .h(layout::TOOL_ROW_HEIGHT)
            .pl(layout::TOOL_ROW_INDENT)
            .child(gutter)
            .child(content);
        let Some(on_click) = self.on_click.filter(|_| state.live) else {
            return base.focusable(false);
        };
        state
            .listen(base)
            .accessibility_label(label)
            .disabled(state.disabled)
            .track_focus(&state.focus)
            .when(!state.disabled, |this| this.cursor_pointer())
            .on_click(on_click)
    }
}

/// 运行中沿竖线往下跑的亮光。减少动效时没有
fn comet(elapsed: Option<Duration>, window: &Window, cx: &App) -> Option<Div> {
    if cx.reduce_motion() {
        return None;
    }
    window.request_animation_frame();
    let t = cycle(elapsed.unwrap_or_default(), motion::STEP_SPIN.duration(cx));
    let [from, to] = step::COMET_RANGE;
    let clip = div().absolute().inset_0().overflow_hidden();
    Some(
        clip.child(
            div()
                .absolute()
                .left(step::COMET_X)
                .top(px(from + (to - from) * t))
                .w(step::COMET_WIDTH)
                .h(step::COMET_HEIGHT)
                .rounded(step::COMET_WIDTH / 2.)
                .bg(downward([step::COMET.opacity(0.), step::COMET])),
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 状态不能只靠颜色区分：没给文字的状态也要有说明
    #[test]
    fn every_unfinished_status_is_written_out() {
        for status in StepStatus::ALL {
            let written = meta(status, None).is_some();
            assert_eq!(written, status != StepStatus::Done, "{status:?}");
        }
        let time = || Some(SharedString::from("0.4 秒"));
        assert_eq!(meta(StepStatus::Done, time()), time());
        // 还在运行时，上一次的用时不能留在上面
        assert_eq!(meta(StepStatus::Running, time()).unwrap(), text::RUNNING);
    }
}
