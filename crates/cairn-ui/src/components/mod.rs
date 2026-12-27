//! 基础组件：外观按 `docs/design-aurora.md`，行为尽量用 gpui-kit 的。
//!
//! - 数值都取自 [`theme`](crate::theme)，组件自己的外观集中在
//!   [`theme::control`](crate::theme::control)，改外观不用动这里。
//! - 能操作的组件都有 [`ControlState`] 列出的五种状态，`preview` 可以强制显示其中一种，
//!   给陈列页用；强制显示时不响应操作，也不参与 Tab 切换。
//! - 焦点框只在用键盘时出现，用鼠标点不会出现。
//! - 动作在状态变化时播放一次。组件第一次出现时直接显示当前状态，不播放。
//! - 大面积特效先问 [`effects`]，显卡吃紧时从那里关掉。

mod button;
mod capsule;
mod effects;
mod interaction;
mod keycap;
mod list_row;
mod logo;
mod paint;
mod panel;
mod playback;
mod rolling_number;
mod segmented;
mod status;
mod step;
mod sweep;
mod switch;
mod tag;
mod text;
mod text_field;

#[cfg(test)]
mod tests;

pub use button::{Button, ButtonKind};
pub use capsule::Capsule;
pub use effects::Effect;
pub use interaction::ControlState;
pub use keycap::Keycaps;
pub use list_row::{ListRow, Mark};
pub use logo::Logo;
pub use panel::{Panel, PanelKind, corner_clearance};
pub use rolling_number::RollingNumber;
pub use segmented::Segmented;
pub use status::{Status, StatusCapsule};
pub use step::{StepNode, StepRow, StepStatus};
pub use sweep::Sweep;
pub use switch::Switch;
pub use tag::{Tag, TagKind};
pub use text_field::TextField;
