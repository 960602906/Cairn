//! agent 层：agent 循环、上下文，以及权限检查的调用点。
//! 下一层的各 crate 互不依赖，需要配合时由这里把接口传进去。

// 先把依赖边立好；真正用到某个 crate 后，删掉它对应的这一行
use cairn_changes as _;
use cairn_mcp as _;
use cairn_model as _;
use cairn_policy as _;
use cairn_protocol as _;
use cairn_store as _;
use cairn_tools as _;
