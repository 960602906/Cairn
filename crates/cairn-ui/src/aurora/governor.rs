//! 判断显卡是不是画不动，决定要不要降档。只有计数和规则，不碰窗口和显卡。
//!
//! 规则写在设计规格第 8 节。要点是别把"显卡还没升频"当成"画不动"：
//! 刚从静止恢复的一秒不算，核心频率低的时候也不算。

use super::clock::Clock;
use crate::theme::aurora::Tier;

/// 从静止恢复之后，先跳过这么多次刷新（60 Hz 下是一秒）
pub(super) const SETTLE: u32 = 60;
/// 攒够这么多次刷新判断一次（60 Hz 下是五秒）
const WINDOW: u32 = 300;
/// 漏刷新超过这个比例算吃紧，和性能预算表一致
const LIMIT: f32 = 0.01;
/// 连续两次吃紧才降；超过这个比例时一次就降
const SEVERE: f32 = 0.10;
/// 核心频率到了最高值的这个比例，才算升上来了。参考机稳定运行时在 81% 以上，空闲时 15%
const AWAKE: f32 = 0.60;

/// 降到了哪一步。先缩短平移，还不够才降档位
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rung {
    #[default]
    Full,
    ShortDrift,
    Lite,
    Static,
}

impl Rung {
    pub fn tier(self) -> Tier {
        match self {
            Self::Full | Self::ShortDrift => Tier::Full,
            Self::Lite => Tier::Lite,
            Self::Static => Tier::Static,
        }
    }

    fn lower(self) -> Option<Self> {
        match self {
            Self::Full => Some(Self::ShortDrift),
            Self::ShortDrift => Some(Self::Lite),
            Self::Lite => Some(Self::Static),
            Self::Static => None,
        }
    }
}

/// 连续重画时测到的一小段，约半秒
#[derive(Clone, Copy, Debug)]
pub(super) struct Batch {
    pub refreshes: u32,
    pub missed: u32,
    /// 这一段开头和结尾的核心频率
    pub clocks: [Option<Clock>; 2],
}

/// 降了一步，以及依据
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Demotion {
    pub from: Rung,
    pub to: Rung,
    pub refreshes: u32,
    pub missed: u32,
}

#[derive(Debug, Default)]
pub(super) struct Governor {
    rung: Rung,
    refreshes: u32,
    missed: u32,
    /// 连续几次吃紧
    strikes: u32,
}

impl Governor {
    pub fn rung(&self) -> Rung {
        self.rung
    }

    /// 记下一小段。频率读不到或者没升上来的，整段不算
    pub fn record(&mut self, batch: Batch) -> Option<Demotion> {
        let awake = |clock: &Option<Clock>| clock.is_some_and(|clock| clock.ratio() >= AWAKE);
        if !batch.clocks.iter().all(awake) {
            return None;
        }
        self.refreshes += batch.refreshes;
        self.missed += batch.missed;
        if self.refreshes < WINDOW {
            return None;
        }
        let (refreshes, missed) = (self.refreshes, self.missed);
        (self.refreshes, self.missed) = (0, 0);
        let share = missed as f32 / refreshes as f32;
        if share <= LIMIT {
            self.strikes = 0;
            return None;
        }
        self.strikes += 1;
        if self.strikes < 2 && share <= SEVERE {
            return None;
        }
        let from = self.rung;
        // 降完从头数：上一档攒下的次数不能算到新的一档头上
        *self = Self {
            rung: from.lower()?,
            ..Self::default()
        };
        Some(Demotion {
            from,
            to: self.rung,
            refreshes,
            missed,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 参考机的三个频率：空闲、稳定运行的最低值、最高
    const IDLE: Option<Clock> = Some(Clock { mhz: 135, max: 901 });
    const STEADY: Option<Clock> = Some(Clock { mhz: 732, max: 901 });

    fn batch(missed: u32, clock: Option<Clock>) -> Batch {
        Batch {
            refreshes: 30,
            missed,
            clocks: [clock; 2],
        }
    }

    /// 连着喂 `seconds` 秒，记下每次降档
    fn feed(governor: &mut Governor, seconds: u32, missed: u32, clock: Option<Clock>) -> Vec<Rung> {
        (0..seconds * 2)
            .filter_map(|_| governor.record(batch(missed, clock)))
            .map(|demotion| demotion.to)
            .collect()
    }

    #[test]
    fn overload_steps_down_one_rung_at_a_time() {
        let mut governor = Governor::default();
        // 每半秒漏 1 次，约 3%：要连续两个五秒
        assert_eq!(feed(&mut governor, 9, 1, STEADY), []);
        assert_eq!(feed(&mut governor, 1, 1, STEADY), [Rung::ShortDrift]);
        assert_eq!(
            feed(&mut governor, 20, 1, STEADY),
            [Rung::Lite, Rung::Static]
        );
        // 已经到底，不再变，也不会自己升回去
        assert_eq!(feed(&mut governor, 30, 1, STEADY), []);
        assert_eq!(feed(&mut governor, 600, 0, STEADY), []);
        assert_eq!(governor.rung(), Rung::Static);
    }

    #[test]
    fn severe_overload_drops_after_one_window() {
        let mut governor = Governor::default();
        assert_eq!(feed(&mut governor, 5, 10, STEADY), [Rung::ShortDrift]);
        assert_eq!(
            feed(&mut governor, 10, 10, STEADY),
            [Rung::Lite, Rung::Static]
        );
    }

    /// 原型实测：连极光都没有的界面，显卡停在低频时也漏一半
    #[test]
    fn a_sleeping_gpu_is_not_overload() {
        let mut governor = Governor::default();
        assert_eq!(feed(&mut governor, 300, 15, IDLE), []);
        assert_eq!(governor.rung(), Rung::Full);
    }

    /// 半路升频或降频的那一段分不清是哪种情况，也不算
    #[test]
    fn batches_with_a_changing_clock_are_ignored() {
        let mut governor = Governor::default();
        for clocks in [[IDLE, STEADY], [STEADY, IDLE], [None, STEADY], [None, None]] {
            for _ in 0..100 {
                let batch = Batch {
                    clocks,
                    ..batch(15, STEADY)
                };
                assert_eq!(governor.record(batch), None, "{clocks:?}");
            }
        }
    }

    #[test]
    fn occasional_misses_are_within_budget() {
        let mut governor = Governor::default();
        for _ in 0..100 {
            // 300 次漏 3 次，正好 1%
            for missed in [3, 0, 0, 0, 0, 0, 0, 0, 0, 0] {
                assert_eq!(governor.record(batch(missed, STEADY)), None);
            }
            // 一次稍微超出、下一次恢复，也不降
            for missed in [8, 0, 0, 0, 0, 0, 0, 0, 0, 0] {
                assert_eq!(governor.record(batch(missed, STEADY)), None);
            }
        }
    }

    #[test]
    fn rungs_map_to_tiers() {
        use Rung::*;
        let tiers = [Full, ShortDrift, Lite, Static].map(Rung::tier);
        assert_eq!(tiers, [Tier::Full, Tier::Full, Tier::Lite, Tier::Static]);
    }
}
