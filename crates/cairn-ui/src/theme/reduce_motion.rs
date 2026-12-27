//! 减少动效：用户的设置加上系统的"动画效果"开关，得出现在要不要减少。
//!
//! 结果写进 `cx.reduce_motion()`，GPUI、gpui-kit 和我们自己的组件都看它。
//! 开启后各项动效怎么变，写在 [`motion`](super::motion)、[`aurora`](super::aurora)
//! 和 [`shadow`](super::shadow) 里。
//! 设置目前只在内存里，保存和读取由 M1-08 之后的设置任务接上。

use gpui_kit::base::{ReduceMotionPreference, set_reduce_motion_preference};
use gpui_kit::{App, Context, Global, Window};

/// "减少动效"这一项设置
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ReduceMotion {
    /// 跟随系统
    #[default]
    System,
    On,
    Off,
}

impl ReduceMotion {
    /// 结合系统的要求，得出要不要减少动效。手动指定时不去读系统
    fn resolve(self, system: impl FnOnce() -> bool) -> bool {
        match self {
            Self::System => system(),
            Self::On => true,
            Self::Off => false,
        }
    }
}

impl Global for ReduceMotion {}

/// 当前的设置。要知道现在有没有减少，用 `cx.reduce_motion()`
pub fn reduce_motion_setting(cx: &App) -> ReduceMotion {
    *cx.global()
}

/// 修改设置，立即对所有窗口生效
pub fn set_reduce_motion_setting(setting: ReduceMotion, cx: &mut App) {
    cx.set_global(setting);
    refresh(cx);
}

/// 每个窗口建好后调用一次：窗口重新激活时重读系统设置。
/// gpui-kit 在 Windows 上只在启动时读一次，不会自己跟踪变化。
pub fn follow_system_settings<T: 'static>(window: &mut Window, cx: &mut Context<T>) {
    cx.observe_window_activation(window, |_, window, cx| {
        if window.is_window_active() {
            refresh(cx);
            #[cfg(debug_assertions)]
            print_status(cx);
        }
    })
    .detach();
}

fn refresh(cx: &mut App) {
    let setting = reduce_motion_setting(cx);
    let reduced = setting.resolve(|| read_system(cx));
    cx.set_reduce_motion(reduced);
}

/// 系统现在是否要求减少动效
fn read_system(cx: &mut App) -> bool {
    // 从手动改回跟随系统时，要先让 gpui-kit 收回控制权，单独调用
    // `apply_system_reduce_motion` 不会改动手动设过的值。这个函数两件事都做。
    set_reduce_motion_preference(ReduceMotionPreference::System, cx);
    cx.reduce_motion()
}

/// 临时的观察办法：现在还没有带动画的组件，先在控制台看结果。
/// M1-04 的陈列页能切换减少动效后删掉。
#[cfg(debug_assertions)]
fn print_status(cx: &App) {
    let state = if cx.reduce_motion() { "开" } else { "关" };
    let source = match reduce_motion_setting(cx) {
        ReduceMotion::System => "系统",
        ReduceMotion::On | ReduceMotion::Off => "手动",
    };
    println!("减少动效：{state}（来源：{source}）");
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    #[test]
    fn setting_and_system_resolve_to_one_answer() {
        use ReduceMotion::*;
        for (setting, system, reduced) in [
            (System, false, false),
            (System, true, true),
            (On, false, true),
            (On, true, true),
            (Off, false, false),
            (Off, true, false),
        ] {
            assert_eq!(setting.resolve(|| system), reduced, "{setting:?} {system}");
        }
        assert_eq!(ReduceMotion::default(), System);
    }

    /// 每次都重新读，不缓存：切回窗口时系统设置变了，结果跟着变
    #[test]
    fn rereading_picks_up_a_system_change() {
        let system = Cell::new(false);
        let reread = |setting: ReduceMotion| setting.resolve(|| system.get());
        assert!(!reread(ReduceMotion::System));
        system.set(true);
        assert!(reread(ReduceMotion::System));
        // 手动指定的不受影响
        assert!(!reread(ReduceMotion::Off));
        system.set(false);
        assert!(!reread(ReduceMotion::System));
        assert!(reread(ReduceMotion::On));
    }
}
