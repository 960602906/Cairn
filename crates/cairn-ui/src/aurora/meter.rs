//! 数漏刷新：屏幕刷新了，新画面却没赶上。
//!
//! 每画一帧，请系统在下一次刷新时叫一声。叫一声不会引起重画，画面停了，它也就停了。
//! 叫到的时候看两件事，中了一件就算漏：
//!
//! - 隔了不止一次刷新才叫到：这一帧算得太久，或者显卡积压太多，提交被堵住了。
//! - 显卡画这一帧用的时间超过 [`DEADLINE`]：提交没有被堵，可是系统合成桌面时它还没画完，
//!   屏幕上只好再放一次旧画面。只看第一件会漏掉这一种，而它才是最常见的。
//!   迟到的画面下一次刷新就会换上，所以连着几帧都超时，隔一帧算一次。

use std::time::{Duration, Instant};

use super::clock::Clock;
use super::governor::{Batch, SETTLE};

/// 停画超过这么久算静止，再动时要先等显卡醒过来
const REST: Duration = Duration::from_secs(1);
/// 每隔这么久看一次频率
const CLOCK_EVERY: Duration = Duration::from_millis(500);

/// 显卡用时占到一次刷新的这么多，就赶不上这一次。剩下的时间要留给系统合成桌面。
/// 参考机上实测得出，见设计规格第 8 节
const DEADLINE: f32 = 0.60;

/// 从上次清零到现在的读数
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Readings {
    /// 画了几帧
    pub frames: u32,
    /// 连续重画时经过的屏幕刷新
    pub refreshes: u32,
    /// 其中没有换上新画面的
    pub missed: u32,
    /// 这些刷新一共用了多久
    pub elapsed: Duration,
    /// 其中显卡在画的时间
    pub busy: Duration,
    /// 最近一次看到的频率
    pub clock: Option<Clock>,
}

impl Readings {
    /// 平均多久换一次画面
    pub fn interval(&self) -> Option<Duration> {
        let shown = self.refreshes.checked_sub(self.missed)?;
        (shown > 0).then(|| self.elapsed / shown)
    }

    /// 显卡平均每帧用多久
    pub fn gpu(&self) -> Option<Duration> {
        (self.frames > 0 && !self.busy.is_zero()).then(|| self.busy / self.frames)
    }

    /// 漏刷新占多少
    pub fn missed_share(&self) -> f32 {
        self.missed as f32 / self.refreshes.max(1) as f32
    }
}

#[derive(Default)]
pub(super) struct Meter {
    readings: Readings,
    /// 上一帧开始的时刻
    last: Option<Instant>,
    /// 上次看到的显卡累计用时
    busy: Option<Duration>,
    /// 上一帧因为超时算过一次漏
    late: bool,
    /// 已经约好下一次刷新时叫
    waiting: bool,
    /// 刚恢复，还要跳过几次刷新
    settle: u32,
    batch: Option<(Instant, Option<Clock>, u32, u32)>,
}

impl Meter {
    pub fn readings(&self) -> Readings {
        self.readings
    }

    pub fn reset(&mut self) {
        self.readings = Readings {
            clock: self.readings.clock,
            ..Readings::default()
        };
    }

    /// 画了一帧。返回要不要约下一次刷新
    pub fn drawn(&mut self, now: Instant, refresh: Duration) -> bool {
        if self.waiting {
            return false;
        }
        let gap = self.last.map(|last| now - last);
        // 刚叫过一声就画，是一帧接着一帧；否则中间停过，空着的刷新不算漏，从这一帧重新数
        if gap.is_none_or(|gap| gap >= refresh) {
            if gap.is_none_or(|gap| gap > REST) {
                self.settle = SETTLE;
            }
            self.batch = None;
            self.last = Some(now);
            self.busy = None;
            self.late = false;
        }
        self.waiting = true;
        true
    }

    /// 约好的那一声到了，`refresh` 是屏幕的刷新间隔，`busy` 是显卡的累计用时。
    /// 攒够一小段时返回它。`clock` 比较慢，只在一小段的开头和结尾才问
    pub fn refreshed(
        &mut self,
        now: Instant,
        refresh: Duration,
        busy: Option<Duration>,
        clock: impl FnOnce() -> Option<Clock>,
    ) -> Option<Batch> {
        self.waiting = false;
        let elapsed = now - self.last.replace(now)?;
        let refreshes = (elapsed.as_secs_f32() / refresh.as_secs_f32()).round() as u32;
        let refreshes = refreshes.max(1);
        // 一段里的第一帧没有前一次可减，当它没用时间
        let used = busy
            .zip(std::mem::replace(&mut self.busy, busy))
            .map_or(Duration::ZERO, |(now, before)| now.saturating_sub(before));
        self.late = !self.late && used.as_secs_f32() > refresh.as_secs_f32() * DEADLINE;
        let missed = (refreshes - 1).max(u32::from(self.late));
        self.readings.frames += 1;
        self.readings.busy += used;
        self.readings.refreshes += refreshes;
        self.readings.missed += missed;
        self.readings.elapsed += elapsed;

        if self.settle > 0 {
            self.settle = self.settle.saturating_sub(refreshes);
            return None;
        }
        let Some((start, before, total, lost)) = &mut self.batch else {
            let clock = clock();
            self.readings.clock = clock.or(self.readings.clock);
            self.batch = Some((now, clock, 0, 0));
            return None;
        };
        *total += refreshes;
        *lost += missed;
        if now - *start < CLOCK_EVERY {
            return None;
        }
        let after = clock();
        let batch = Batch {
            refreshes: *total,
            missed: *lost,
            clocks: [*before, after],
        };
        self.batch = Some((now, after, 0, 0));
        self.readings.clock = after.or(self.readings.clock);
        Some(batch)
    }
}

#[cfg(test)]
mod tests {
    use super::super::governor::{Governor, Rung};
    use super::*;

    const REFRESH: Duration = Duration::from_micros(16_667);
    const AWAKE: Option<Clock> = Some(Clock { mhz: 901, max: 901 });

    /// 假的窗口：每一帧要隔 `every` 次刷新才换上，连着画 `frames` 帧
    struct Fake {
        now: Instant,
        /// 显卡每帧用多久，和累计用了多久
        gpu: Duration,
        busy: Duration,
        meter: Meter,
        governor: Governor,
    }

    impl Fake {
        fn new() -> Self {
            Self {
                now: Instant::now(),
                gpu: Duration::from_millis(4),
                busy: Duration::ZERO,
                meter: Meter::default(),
                governor: Governor::default(),
            }
        }

        fn draw(&mut self, frames: u32, every: u32, clock: Option<Clock>) {
            for _ in 0..frames {
                self.meter.drawn(self.now, REFRESH);
                self.now += REFRESH * every;
                self.busy += self.gpu;
                let busy = Some(self.busy);
                if let Some(batch) = self.meter.refreshed(self.now, REFRESH, busy, || clock) {
                    self.governor.record(batch);
                }
            }
        }
    }

    #[test]
    fn counts_refreshes_without_a_new_picture() {
        let mut fake = Fake::new();
        fake.draw(100, 1, AWAKE);
        fake.draw(10, 3, AWAKE);
        let readings = fake.meter.readings();
        assert_eq!((readings.refreshes, readings.missed), (130, 20));
        assert_eq!(readings.clock, AWAKE);
        let interval = readings.interval().unwrap().as_secs_f32() * 1000.;
        assert!((interval - 16.667 * 130. / 110.).abs() < 0.01, "{interval}");
        fake.meter.reset();
        assert_eq!(fake.meter.readings().refreshes, 0);
    }

    /// 参考机上实测过：每帧 13 毫秒时提交从不被堵，屏幕上却漏了一半
    #[test]
    fn slow_frames_count_even_when_submitting_is_not_blocked() {
        let mut fake = Fake::new();
        fake.gpu = Duration::from_millis(13);
        fake.draw(101, 1, AWAKE);
        let readings = fake.meter.readings();
        assert_eq!((readings.refreshes, readings.missed), (101, 50));
        fake.draw(1500, 1, AWAKE);
        assert_eq!(fake.governor.rung(), Rung::Static);

        // 读不到用时的话，只能看提交有没有被堵
        let mut meter = Meter::default();
        let now = Instant::now();
        for frame in 0..10 {
            meter.drawn(now + REFRESH * frame, REFRESH);
            meter.refreshed(now + REFRESH * (frame + 1), REFRESH, None, || AWAKE);
        }
        assert_eq!(meter.readings().missed, 0);
        assert_eq!(meter.readings().gpu(), None);
    }

    /// 停下来不画不是漏刷新
    #[test]
    fn pauses_are_not_misses() {
        let mut fake = Fake::new();
        for _ in 0..50 {
            fake.draw(3, 1, AWAKE);
            fake.now += Duration::from_millis(400);
        }
        assert_eq!(fake.meter.readings().missed, 0);
        assert_eq!(fake.meter.readings().refreshes, 150);
    }

    /// 静置 5 分钟后切换状态：开头一秒卡得再厉害，也不触发降级
    #[test]
    fn stutter_after_a_long_rest_does_not_degrade() {
        let mut fake = Fake::new();
        for _ in 0..200 {
            fake.now += Duration::from_secs(300);
            // 开头 10 帧各占 6 次刷新，之后恢复正常，把一次漂移播完
            fake.draw(10, 6, AWAKE);
            fake.draw(290, 1, AWAKE);
        }
        assert_eq!(fake.governor.rung(), Rung::Full);
        assert_eq!(fake.meter.readings().missed, 200 * 50);
    }

    /// 真的画不动时一路降到底
    #[test]
    fn steady_overload_degrades_all_the_way() {
        let mut fake = Fake::new();
        fake.draw(1500, 2, AWAKE);
        assert_eq!(fake.governor.rung(), Rung::Static);
    }

    /// 显卡一直没升频：漏得再多也不降
    #[test]
    fn a_low_clock_never_degrades() {
        let mut fake = Fake::new();
        fake.draw(5000, 2, Some(Clock { mhz: 135, max: 901 }));
        assert_eq!(fake.governor.rung(), Rung::Full);
    }
}
