//! 大面积特效的开关点。
//!
//! 现在只看减少动效。自动降级（路线文档 M1-05）做好后，把当前档位接到
//! [`Effect::enabled`]：精简档对扩散环和大面积外发光返回 `false`，静态档全部返回 `false`。
//! 调用的地方都已经处理了"不显示"的情况，不用再改组件。

use gpui_kit::App;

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
        match self {
            Self::Sweep | Self::Ripple | Self::Glow => !cx.reduce_motion(),
        }
    }
}
