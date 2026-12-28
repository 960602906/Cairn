//! 陈列页的外壳：左边选页，右边是当前页，左下角是减少动效和静止计帧。

use cairn_ui::aurora::Aurora;
use cairn_ui::components::{Button, Capsule, Logo, Panel, PanelKind, Segmented};
use cairn_ui::theme::{
    ReduceMotion, TextRoleExt as _, color, layout, reduce_motion_setting,
    set_reduce_motion_setting, space, text,
};
use gpui_kit::component::IconName;
use gpui_kit::prelude::*;
use gpui_kit::{AnyView, Context, Entity, ScrollHandle, Task, Window, div, px};

use crate::pages::{
    Page, aurora::AuroraPage, brand::Brand, caption, corners::Corners, label, motions::Motions,
    selection::Selection, states::States,
};
use crate::{copy, frames};

pub struct Gallery {
    page: Page,
    views: [AnyView; Page::ALL.len()],
    scrolls: [ScrollHandle; Page::ALL.len()],
    motions: Entity<Motions>,
    selection: Entity<Selection>,
    aurora: Entity<AuroraPage>,
    counting: Counting,
}

/// 静止计帧进行到哪一步
enum Counting {
    Idle,
    /// 丢掉这个任务就会停下来
    Running(#[expect(dead_code, reason = "只为了让任务活着")] Task<()>),
    Done(usize),
}

impl Gallery {
    pub fn new(page: Page, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let motions = cx.new(|_| Motions::new());
        let selection = cx.new(|cx| Selection::new(window, cx));
        let aurora = cx.new(|_| AuroraPage::new());
        Self {
            page,
            views: [
                cx.new(|cx| States::new(window, cx)).into(),
                motions.clone().into(),
                cx.new(|_| Corners::new()).into(),
                selection.clone().into(),
                cx.new(|_| Brand::new()).into(),
                aurora.clone().into(),
            ],
            scrolls: std::array::from_fn(|_| ScrollHandle::new()),
            motions,
            selection,
            aurora,
            counting: Counting::Idle,
        }
    }

    /// 窗口的最外层是极光，它包着陈列页；极光页要拿到它才能操作
    pub fn attach(&mut self, aurora: &Entity<Aurora>, cx: &mut Context<Self>) {
        self.aurora.update(cx, |page, cx| page.attach(aurora, cx));
    }

    pub fn aurora_page(&self) -> Entity<AuroraPage> {
        self.aurora.clone()
    }

    pub fn open(&mut self, page: Page, cx: &mut Context<Self>) {
        self.page = page;
        cx.notify();
    }

    /// 把光标放进选区颜色页的输入框
    pub fn focus_field(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.selection.update(cx, |page, cx| page.focus(window, cx));
    }

    /// 让一条弧线一直转，给计帧当对照
    pub fn keep_running(&mut self, cx: &mut Context<Self>) {
        self.motions.update(cx, Motions::keep_running);
    }

    fn count_frames(&mut self, cx: &mut Context<Self>) {
        let task = cx.spawn(async move |this, cx| {
            let draws = frames::count_draws(frames::SETTLE, frames::WINDOW, cx).await;
            this.update(cx, |this, cx| {
                this.counting = Counting::Done(draws);
                cx.notify();
            })
            .ok();
        });
        self.counting = Counting::Running(task);
        cx.notify();
    }

    fn navigation(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let mut pages = Vec::new();
        for page in Page::ALL {
            pages.push(nav_item(page, page == self.page, cx).into_any_element());
        }
        Panel::new("navigation")
            .kind(PanelKind::Side)
            .w(layout::SESSIONS_WIDTH)
            .h_full()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .size_full()
                    .py(space::SM)
                    .child(
                        side_note(copy::PAGES, cx)
                            .px(space::MD)
                            .pb(space::UNIT * 1.5),
                    )
                    .child(div().flex().flex_col().gap(px(2.)).children(pages))
                    .child(div().flex_1())
                    .child(self.reduce_motion(cx))
                    .child(self.frame_counter(cx)),
            )
    }

    fn reduce_motion(&self, cx: &mut Context<Self>) -> impl IntoElement {
        use copy::reduce_motion as copy;
        const SETTINGS: [ReduceMotion; 3] =
            [ReduceMotion::System, ReduceMotion::On, ReduceMotion::Off];
        let setting = reduce_motion_setting(cx);
        let selected = SETTINGS.iter().position(|item| *item == setting);
        let state = if cx.reduce_motion() {
            copy::REDUCED
        } else {
            copy::FULL
        };
        side_group(cx)
            .child(label(copy::TITLE, cx))
            .child(
                Segmented::new("reduce-motion", copy::TITLE, copy::OPTIONS)
                    .selected(selected.unwrap_or_default())
                    .on_select(|index, window, cx| {
                        set_reduce_motion_setting(SETTINGS[index], cx);
                        window.refresh();
                    }),
            )
            .child(side_note(state, cx))
    }

    fn frame_counter(&self, cx: &mut Context<Self>) -> impl IntoElement {
        use copy::frames as copy;
        let running = matches!(self.counting, Counting::Running(_));
        let note = match self.counting {
            Counting::Idle => side_note(copy::IDLE, cx),
            Counting::Running(_) => side_note(copy::RUNNING, cx).text_color(color::WORK),
            Counting::Done(draws) => side_note(copy::result(draws), cx).text_color(color::TEXT),
        };
        side_group(cx)
            .child(label(copy::TITLE, cx))
            .child(
                Button::new("count-frames", copy::START)
                    .small()
                    .icon(IconName::Play)
                    .disabled(running)
                    .on_click(cx.listener(|this, _, _, cx| this.count_frames(cx))),
            )
            .child(note)
    }

    fn header(&self) -> impl IntoElement {
        div()
            .flex()
            .flex_none()
            .items_center()
            .gap(space::SM)
            .h(layout::TITLE_BAR_HEIGHT)
            .child(
                Capsule::new("brand", copy::BRAND)
                    .title()
                    .leading(Logo::new("brand-logo", layout::TITLE_BAR_LOGO)),
            )
            .child(
                Capsule::new("title", self.page.title())
                    .title()
                    .subtitle(self.page.summary()),
            )
    }
}

fn nav_item(page: Page, current: bool, cx: &mut Context<Gallery>) -> impl IntoElement {
    use cairn_ui::components::ListRow;
    ListRow::new(page.slug(), page.title(), page.summary())
        .mark(if current {
            cairn_ui::components::Mark::Work
        } else {
            cairn_ui::components::Mark::Idle
        })
        .current(current)
        .on_click(cx.listener(move |this, _, _, cx| this.open(page, cx)))
}

/// 两侧栏更透，次要文字要用更亮的一档
fn side_note(content: impl Into<gpui_kit::SharedString>, cx: &gpui_kit::App) -> gpui_kit::Div {
    caption(content, cx).text_color(color::TEXT_3_SIDE)
}

fn side_group(_: &gpui_kit::App) -> gpui_kit::Div {
    div()
        .flex()
        .flex_col()
        .items_start()
        .gap(space::SM)
        .mx(space::UNIT * 0.5)
        .px(space::SM)
        .py(space::LG)
        .border_t_1()
        .border_color(color::LINE)
}

impl Render for Gallery {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let index = self.page as usize;
        let view = self.views[index].clone();
        // 极光页要让出天空，不垫面板
        let content = if self.page == Page::Aurora {
            div()
                .flex_1()
                .min_w_0()
                .h_full()
                .child(view)
                .into_any_element()
        } else {
            Panel::new(("page", index))
                .inset(space::SM)
                .scroll(&self.scrolls[index])
                .flex_1()
                .min_w_0()
                .h_full()
                // 滚动区会把超出去的光晕切掉，所以留白放在里面
                .child(div().px(space::LG).py(space::XL).child(view))
                .into_any_element()
        };

        // 底色和极光由最外层的 `Aurora` 画
        div()
            .size_full()
            .text_role(text::UI, cx)
            .text_color(color::TEXT)
            .child(
                div()
                    .relative()
                    .flex()
                    .flex_col()
                    .size_full()
                    .px(layout::WINDOW_PADDING)
                    .pb(layout::WINDOW_PADDING)
                    .child(self.header())
                    .child(
                        div()
                            .flex()
                            .flex_1()
                            .min_h_0()
                            .gap(layout::COLUMN_GAP)
                            .child(self.navigation(cx))
                            .child(content),
                    ),
            )
    }
}
