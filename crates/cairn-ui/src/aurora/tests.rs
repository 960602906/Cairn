//! 在不显示出来的窗口里跑：播完就停，减少动效和档位真的管用。

use gpui_kit::{Empty, Entity, TestAppContext, VisualTestContext};

use super::*;
use crate::components::Effect;
use crate::theme::aurora::AuroraState;
use crate::theme::{self, ReduceMotion, set_reduce_motion_setting};

const START: Scene = Scene {
    state: AuroraState::Idle,
    step: 0,
    view: 0,
};

fn open(cx: &mut TestAppContext) -> (Entity<Aurora>, &mut VisualTestContext) {
    cx.update(|cx| {
        gpui_kit::init(cx);
        theme::init(cx);
        set_reduce_motion_setting(ReduceMotion::Off, cx);
    });
    cx.add_window_view(|_, cx| {
        let content = cx.new(|_| Empty);
        Aurora::new(content, START, cx)
    })
}

/// 一帧一帧往下放，直到没有人再要新的一帧。返回一共用了多久
fn play(cx: &mut VisualTestContext) -> Duration {
    const FRAME: Duration = Duration::from_millis(16);
    let mut elapsed = Duration::ZERO;
    loop {
        let asked = cx.update(|window, cx| window.simulate_next_frame(cx));
        cx.run_until_parked();
        if asked == 0 {
            return elapsed;
        }
        cx.executor().advance_clock(FRAME);
        elapsed += FRAME;
        assert!(elapsed < Duration::from_secs(60), "停不下来");
    }
}

fn set(aurora: &Entity<Aurora>, scene: Scene, cx: &mut VisualTestContext) -> Duration {
    let wait = aurora.update(cx, |aurora, cx| aurora.set(scene, cx));
    cx.run_until_parked();
    wait
}

/// 每次过渡、平移、光幕播完就停，不留着空转
#[gpui_kit::test]
fn every_change_plays_once_and_stops(cx: &mut TestAppContext) {
    let (aurora, cx) = open(cx);
    assert_eq!(play(cx), Duration::ZERO, "刚打开时不该在播");
    let ms = Duration::from_millis;
    let mut scene = START;
    for (state, step, view, expected) in [
        (AuroraState::Work, 0, 0, ms(1100)),
        (AuroraState::Work, 1, 0, ms(5000)),
        (AuroraState::Ask, 1, 0, ms(1100)),
        (AuroraState::Done, 1, 0, ms(2200)),
        (AuroraState::Done, 1, 1, ms(720)),
        (AuroraState::NewSession, 1, 2, ms(1100)),
        (AuroraState::Idle, 2, 3, ms(5000)),
    ] {
        scene = Scene { state, step, view };
        let wait = set(&aurora, scene, cx);
        let elapsed = play(cx);
        assert!(
            elapsed >= expected && elapsed < expected + ms(40),
            "{scene:?} 用了 {elapsed:?}"
        );
        assert!(wait.is_zero() || wait == ms(250));
    }
    // 同样的状况再设一次，不重画
    assert_eq!(set(&aurora, scene, cx), Duration::ZERO);
    assert_eq!(play(cx), Duration::ZERO);
}

/// 贴图来晚了，渐渐亮起来一次才算停当；静态档没有贴图，不用等
#[gpui_kit::test]
fn late_textures_settle_after_one_fade(cx: &mut TestAppContext) {
    let (aurora, cx) = open(cx);
    let settled =
        |cx: &mut VisualTestContext| aurora.read_with(cx, |aurora, cx| aurora.is_settled(cx));
    assert!(!settled(cx), "还没有贴图");
    cx.update(|_, cx| set_tier_setting(TierSetting::Fixed(Tier::Static), cx));
    assert!(settled(cx));

    cx.update(|_, cx| {
        init(cx);
        set_tier_setting(TierSetting::Fixed(Tier::Full), cx);
    });
    assert!(!settled(cx), "贴图还在画");
    cx.run_until_parked();
    assert!(!settled(cx), "正在亮起来");
    let elapsed = play(cx);
    assert!(elapsed >= Duration::from_millis(1100), "{elapsed:?}");
    assert!(settled(cx));
}

/// 减少动效、静态档：换状态一帧到位
#[gpui_kit::test]
fn still_modes_ask_for_no_frames(cx: &mut TestAppContext) {
    let (aurora, cx) = open(cx);
    let everything = |step| Scene {
        state: AuroraState::ALL[step % 5],
        step,
        view: step,
    };
    cx.update(|_, cx| set_reduce_motion_setting(ReduceMotion::On, cx));
    for step in 1..6 {
        assert_eq!(set(&aurora, everything(step), cx), Duration::ZERO);
        assert_eq!(play(cx), Duration::ZERO);
    }
    cx.update(|_, cx| {
        set_reduce_motion_setting(ReduceMotion::Off, cx);
        set_tier_setting(TierSetting::Fixed(Tier::Static), cx);
    });
    cx.run_until_parked();
    play(cx);
    for step in 6..11 {
        assert_eq!(set(&aurora, everything(step), cx), Duration::ZERO);
        assert_eq!(play(cx), Duration::ZERO);
    }
}

/// 规格第 8 节的表：每一档留下哪些特效
#[gpui_kit::test]
fn tiers_switch_effects(cx: &mut TestAppContext) {
    let (_, cx) = open(cx);
    cx.update(|_, cx| {
        let enabled = |cx: &App| {
            [Effect::Sweep, Effect::Ripple, Effect::Glow].map(|effect| effect.enabled(cx))
        };
        // 没有设置过时是完整档，自动降级没有打开
        assert_eq!(tier_setting(cx), TierSetting::Fixed(Tier::Full));
        assert_eq!(enabled(cx), [true; 3]);
        for (tier, expected, reduced) in [
            (Tier::Lite, [true, false, false], false),
            (Tier::Static, [false; 3], true),
            (Tier::Full, [true; 3], false),
        ] {
            set_tier_setting(TierSetting::Fixed(tier), cx);
            assert_eq!(enabled(cx), expected, "{tier:?}");
            // 静态档等同减少动效，换回来就恢复
            assert_eq!(cx.reduce_motion(), reduced, "{tier:?}");
        }
        set_reduce_motion_setting(ReduceMotion::On, cx);
        for tier in Tier::ALL {
            set_tier_setting(TierSetting::Fixed(tier), cx);
            assert_eq!(enabled(cx), [false; 3], "{tier:?}");
        }
        // 从静态档出来，用户自己开的减少动效还在
        set_tier_setting(TierSetting::Fixed(Tier::Full), cx);
        assert!(cx.reduce_motion());
    });
}

/// 自动档从完整开始，画不动时一步步降；重新选一次从头来
#[gpui_kit::test]
fn automatic_tier_follows_the_governor(cx: &mut TestAppContext) {
    let (_, cx) = open(cx);
    cx.update(|_, cx| {
        let clock = Some(Clock { mhz: 901, max: 901 });
        let overload = governor::Batch {
            refreshes: 300,
            missed: 60,
            clocks: [clock; 2],
        };
        // 手动指定时，测到什么都不管
        tier::record(overload, cx);
        assert_eq!((tier(cx), rung(cx)), (Tier::Full, Rung::Full));

        set_tier_setting(TierSetting::Auto, cx);
        for (expected, step) in [
            (Tier::Full, Rung::ShortDrift),
            (Tier::Lite, Rung::Lite),
            (Tier::Static, Rung::Static),
            (Tier::Static, Rung::Static),
        ] {
            tier::record(overload, cx);
            assert_eq!((tier(cx), rung(cx)), (expected, step));
        }
        assert!(cx.reduce_motion());
        set_tier_setting(TierSetting::Auto, cx);
        assert_eq!(tier(cx), Tier::Full);
        assert!(!cx.reduce_motion());
    });
}
