//! 特效现在用哪一档。用户可以指定一档，也可以交给程序看着办。

use gpui_kit::{App, Global};

use super::governor::{Batch, Governor, Rung};
use super::paint::Textures;
use crate::theme::aurora::Tier;
use crate::theme::force_reduce_motion;

/// "特效档位"这一项设置。目前只在内存里，保存和界面由路线文档 M3-08 接上
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TierSetting {
    /// 按漏刷新自动往下降，规则见设计规格第 8 节。降了不自动升回，重新选一次才从头来
    Auto,
    Fixed(Tier),
}

impl Default for TierSetting {
    /// 自动降级先不默认打开：显卡停在低频时该怎么办，要等路线文档 M0-07 的结论
    fn default() -> Self {
        Self::Fixed(Tier::Full)
    }
}

#[derive(Default)]
struct Degrade {
    setting: TierSetting,
    governor: Governor,
}

impl Global for Degrade {}

pub fn tier_setting(cx: &App) -> TierSetting {
    cx.try_global::<Degrade>()
        .map_or_else(TierSetting::default, |degrade| degrade.setting)
}

/// 修改设置，立即对所有窗口生效
pub fn set_tier_setting(setting: TierSetting, cx: &mut App) {
    cx.set_global(Degrade {
        setting,
        governor: Governor::default(),
    });
    apply(cx);
}

/// 现在实际用的档位
pub fn tier(cx: &App) -> Tier {
    match tier_setting(cx) {
        TierSetting::Auto => rung(cx).tier(),
        TierSetting::Fixed(tier) => tier,
    }
}

/// 自动降级走到了哪一步
pub fn rung(cx: &App) -> Rung {
    cx.try_global::<Degrade>()
        .map_or_else(Rung::default, |degrade| degrade.governor.rung())
}

pub(super) fn record(batch: Batch, cx: &mut App) {
    if tier_setting(cx) != TierSetting::Auto {
        return;
    }
    let Some(demotion) = cx.global_mut::<Degrade>().governor.record(batch) else {
        return;
    };
    // 正式的日志由路线文档 M1-10 接上，这里只管写
    log::warn!(
        "显卡吃紧，特效从{}降到{}：{} 次刷新里漏了 {} 次，核心频率 {} MHz",
        name(demotion.from),
        name(demotion.to),
        demotion.refreshes,
        demotion.missed,
        batch.clocks[1].map_or(0, |clock| clock.mhz),
    );
    apply(cx);
}

pub(super) fn apply(cx: &mut App) {
    let still = tier(cx) == Tier::Static;
    force_reduce_motion(still, cx);
    if !still {
        Textures::prepare(cx);
    }
    cx.refresh_windows();
}

/// 日志里的叫法
fn name(rung: Rung) -> &'static str {
    match rung {
        Rung::Full => "“完整”",
        Rung::ShortDrift => "“完整，平移缩短”",
        Rung::Lite => "“精简”",
        Rung::Static => "“静态”",
    }
}
