//! 播放一次就停的动作：某个值变了之后开始计时，播完不再请求新的一帧。

use std::time::{Duration, Instant};

use gpui_kit::{App, ElementId, Window};

use crate::theme::motion::Motion;

struct Seen<V> {
    value: V,
    changed_at: Option<Instant>,
}

/// `value` 上次变化之后经过的时间。第一次出现不算变化，返回 `None`：
/// 打开旧会话、滚动回看时直接显示最终状态。
pub(super) fn since_change<V: PartialEq + Copy + 'static>(
    id: impl Into<ElementId>,
    value: V,
    window: &mut Window,
    cx: &mut App,
) -> Option<Duration> {
    let now = cx.background_executor().now();
    let seen = window.use_keyed_state(id, cx, |_, _| Seen {
        value,
        changed_at: None,
    });
    if seen.read(cx).value != value {
        // 正在渲染，不用通知
        seen.update(cx, |seen, _| {
            seen.value = value;
            seen.changed_at = Some(now);
        });
    }
    let changed_at = seen.read(cx).changed_at?;
    Some(now.saturating_duration_since(changed_at))
}

/// 动作此刻的进度，已经按曲线换算过。没播完就请求下一帧；没有播放时返回 `None`。
pub(super) fn progress(
    elapsed: Option<Duration>,
    motion: &Motion,
    window: &Window,
    cx: &App,
) -> Option<f32> {
    let progress = sample(elapsed?, motion.delay(cx), motion.duration(cx))?;
    window.request_animation_frame();
    Some(motion.easing().sample(progress))
}

/// 线性进度，等待期间是 0，播完之后是 `None`。时长是 0（减少动效）时从不播放。
fn sample(elapsed: Duration, delay: Duration, duration: Duration) -> Option<f32> {
    let elapsed = elapsed.saturating_sub(delay);
    (elapsed < duration).then_some(elapsed.as_secs_f32() / duration.as_secs_f32())
}

/// 反复播放的动作走到这一圈的几分之几
pub(super) fn cycle(elapsed: Duration, period: Duration) -> f32 {
    if period.is_zero() {
        return 0.;
    }
    (elapsed.as_secs_f64() / period.as_secs_f64()).fract() as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn ms(milliseconds: u64) -> Duration {
        Duration::from_millis(milliseconds)
    }

    #[test]
    fn plays_once_and_stops() {
        assert_eq!(sample(ms(0), ms(0), ms(200)), Some(0.));
        assert_eq!(sample(ms(100), ms(0), ms(200)), Some(0.5));
        assert_eq!(sample(ms(200), ms(0), ms(200)), None);
        assert_eq!(sample(ms(9000), ms(0), ms(200)), None);
    }

    #[test]
    fn waits_for_the_delay() {
        assert_eq!(sample(ms(50), ms(100), ms(200)), Some(0.));
        assert_eq!(sample(ms(200), ms(100), ms(200)), Some(0.5));
        assert_eq!(sample(ms(300), ms(100), ms(200)), None);
    }

    #[test]
    fn zero_duration_never_plays() {
        assert_eq!(sample(ms(0), ms(0), ms(0)), None);
        assert_eq!(cycle(ms(500), ms(0)), 0.);
    }

    #[test]
    fn cycles_wrap_around() {
        assert!((cycle(ms(450), ms(900)) - 0.5).abs() < 1e-6);
        assert!((cycle(ms(900 * 1000 + 225), ms(900)) - 0.25).abs() < 1e-4);
    }
}
