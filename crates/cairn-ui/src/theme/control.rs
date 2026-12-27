//! 基础组件的外观数值，要改只改这个文件。
//!
//! 注释里标了小节号的，数值写在设计规格的那一节，要和规格一起改。
//! 其余的默认取自效果图：规格说"没写到的，去效果图里看"。

use gpui_kit::{BoxShadow, Hsla, Pixels, Point, px};

use super::color::{self, hex, rgba, with_alpha};
use super::shadow::glow;

/// 焦点框的线宽
pub const FOCUS_WIDTH: Pixels = px(2.);
/// 焦点框和组件之间的空隙
pub const FOCUS_OFFSET: Pixels = px(2.);

/// 按钮
pub mod button {
    use super::*;

    pub const PADDING: Pixels = px(14.);
    pub const SMALL_PADDING: Pixels = px(11.);
    pub const GAP: Pixels = px(6.);

    /// 悬停时的描边
    pub const BORDER_HOVER: Hsla = color::TEXT_3;
    /// 主要按钮悬停
    pub const PRIMARY_HOVER: Hsla = hex(0x8CFFC8);
    pub const PRIMARY_GLOW: BoxShadow = glow(with_alpha(color::WORK, 0.45), 18., false);
    /// 等待决定按钮悬停
    pub const ASK_HOVER: Hsla = hex(0xFF7299);
    pub const ASK_GLOW: BoxShadow = glow(with_alpha(color::ASK, 0.60), 20., false);

    /// 主要按钮按下：比平时暗一档，见规格 2.6 节
    pub const PRIMARY_PRESSED: Hsla = hex(0x4FD99A);
    /// 等待决定按钮按下：比平时暗一档，见规格 2.6 节
    pub const ASK_PRESSED: Hsla = hex(0xEC5480);
    /// 悬停时上浮的距离，按下时落回去，见规格第 4 节
    pub const LIFT: Pixels = px(1.);
}

/// 禁用，见规格 2.6 节。不降低不透明度，否则文字对比度会低于 4.5:1；
/// 改成去掉填充和光，文字换成最次一级，描边换成分隔线的颜色
pub mod disabled {
    use super::*;

    pub const TEXT: Hsla = color::TEXT_3;
    pub const BORDER: Hsla = color::LINE;
    /// 原本有填充的按钮，禁用后留一层很淡的底，还看得出是按钮
    pub const FILL: Hsla = with_alpha(color::HOVER, 0.05);
}

/// 键帽
pub mod keycap {
    use super::*;

    pub const TEXT_SIZE: Pixels = px(11.);
    pub const HEIGHT: Pixels = px(18.);
    pub const MIN_WIDTH: Pixels = px(18.);
    pub const PADDING: Pixels = px(4.);
    /// 连着的两个键帽之间
    pub const GAP: Pixels = px(3.);
    /// 键帽的颜色跟着所在的文字走，描边再淡一些，见规格 2.6 节
    pub const BORDER_OPACITY: f32 = 0.72;
    /// 效果图里字和描边一样是 .72，放在玫红按钮上只有 4.17，所以规格 2.6 节定为 .90
    pub const TEXT_OPACITY: f32 = 0.90;
}

/// 标题栏里的胶囊
pub mod capsule {
    use super::*;

    pub const FILL: Hsla = rgba(5, 9, 11, 0.74);
    pub const HOVER: Hsla = rgba(20, 40, 36, 0.90);
    /// 按下：在悬停的底色上再亮一点，见规格 2.6 节
    pub const PRESSED: Hsla = rgba(30, 58, 52, 0.94);
    pub const PADDING: Pixels = px(13.);
    /// 左端放 logo 时让出的距离
    pub const LOGO_PADDING: Pixels = px(7.);
    pub const GAP: Pixels = px(8.);
    /// 标题后面的说明
    pub const SUBTITLE: Hsla = hex(0xA9BAB3);

    /// 计数
    pub const COUNT_FILL: Hsla = color::TEXT;
    pub const COUNT_TEXT: Hsla = color::GROUND;
    pub const COUNT_PADDING: Pixels = px(6.);
    pub const COUNT_RADIUS: Pixels = px(9.);
}

/// 状态胶囊
pub mod status {
    use super::*;

    pub const FILL: Hsla = rgba(5, 9, 11, 0.82);
    pub const PADDING: Pixels = px(15.);
    pub const GAP: Pixels = px(10.);
    pub const DOT: Pixels = px(8.);

    pub const WORK_BORDER: Hsla = with_alpha(color::WORK, 0.50);
    pub const WORK_GLOW: BoxShadow = glow(with_alpha(color::WORK, 0.22), 16., false);
    pub const ASK_BORDER: Hsla = with_alpha(color::ASK, 0.75);
    pub const ASK_GLOW: BoxShadow = glow(with_alpha(color::ASK, 0.40), 20., false);
    pub const DONE_BORDER: Hsla = with_alpha(color::WORK, 0.40);
}

/// 列表行
pub mod row {
    use super::*;

    pub const PADDING_X: Pixels = px(10.);
    pub const PADDING_Y: Pixels = px(6.);
    pub const GAP: Pixels = px(10.);
    /// 第二行文字的行高
    pub const SUBTITLE_LINE_HEIGHT: Pixels = px(17.);

    pub const MARK: Pixels = px(8.);
    pub const MARK_BORDER: Pixels = px(1.5);
    pub const FAILED_MARK_RADIUS: Pixels = px(2.);
    pub const WORK_MARK_GLOW: BoxShadow = glow(with_alpha(color::WORK, 0.70), 8., false);
    pub const ASK_MARK_GLOW: BoxShadow = glow(with_alpha(color::ASK, 0.80), 8., false);

    /// 当前行：从左到右的渐变和内描边
    pub const CURRENT: [Hsla; 2] = [with_alpha(color::WORK, 0.20), with_alpha(color::WORK, 0.04)];
    pub const CURRENT_BORDER: Hsla = with_alpha(color::WORK, 0.28);
    /// 当前行在等用户决定
    pub const CURRENT_ASK: [Hsla; 2] = [with_alpha(color::ASK, 0.26), with_alpha(color::ASK, 0.05)];
    pub const CURRENT_ASK_BORDER: Hsla = with_alpha(color::ASK, 0.45);
}

/// 标签，见规格 2.6 节和第 4 节。效果图里是一段加粗的彩色小字，没有底色
pub mod tag {
    use super::*;

    /// 给标签垫一层同色的淡底，和旁边的正文分开
    pub const FILL_OPACITY: f32 = 0.12;
    pub const PADDING: Pixels = px(6.);
}

/// 开关
pub mod switch {
    use super::*;

    pub const WIDTH: Pixels = px(38.);
    pub const HEIGHT: Pixels = px(20.);
    pub const PADDING: Pixels = px(3.);
    pub const THUMB: Pixels = px(14.);
    pub const TRAVEL: Pixels = px(18.);

    pub const OFF: Hsla = hex(0x4A4D4E);
    pub const OFF_THUMB: Hsla = hex(0xFFFFFF);
    pub const ON: Hsla = color::ADDED_TEXT;
    pub const ON_THUMB: Hsla = hex(0x0B0B0C);

    /// 悬停时一圈同色的光；关着的没有光，换轨道的颜色。见规格 2.6 节
    pub const HOVER_GLOW: BoxShadow = glow(with_alpha(color::WORK, 0.35), 12., false);
    pub const OFF_HOVER: Hsla = hex(0x5C6163);
    /// 按下时滑块变宽的距离，见规格第 4 节
    pub const SQUASH: Pixels = px(3.);
    /// 禁用时的轨道和滑块，见规格 2.6 节
    pub const DISABLED: Hsla = with_alpha(color::HOVER, 0.14);
    pub const DISABLED_THUMB: Hsla = hex(0x71857D);
}

/// 单行输入
pub mod field {
    use super::*;

    pub const HEIGHT: Pixels = px(32.);
    pub const PADDING: Pixels = px(10.);
    pub const FOCUS_BORDER: Hsla = with_alpha(color::WORK, 0.65);
    pub const FOCUS_GLOW: BoxShadow = glow(with_alpha(color::WORK, 0.16), 22., false);
}

/// 分段选择
pub mod segmented {
    use super::*;

    pub const PADDING_X: Pixels = px(12.);
    /// 滑动的底板和外框之间的空隙，见规格第 4 节
    pub const INSET: Pixels = px(3.);
}

/// 步骤节点。坐标都按 20 × 20 的画布算，圆心在正中
pub mod node {
    use super::*;

    pub const FILL: Hsla = hex(0x07120F);
    pub const RADIUS: f32 = 8.;
    pub const STROKE: f32 = 1.5;

    pub const DONE_BORDER: Hsla = with_alpha(color::WORK, 0.55);
    pub const RUNNING_BORDER: Hsla = with_alpha(color::WORK, 0.20);
    /// 待开始：空心圈，见规格 2.6 节
    pub const PENDING_BORDER: Hsla = with_alpha(color::TEXT_3, 0.60);
    /// 失败：和完成同一个画法，换成删除色，见规格 2.6 节
    pub const FAILED_BORDER: Hsla = with_alpha(color::REMOVED_TEXT, 0.55);

    pub const ARC_STROKE: f32 = 2.2;
    /// 弧线占的角度
    pub const ARC: f32 = 90.;
    /// 减少动效时，静止虚线的线段和空隙，见规格第 7 节
    pub const DASH: [f32; 2] = [3., 4.];

    pub const MARK_STROKE: f32 = 1.8;
    pub const CHECK: [(f32, f32); 3] = [(6.2, 10.3), (8.9, 13.), (13.9, 7.3)];
    /// 失败的叉，两笔，见规格第 4 节
    pub const CROSS: [[(f32, f32); 2]; 2] = [[(7., 7.), (13., 13.)], [(13., 7.), (7., 13.)]];

    pub const RIPPLE_STROKE: f32 = 2.;
    /// 扩散环的起止半径和起始不透明度
    pub const RIPPLE_RADIUS: [f32; 2] = [7., 23.];
    pub const RIPPLE_OPACITY: f32 = 0.95;
}

/// 工具行
pub mod step {
    use super::*;

    /// 左侧竖线
    pub const LINE_WIDTH: Pixels = px(2.);
    pub const LINE: Hsla = with_alpha(color::WORK, 0.34);
    pub const NODE_X: Pixels = px(16.);
    pub const NODE_Y: Pixels = px(3.);

    /// 运行中沿竖线往下跑的亮光
    pub const COMET_X: Pixels = px(24.);
    pub const COMET_WIDTH: Pixels = px(4.);
    pub const COMET_HEIGHT: Pixels = px(16.);
    pub const COMET: Hsla = hex(0xD6FFE9);
    /// 亮光顶端的起止位置
    pub const COMET_RANGE: [f32; 2] = [-14., 26.];

    /// 悬停时目标文字变成纯白
    pub const TARGET_HOVER: Hsla = hex(0xFFFFFF);
}

/// 光带扫过
pub mod sweep {
    use super::*;

    /// 步骤完成：光带宽度占整行的比例，和最亮处的颜色
    pub const STEP_WIDTH: f32 = 0.24;
    pub const STEP: Hsla = with_alpha(color::WORK, 0.26);
    /// 接受改动：光带后段，和前缘很窄的亮头
    pub const ACCEPT_WIDTH: f32 = 0.32;
    pub const ACCEPT: Hsla = with_alpha(color::WORK, 0.30);
    pub const ACCEPT_HEAD_WIDTH: f32 = 0.03;
    pub const ACCEPT_HEAD: Hsla = step::COMET;
}

/// logo 外面一圈很淡的薄荷色光，和落在下方的影子
pub const LOGO_SHADOWS: [BoxShadow; 2] = [
    BoxShadow {
        offset: Point {
            x: px(0.),
            y: px(14.),
        },
        ..glow(rgba(0, 0, 0, 0.50), 34., false)
    },
    glow(with_alpha(color::WORK, 0.30), 34., false),
];
