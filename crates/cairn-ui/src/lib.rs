//! 界面层：主题、组件、消息流、输入框、审阅、设置。
//! 只依赖会话层和协议；读写设置也通过命令，不直接碰存储。

// 先把依赖边立好；真正用到某个 crate 后，删掉它对应的这一行
use cairn_protocol as _;
use cairn_session as _;

pub mod aurora;
pub mod components;
pub mod theme;
