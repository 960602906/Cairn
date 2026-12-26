//! 会话层：把事件归约成会话状态，生成和恢复快照，对外发命令。

// 先把依赖边立好；真正用到某个 crate 后，删掉它对应的这一行
use cairn_agent as _;
use cairn_protocol as _;
