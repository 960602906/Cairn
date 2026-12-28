//! 极光：窗口最底层会随状态换色的光，加上窗口边缘的光和切换画面用的光幕。
//! 样子见设计规格第 5 节，降级见第 8 节。
//!
//! [`Aurora`] 是窗口的最外层，把界面包在里面。界面只管告诉它现在的状况：
//!
//! ```ignore
//! let wait = aurora.update(cx, |aurora, cx| aurora.set(Scene { state, step, view }, cx));
//! // 切换画面时，过 `wait` 再换内容，光幕正好盖住
//! ```
//!
//! 换色、平移、光幕怎么播，减少动效和当前档位怎么影响它们，都在这里面处理，调用方不用管。
//! 播完就不再请求新的一帧。

mod clock;
mod governor;
mod meter;
mod paint;
mod stage;
mod texture;
mod tier;

#[cfg(test)]
mod tests;

use std::time::{Duration, Instant};

use gpui_kit::prelude::*;
use gpui_kit::{
    AnyView, App, Context, IntoElement, PowerMode, Render, StyleRefinement, ThermalState, Window,
    div, px,
};

pub use clock::{Clock, Gpu};
pub use governor::Rung;
pub use meter::Readings;
pub use paint::still;
pub use stage::Scene;
#[cfg(test)]
pub(crate) use stage::transition;
pub use tier::{TierSetting, rung, set_tier_setting, tier, tier_setting};

use crate::theme::aurora::Tier;
use crate::theme::{color, radius};
use meter::Meter;
use paint::Textures;
use stage::{Mode, Stage};

/// 启动时调用一次，在恢复档位设置之后、打开窗口之前，越早越好：贴图在后台线程上算，
/// 要赶在第一帧之前算完。没赶上也不要紧，窗口先是底色，贴图好了再渐渐亮起来。
pub fn init(cx: &mut App) {
    Textures::allow(cx);
    tier::apply(cx);
}

/// 窗口的最外层：极光在下，界面在中间，边缘光和光幕在最上面
pub struct Aurora {
    content: AnyView,
    stage: Stage,
    /// 贴图是不是已经画过
    lit: Lit,
    meter: Meter,
    /// 开发工具要看读数，不管是不是自动档都测
    watched: bool,
    /// 第一次要用时才打开；打不开就一直是 `Some(None)`
    gpu: Option<Option<Gpu>>,
}

#[derive(PartialEq)]
enum Lit {
    /// 一帧都没画过
    New,
    /// 画过，但那时贴图还没好
    Dark,
    Yes,
}

impl Aurora {
    pub fn new(content: impl Into<AnyView>, scene: Scene, cx: &mut Context<Self>) -> Self {
        let now = cx.background_executor().now();
        Self {
            content: content.into(),
            stage: Stage::new(scene, mode(cx), now),
            lit: Lit::New,
            meter: Meter::default(),
            watched: false,
            gpu: None,
        }
    }

    pub fn scene(&self) -> Scene {
        self.stage.scene()
    }

    /// 包在里面的界面
    pub fn content(&self) -> &AnyView {
        &self.content
    }

    /// 唯一的入口：告诉极光界面现在的状况。和上次一样时什么都不做，所以可以随时调用。
    ///
    /// 返回切换画面时该等多久再换内容。没有光幕（没换画面、减少动效、不是完整档）时是 0。
    pub fn set(&mut self, scene: Scene, cx: &mut Context<Self>) -> Duration {
        if scene == self.stage.scene() {
            return Duration::ZERO;
        }
        let now = cx.background_executor().now();
        self.stage.set_mode(mode(cx), now);
        cx.notify();
        self.stage.set(scene, now)
    }

    /// 还有东西在播
    pub fn is_moving(&self, cx: &App) -> bool {
        self.stage.at(cx.background_executor().now()).moving
    }

    /// 开发工具用：贴图已经亮起来，也没有东西在播。静态档不画贴图，不用等它
    pub fn is_settled(&self, cx: &App) -> bool {
        (self.lit == Lit::Yes || tier(cx) == Tier::Static) && !self.is_moving(cx)
    }

    /// 开发工具用：一直测漏刷新，不管是不是自动档。测本身不会引起重画
    pub fn watch(&mut self, watched: bool) {
        self.watched = watched;
    }

    pub fn readings(&self) -> Readings {
        self.meter.readings()
    }

    pub fn reset_readings(&mut self) {
        self.meter.reset();
    }

    /// 约下一次屏幕刷新时叫一声，用来数漏了几次
    fn measure(&mut self, window: &Window, cx: &mut Context<Self>) {
        if !self.watched && tier_setting(cx) != TierSetting::Auto {
            return;
        }
        let Some(refresh) = window.refresh_interval(cx) else {
            return;
        };
        if !self.meter.drawn(Instant::now(), refresh) {
            return;
        }
        let this = cx.weak_entity();
        window.on_next_frame(move |window, cx| {
            this.update(cx, |this, cx| this.refreshed(refresh, window, cx))
                .ok();
        });
    }

    fn refreshed(&mut self, refresh: Duration, window: &Window, cx: &mut Context<Self>) {
        let gpu = self.gpu.get_or_insert_with(|| {
            let gpu = Gpu::open(&window.gpu_specs()?.device_name);
            if gpu.is_none() {
                log::warn!("读不到显卡的频率，不会自动降级");
            }
            gpu
        });
        let busy = gpu.as_ref().and_then(Gpu::busy);
        let clock = || gpu.as_ref().and_then(Gpu::clock);
        let now = Instant::now();
        let Some(batch) = self.meter.refreshed(now, refresh, busy, clock) else {
            return;
        };
        // 这几种情况系统自己就会压低帧率，漏了不说明画不动
        let throttled = !window.is_window_active()
            || cx.power_mode() == PowerMode::LowPower
            || matches!(
                cx.thermal_state(),
                ThermalState::Serious | ThermalState::Critical
            );
        if !throttled {
            tier::record(batch, cx);
        }
    }
}

fn mode(cx: &App) -> Mode {
    let tier = tier(cx);
    Mode {
        tier,
        reduced: cx.reduce_motion() || tier == Tier::Static,
        short_drift: tier_setting(cx) == TierSetting::Auto && rung(cx) >= Rung::ShortDrift,
    }
}

impl Render for Aurora {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let now = cx.background_executor().now();
        self.stage.set_mode(mode(cx), now);
        if self.lit != Lit::Yes {
            self.lit = match (Textures::get(cx).is_some(), &self.lit) {
                (false, _) => Lit::Dark,
                (true, Lit::Dark) => {
                    self.stage.reveal(now);
                    Lit::Yes
                }
                (true, _) => Lit::Yes,
            };
        }
        let shown = self.stage.at(now);
        if shown.moving {
            window.request_animation_frame();
        }
        self.measure(window, cx);

        // Windows 11 会把没有最大化的窗口裁成圆角，边缘的线要跟着拐弯
        let rounding = if window.is_maximized() || window.is_fullscreen() {
            px(0.)
        } else {
            radius::CONTROL
        };
        div()
            .relative()
            .size_full()
            .overflow_hidden()
            .bg(color::GROUND)
            .child(paint::backdrop(&shown, cx))
            // 极光在动时界面不用重新排版，直接用上一帧的结果
            .child(
                self.content
                    .clone()
                    .cached(StyleRefinement::default().absolute().inset_0().size_full()),
            )
            .child(paint::rim(&shown.edge, window.viewport_size(), rounding))
            .children(shown.curtain.and_then(|at| paint::curtain(at, cx)))
    }
}
