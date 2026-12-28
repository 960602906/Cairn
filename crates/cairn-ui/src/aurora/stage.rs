//! 极光此刻的样子：状态、步数、画面变了之后，各项数值怎么走到新的位置。
//!
//! 这里只有时间和数字，不碰窗口，所以能直接测。画法在 [`super::paint`]。

use std::time::{Duration, Instant};

use crate::theme::aurora::{
    AuroraState, DONE_FLASH_PEAK, DONE_FLASH_RISE, Edge, Layers, PLACE, PLACE_NEW_SESSION,
    Placement, Tier,
};
use crate::theme::motion::{
    AURORA_DRIFT, AURORA_DRIFT_SHORT, AURORA_EDGE, AURORA_FADE, DONE_FLASH, Motion, VIEW_CURTAIN,
    VIEW_SWAP,
};

/// 界面现在的状况。变了哪一项，极光自己决定怎么过渡
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Scene {
    /// 决定颜色、亮度和窗口边缘
    pub state: AuroraState,
    /// 推进到第几步。数字一变，贴图就平移一次
    pub step: usize,
    /// 正在看哪个画面，编号由调用方定。编号一变，光幕就扫过一次
    pub view: usize,
}

/// 眼下按什么规矩画
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Mode {
    pub tier: Tier,
    pub reduced: bool,
    /// 显卡吃紧的第一步：平移用短的时长
    pub short_drift: bool,
}

/// 一段播放：什么时候开始，等多久，播多久
#[derive(Clone, Copy, Debug)]
struct Play {
    start: Instant,
    delay: Duration,
    duration: Duration,
}

impl Play {
    fn new(motion: &Motion, mode: Mode, now: Instant) -> Self {
        let (delay, duration) = motion.timing(mode.reduced);
        Self {
            start: now,
            delay,
            duration,
        }
    }

    /// 时长是 0，直接到位
    fn none(now: Instant) -> Self {
        Self {
            start: now,
            delay: Duration::ZERO,
            duration: Duration::ZERO,
        }
    }

    /// 线性进度。播完是 `None`
    fn progress(&self, now: Instant) -> Option<f32> {
        let elapsed = now
            .saturating_duration_since(self.start)
            .saturating_sub(self.delay);
        (elapsed < self.duration).then_some(elapsed.as_secs_f32() / self.duration.as_secs_f32())
    }
}

/// 一个数值从哪里走到哪里
#[derive(Clone, Copy, Debug)]
struct Ramp {
    from: f32,
    to: f32,
    play: Play,
}

impl Ramp {
    fn at(&self, now: Instant, motion: &Motion) -> f32 {
        match self.play.progress(now) {
            Some(t) => self.from + (self.to - self.from) * motion.easing().sample(t),
            None => self.to,
        }
    }
}

/// 一层贴图的不透明度。完成时先闪亮再落下来，其他时候直接走过去
#[derive(Clone, Copy, Debug)]
struct Level {
    ramp: Ramp,
    flash: bool,
}

impl Level {
    fn at(&self, now: Instant) -> f32 {
        let Ramp { from, to, play } = self.ramp;
        let Some(t) = play.progress(now).filter(|_| self.flash) else {
            return self.ramp.at(now, &AURORA_FADE);
        };
        let ease = |t: f32| DONE_FLASH.easing().sample(t);
        if t < DONE_FLASH_RISE {
            from + (DONE_FLASH_PEAK - from) * ease(t / DONE_FLASH_RISE)
        } else {
            let fall = (t - DONE_FLASH_RISE) / (1. - DONE_FLASH_RISE);
            DONE_FLASH_PEAK + (to - DONE_FLASH_PEAK) * ease(fall)
        }
    }
}

/// 某一刻该画成什么样
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Shown {
    pub layers: Layers,
    pub place: Placement,
    /// 底部压暗的程度，新会话页没有
    pub dim: f32,
    /// 贴图平移到哪里，在 0 和 1 之间来回
    pub drift: f32,
    pub edge: Edge,
    /// 光幕走到哪里，没有光幕时是 `None`
    pub curtain: Option<f32>,
    /// 还有东西没播完，要接着画下一帧
    pub moving: bool,
}

pub(super) struct Stage {
    scene: Scene,
    mode: Mode,
    work: Level,
    ask: Level,
    /// 0 是会话画面的位置，1 是新会话页的位置
    place: Ramp,
    drift: Ramp,
    /// 从哪个样子换到哪个样子
    edge: ([Edge; 2], Play),
    curtain: Option<Play>,
}

impl Stage {
    /// 第一次出现直接是最终的样子，不播放
    pub fn new(scene: Scene, mode: Mode, now: Instant) -> Self {
        let still = |to: f32| Ramp {
            from: to,
            to,
            play: Play::none(now),
        };
        let level = |to: f32| Level {
            ramp: still(to),
            flash: false,
        };
        let Layers { work, ask } = scene.state.layers_at(mode.tier, mode.reduced);
        Self {
            scene,
            mode,
            work: level(work),
            ask: level(ask),
            place: still(place(scene.state)),
            drift: still(0.),
            edge: ([scene.state.edge(), scene.state.edge()], Play::none(now)),
            curtain: None,
        }
    }

    pub fn scene(&self) -> Scene {
        self.scene
    }

    /// 换到新的状况。返回多久之后换画面内容：光幕正好盖住的那一刻；没有光幕就是 0
    pub fn set(&mut self, scene: Scene, now: Instant) -> Duration {
        let before = std::mem::replace(&mut self.scene, scene);
        if scene.state != before.state {
            self.recolor(before.state, now);
        }
        if scene.step != before.step && self.mode.tier == Tier::Full {
            self.drift_on(now);
        }
        if scene.view != before.view && self.mode.tier == Tier::Full && !self.mode.reduced {
            self.curtain = Some(Play::new(&VIEW_CURTAIN, self.mode, now));
            return VIEW_SWAP.timing(false).0;
        }
        Duration::ZERO
    }

    /// 换了档位，或者减少动效开了、关了。从现在的样子接着走，不跳
    pub fn set_mode(&mut self, mode: Mode, now: Instant) {
        if mode == self.mode {
            return;
        }
        let before = std::mem::replace(&mut self.mode, mode);
        if (before.tier, before.reduced) == (mode.tier, mode.reduced) {
            // 只是平移的时长变了，下一次平移才用得上
            return;
        }
        let drift = self.drift.at(now, &AURORA_DRIFT);
        self.recolor(self.scene.state, now);
        // 播到一半的停在原地：跳回去反而看得见
        if mode.tier != Tier::Full || mode.reduced {
            self.curtain = None;
            self.drift = Ramp {
                from: drift,
                to: drift,
                play: Play::none(now),
            };
        }
    }

    /// 贴图刚准备好：从看不见渐渐亮起来
    pub fn reveal(&mut self, now: Instant) {
        self.work = self.level(0., self.work.ramp.to, now);
        self.ask = self.level(0., self.ask.ramp.to, now);
    }

    fn level(&self, from: f32, to: f32, now: Instant) -> Level {
        Level {
            ramp: Ramp {
                from,
                to,
                play: Play::new(&AURORA_FADE, self.mode, now),
            },
            flash: false,
        }
    }

    fn recolor(&mut self, before: AuroraState, now: Instant) {
        let shown = self.at(now);
        let state = self.scene.state;
        let target = state.layers_at(self.mode.tier, self.mode.reduced);
        self.work = self.level(shown.layers.work, target.work, now);
        self.ask = self.level(shown.layers.ask, target.ask, now);
        if state == AuroraState::Done && before != state && self.mode.tier != Tier::Static {
            self.work.flash = true;
            self.work.ramp.play = Play::new(&DONE_FLASH, self.mode, now);
        }
        if self.mode.tier == Tier::Lite {
            self.take_turns();
        }
        self.place = Ramp {
            from: self.place.at(now, &AURORA_FADE),
            to: place(state),
            play: Play::new(&AURORA_FADE, self.mode, now),
        };
        // 精简档去掉大面积外发光的变化，边缘直接换
        let play = match self.mode.tier {
            Tier::Full => Play::new(&AURORA_EDGE, self.mode, now),
            Tier::Lite | Tier::Static => Play::none(now),
        };
        self.edge = ([shown.edge, state.edge()], play);
    }

    /// 精简档同时只画一层：旧的先暗下去，新的再亮起来，加起来还是原来那么久
    fn take_turns(&mut self) {
        let (leaving, coming) = if self.work.ramp.to > 0. {
            (&mut self.ask, &mut self.work)
        } else {
            (&mut self.work, &mut self.ask)
        };
        if leaving.ramp.from <= 0. {
            return;
        }
        let half = leaving.ramp.play.duration / 2;
        leaving.ramp.play.duration = half;
        coming.ramp.play.delay = half;
        coming.ramp.play.duration = coming.ramp.play.duration.saturating_sub(half);
    }

    /// 从现在的位置走到另一头。上一次还没走完时，掉头或者接着走都不会跳
    fn drift_on(&mut self, now: Instant) {
        if self.mode.reduced {
            // 不移动，连终点也不换，免得每一步都跳一下
            return;
        }
        // 两种平移的曲线相同，只有时长不同，所以算位置时不用区分
        let motion = if self.mode.short_drift {
            AURORA_DRIFT_SHORT
        } else {
            AURORA_DRIFT
        };
        self.drift = Ramp {
            from: self.drift.at(now, &AURORA_DRIFT),
            // 停在半路时（中途降过档）往远的一头走
            to: if self.drift.to < 0.5 { 1. } else { 0. },
            play: Play::new(&motion, self.mode, now),
        };
    }

    pub fn at(&self, now: Instant) -> Shown {
        let place = self.place.at(now, &AURORA_FADE);
        let lerp = |get: fn(&Placement) -> f32| {
            let (from, to) = (get(&PLACE), get(&PLACE_NEW_SESSION));
            from + (to - from) * place
        };
        let ([from, to], play) = &self.edge;
        let edge = match play.progress(now) {
            Some(t) => Edge::mix(from, to, AURORA_EDGE.easing().sample(t)),
            None => to.clone(),
        };
        let curtain = self.curtain.and_then(|play| play.progress(now));
        let plays = [
            self.work.ramp.play,
            self.ask.ramp.play,
            self.place.play,
            self.drift.play,
            *play,
        ];
        Shown {
            layers: Layers {
                work: self.work.at(now),
                ask: self.ask.at(now),
            },
            place: Placement {
                top: lerp(|place| place.top),
                bottom: lerp(|place| place.bottom),
                side: lerp(|place| place.side),
            },
            dim: 1. - place,
            drift: self.drift.at(now, &AURORA_DRIFT),
            edge,
            curtain: curtain.map(|t| VIEW_CURTAIN.easing().sample(t)),
            moving: curtain.is_some() || plays.iter().any(|play| play.progress(now).is_some()),
        }
    }
}

fn place(state: AuroraState) -> f32 {
    f32::from(u8::from(state == AuroraState::NewSession))
}

/// 从一种状态换到另一种，每 25 毫秒看一眼两层的不透明度。给对比度测试用
#[cfg(test)]
pub(crate) fn transition(
    from: AuroraState,
    to: AuroraState,
    tier: Tier,
    reduced: bool,
) -> impl Iterator<Item = (u64, Layers)> {
    let start = Instant::now();
    let mode = Mode {
        tier,
        reduced,
        short_drift: false,
    };
    let scene = |state| Scene {
        state,
        step: 0,
        view: 0,
    };
    let mut stage = Stage::new(scene(from), mode, start);
    stage.set(scene(to), start);
    (0..=2200).step_by(25).map(move |time| {
        let at = start + Duration::from_millis(time);
        (time, stage.at(at).layers)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use AuroraState::*;

    const fn ms(milliseconds: u64) -> Duration {
        Duration::from_millis(milliseconds)
    }

    const FULL: Mode = Mode {
        tier: Tier::Full,
        reduced: false,
        short_drift: false,
    };

    fn scene(state: AuroraState) -> Scene {
        Scene {
            state,
            step: 0,
            view: 0,
        }
    }

    fn modes() -> impl Iterator<Item = Mode> {
        Tier::ALL.into_iter().flat_map(|tier| {
            [false, true].map(|reduced| Mode {
                tier,
                reduced,
                short_drift: false,
            })
        })
    }

    /// 每种状态切到每种状态：开头不跳，结尾正好是规格的数值
    #[test]
    fn every_transition_starts_where_it_was_and_ends_on_target() {
        let start = Instant::now();
        for mode in modes() {
            for from in AuroraState::ALL {
                for to in AuroraState::ALL {
                    let mut stage = Stage::new(scene(from), mode, start);
                    let before = stage.at(start);
                    stage.set(scene(to), start);
                    let after = stage.at(start + ms(2200));
                    assert!(!after.moving, "{mode:?} {from:?} {to:?}");
                    assert_eq!(after.layers, to.layers_at(mode.tier, mode.reduced));
                    assert_eq!(after.edge, to.edge());
                    let still = mode.reduced || mode.tier == Tier::Static;
                    if !still {
                        let first = stage.at(start).layers;
                        assert!((first.work - before.layers.work).abs() < 1e-3);
                        assert!((first.ask - before.layers.ask).abs() < 1e-3);
                    }
                }
            }
        }
    }

    #[test]
    fn timings_follow_the_spec() {
        let start = Instant::now();
        let mut stage = Stage::new(scene(Idle), FULL, start);
        stage.set(scene(Work), start);
        assert!(stage.at(start + ms(1099)).moving);
        assert!(!stage.at(start + ms(1100)).moving);
        // 边缘从原来的样子开始，900 毫秒就到位
        assert_eq!(stage.at(start).edge.line, Idle.edge().line);
        assert_eq!(stage.at(start + ms(900)).edge, Work.edge());
        assert_ne!(stage.at(start + ms(800)).edge, Work.edge());

        stage.set(
            Scene {
                step: 1,
                ..scene(Work)
            },
            start + ms(2000),
        );
        assert!(stage.at(start + ms(6999)).moving);
        let end = stage.at(start + ms(7000));
        assert!(!end.moving);
        assert_eq!(end.drift, 1.);
    }

    #[test]
    fn done_flashes_to_the_peak_and_settles() {
        let start = Instant::now();
        let mut stage = Stage::new(scene(Work), FULL, start);
        stage.set(scene(Done), start);
        let level = |time| stage.at(start + ms(time)).layers.work;
        let peak = (0..=2200).step_by(10).map(level).fold(0., f32::max);
        assert!((0.99..=1.).contains(&peak), "{peak}");
        assert!((level(770) - 1.).abs() < 0.01);
        assert_eq!(level(2200), 0.55);
        assert!(stage.at(start + ms(2199)).moving);
    }

    /// 播到一半又变了：从当时的样子接着走
    #[test]
    fn interruptions_do_not_jump() {
        let start = Instant::now();
        for mode in modes().filter(|mode| !mode.reduced) {
            let mut stage = Stage::new(scene(Work), mode, start);
            let mut now = start;
            let mut last = stage.at(now);
            let script = [
                (Ask, 300),
                (Done, 500),
                (Ask, 200),
                (NewSession, 400),
                (Idle, 1500),
            ];
            for (step, (state, wait)) in script.into_iter().enumerate() {
                let changed = Scene {
                    state,
                    step: step + 1,
                    view: 0,
                };
                stage.set(changed, now);
                for _ in 0..wait / 10 {
                    now += ms(10);
                    let shown = stage.at(now);
                    for (a, b) in [
                        (last.layers.work, shown.layers.work),
                        (last.layers.ask, shown.layers.ask),
                        (last.drift, shown.drift),
                        (last.dim, shown.dim),
                    ] {
                        assert!((a - b).abs() < 0.06, "{mode:?} {state:?} {a} {b}");
                    }
                    last = shown;
                }
            }
        }
    }

    /// 规格第 8 节：精简档同时只画一层，不平移，没有光幕，边缘直接换
    #[test]
    fn lite_draws_one_layer_at_a_time() {
        let start = Instant::now();
        let mode = Mode {
            tier: Tier::Lite,
            ..FULL
        };
        for from in AuroraState::ALL {
            for to in AuroraState::ALL {
                let mut stage = Stage::new(scene(from), mode, start);
                let next = Scene {
                    state: to,
                    step: 1,
                    view: 1,
                };
                assert_eq!(stage.set(next, start), Duration::ZERO);
                for time in (0..2300).step_by(20) {
                    let shown = stage.at(start + ms(time));
                    let Layers { work, ask } = shown.layers;
                    assert!(work == 0. || ask == 0., "{from:?} {to:?} {time}");
                    assert_eq!(shown.drift, 0.);
                    assert_eq!(shown.curtain, None);
                    assert_eq!(shown.edge, to.edge());
                }
            }
        }
        // 换色仍有过渡
        let mut stage = Stage::new(scene(Work), mode, start);
        stage.set(scene(Ask), start);
        assert!(stage.at(start + ms(275)).layers.work < 0.85);
        assert!(stage.at(start + ms(1000)).layers.ask > 0.);
        assert!(stage.at(start + ms(1000)).layers.ask < 0.95);
    }

    /// 规格第 7 节：减少动效时极光和边缘光当场换到新颜色，没有位移和光幕；静态档也一样
    #[test]
    fn reduced_motion_and_static_tier_never_move() {
        let start = Instant::now();
        for mode in modes().filter(|mode| mode.reduced || mode.tier == Tier::Static) {
            // 静态档会强制打开减少动效，这里和实际一致
            let mode = Mode {
                reduced: true,
                ..mode
            };
            let mut stage = Stage::new(scene(Idle), mode, start);
            for (step, state) in AuroraState::ALL.into_iter().enumerate() {
                let next = Scene {
                    state,
                    step: step + 1,
                    view: step + 1,
                };
                assert_eq!(stage.set(next, start), Duration::ZERO);
                let shown = stage.at(start);
                assert!(!shown.moving, "{mode:?} {state:?}");
                assert_eq!(shown.layers, state.layers_at(mode.tier, true));
                assert_eq!(shown.edge, state.edge());
                assert_eq!((shown.drift, shown.curtain), (0., None));
            }
        }
    }

    #[test]
    fn switching_views_sweeps_the_curtain_once() {
        let start = Instant::now();
        let mut stage = Stage::new(scene(Work), FULL, start);
        let next = Scene {
            view: 1,
            ..scene(Work)
        };
        assert_eq!(stage.set(next, start), ms(250));
        assert!(stage.at(start + ms(100)).curtain.is_some());
        assert!(stage.at(start + ms(719)).moving);
        assert!(!stage.at(start + ms(720)).moving);
        // 重复设置同样的状况，什么都不发生
        assert_eq!(stage.set(next, start + ms(3000)), Duration::ZERO);
        assert!(!stage.at(start + ms(3000)).moving);
    }

    /// 播到一半降档：平移停在原地，光幕收掉，颜色照常走完
    #[test]
    fn dropping_a_tier_mid_flight_is_smooth() {
        let start = Instant::now();
        let mut stage = Stage::new(scene(Work), FULL, start);
        let next = Scene {
            state: Done,
            step: 1,
            view: 1,
        };
        stage.set(next, start);
        let at = start + ms(600);
        let before = stage.at(at);
        let lite = Mode {
            tier: Tier::Lite,
            ..FULL
        };
        stage.set_mode(lite, at);
        let after = stage.at(at);
        assert_eq!(after.drift, before.drift);
        assert_eq!(after.curtain, None);
        assert!((after.layers.work - before.layers.work).abs() < 1e-3);
        assert!(!stage.at(at + ms(1100)).moving);
    }

    #[test]
    fn a_shorter_drift_ends_sooner() {
        let start = Instant::now();
        let mode = Mode {
            short_drift: true,
            ..FULL
        };
        let mut stage = Stage::new(scene(Work), mode, start);
        let next = Scene {
            step: 1,
            ..scene(Work)
        };
        stage.set(next, start);
        assert!(stage.at(start + ms(1999)).moving);
        assert!(!stage.at(start + ms(2000)).moving);
    }

    #[test]
    fn late_textures_fade_in() {
        let start = Instant::now();
        let mut stage = Stage::new(scene(Work), FULL, start);
        stage.reveal(start);
        assert_eq!(stage.at(start).layers.work, 0.);
        assert_eq!(stage.at(start + ms(1100)).layers.work, 0.85);
    }
}
