//! 尺寸令牌，数值见设计规格第 4 节；进度环的几何见第 6 节。

use gpui_kit::{Pixels, px};

/// 间距。基数 4，常用下面四档。
pub mod space {
    use super::*;

    pub const UNIT: Pixels = px(4.);
    pub const SM: Pixels = px(8.);
    pub const MD: Pixels = px(10.);
    pub const LG: Pixels = px(14.);
    pub const XL: Pixels = px(20.);
}

/// 圆角
pub mod radius {
    use super::*;

    pub const PANEL: Pixels = px(14.);
    /// 卡片与控件
    pub const CONTROL: Pixels = px(8.);
    /// 键帽与行内代码
    pub const KEYCAP: Pixels = px(4.);
    /// 标题栏里的胶囊
    pub const CAPSULE: Pixels = px(16.);
    /// 圆点和节点：超过半边长的部分由渲染器截掉
    pub const CIRCLE: Pixels = px(9999.);
}

/// 窗口骨架和常用行高
pub mod layout {
    use super::*;

    pub const TITLE_BAR_HEIGHT: Pixels = px(56.);
    pub const CAPSULE_HEIGHT: Pixels = px(32.);

    /// 会话栏
    pub const SESSIONS_WIDTH: Pixels = px(244.);
    /// 本轮栏
    pub const TURN_WIDTH: Pixels = px(272.);
    /// 审阅页左栏
    pub const REVIEW_SIDE_WIDTH: Pixels = px(268.);
    /// 设置页左栏
    pub const SETTINGS_SIDE_WIDTH: Pixels = px(220.);
    pub const COLUMN_GAP: Pixels = px(10.);
    pub const WINDOW_PADDING: Pixels = px(10.);
    /// 窗口内宽不超过它时收起本轮栏
    pub const HIDE_TURN_AT: Pixels = px(1180.);
    /// 窗口内宽不超过它时收起会话栏
    pub const HIDE_SESSIONS_AT: Pixels = px(820.);

    /// 工具行自身的高度
    pub const TOOL_ROW_HEIGHT: Pixels = px(26.);
    /// 相邻两行工具的间隔，规格写的是"约 29"
    pub const TOOL_ROW_PITCH: Pixels = px(29.);
    pub const TOOL_ROW_INDENT: Pixels = px(46.);
    /// 工具行左侧竖线的位置
    pub const TOOL_LINE_X: Pixels = px(25.);
    pub const TOOL_NODE: Pixels = px(20.);
    pub const SESSION_ROW_HEIGHT: Pixels = px(49.);
    pub const CODE_ROW_HEIGHT: Pixels = px(20.);

    pub const BUTTON_MIN_HEIGHT: Pixels = px(32.);
    pub const SMALL_BUTTON_MIN_HEIGHT: Pixels = px(28.);

    pub const TITLE_BAR_LOGO: Pixels = px(20.);
    pub const NEW_SESSION_LOGO: Pixels = px(88.);
    /// logo 底板描边占边长的比例
    pub const LOGO_BORDER_RATIO: f32 = 0.01;
}

/// 本轮进度环，坐标都按 [`CANVAS`](ring::CANVAS) 算，角度单位是度
pub mod ring {
    pub const CANVAS: (f32, f32) = (220., 186.);
    /// 整体宽度占栏内宽的比例
    pub const WIDTH_RATIO: f32 = 0.88;

    pub const CENTER: (f32, f32) = (110., 93.);
    pub const RADIUS: f32 = 66.;
    pub const STROKE: f32 = 15.;
    /// 开口朝右，占上下各这么多
    pub const HALF_GAP: f32 = 41.5;
    /// 开口之外的弧长，分段时按总步数平均分
    pub const SWEEP: f32 = 360. - 2. * HALF_GAP;
    /// 分段时每段两端各让出这么多
    pub const SEGMENT_INSET: f32 = 7.7;

    pub const DOT_CENTER: (f32, f32) = (184., 93.);
    pub const DOT_RADIUS: f32 = 9.5;
    /// 等用户决定时圆点外移的距离
    pub const DOT_ASK_SHIFT: f32 = 15.;

    /// 整环"进行中"的不透明度
    pub const IN_PROGRESS_OPACITY: f32 = 0.36;
    /// 完成一步时跑过的亮光占弧长的比例
    pub const PULSE_LENGTH: f32 = 0.16;
}
