//! 大面积特效的开关点：减少动效和当前档位都从这里管，组件不用知道档位。
//!
//! 档位怎么划分见设计规格第 8 节，当前是哪一档见 [`crate::aurora::tier`]。

use gpui_kit::App;

use crate::aurora;
use crate::theme::aurora::Tier;

/// 会让一大片画面重画的特效
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    /// 光带扫过一行
    Sweep,
    /// 步骤节点外的扩散环
    Ripple,
    /// 外发光随状态变化
    Glow,
}

impl Effect {
    /// 现在要不要显示这种特效。[`Effect::Glow`] 关掉时，光直接到位，不做过渡
    pub fn enabled(self, cx: &App) -> bool {
        // 静态档会打开减少动效，所以这里不用单独判断它
        !cx.reduce_motion()
            && match self {
                Self::Sweep => true,
                Self::Ripple | Self::Glow => aurora::tier(cx) == Tier::Full,
            }
    }
}
