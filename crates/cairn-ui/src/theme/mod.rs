//! 主题：设计令牌、gpui-kit 的配色、减少动效。
//!
//! 数值都来自设计规格 `docs/design-aurora.md`，这里是代码里唯一的来源。
//! 只有一套深色主题，所以令牌是常量，读取没有开销：
//!
//! ```ignore
//! use cairn_ui::theme::{color, radius, shadow, space, text, TextRoleExt as _};
//!
//! div()
//!     .p(space::LG)
//!     .rounded(radius::PANEL)
//!     .bg(color::PANEL)
//!     .shadow(shadow::PANEL.to_vec())
//!     .text_role(text::BODY, cx)
//!     .text_color(color::TEXT)
//! ```

pub mod aurora;
pub mod color;
pub mod control;
pub mod motion;
pub mod shadow;
pub mod text;

mod kit;
mod reduce_motion;
mod size;

#[cfg(test)]
mod contrast;
#[cfg(test)]
mod guard;

use gpui_kit::App;

pub(crate) use reduce_motion::force_reduce_motion;
pub use reduce_motion::{
    ReduceMotion, follow_system_settings, reduce_motion_setting, set_reduce_motion_setting,
};
pub use size::{layout, radius, ring, space};
pub use text::TextRoleExt;

/// 启动时调用一次，在 `gpui_kit::init` 之后、打开窗口之前。
pub fn init(cx: &mut App) {
    text::init(cx);
    kit::init(cx);
    set_reduce_motion_setting(ReduceMotion::default(), cx);
}
