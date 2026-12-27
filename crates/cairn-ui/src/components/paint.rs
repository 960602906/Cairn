//! 自绘图形共用的几何。

use gpui_kit::{
    Background, Hsla, LineCap, LineJoin, PathBuilder, PathStyle, Pixels, Point, StrokeOptions,
    Window, linear_color_stop, linear_gradient, point, px,
};

/// 把一张小画布上的坐标换成窗口坐标
#[derive(Clone, Copy)]
pub(super) struct Place {
    pub origin: Point<Pixels>,
    pub scale: f32,
}

impl Place {
    pub fn at(&self, (x, y): (f32, f32)) -> Point<Pixels> {
        self.origin + point(px(x * self.scale), px(y * self.scale))
    }

    pub fn length(&self, length: f32) -> Pixels {
        px(length * self.scale)
    }
}

/// 圆头圆角的描边
pub(super) fn stroke(width: Pixels) -> PathBuilder {
    PathBuilder::stroke(width).with_style(PathStyle::Stroke(StrokeOptions {
        line_width: width.into(),
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..StrokeOptions::default()
    }))
}

pub(super) fn circle(path: &mut PathBuilder, place: Place, center: (f32, f32), radius: f32) {
    let radii = point(place.length(radius), place.length(radius));
    let (left, right) = (
        place.at((center.0 - radius, center.1)),
        place.at((center.0 + radius, center.1)),
    );
    path.move_to(right);
    path.arc_to(radii, px(0.), false, true, left);
    path.arc_to(radii, px(0.), false, true, right);
    path.close();
}

/// 从 `start` 度开始顺时针画 `sweep` 度，0 度在正上方
pub(super) fn arc(
    path: &mut PathBuilder,
    place: Place,
    center: (f32, f32),
    radius: f32,
    start: f32,
    sweep: f32,
) {
    let radii = point(place.length(radius), place.length(radius));
    let end = |degrees| place.at(on_circle(center, radius, degrees));
    path.move_to(end(start));
    path.arc_to(radii, px(0.), sweep > 180., true, end(start + sweep));
}

/// 圆上的一点，0 度在正上方，顺时针增加
pub(super) fn on_circle((x, y): (f32, f32), radius: f32, degrees: f32) -> (f32, f32) {
    let (sin, cos) = degrees.to_radians().sin_cos();
    (x + radius * sin, y - radius * cos)
}

pub(super) fn line(path: &mut PathBuilder, place: Place, points: &[(f32, f32)]) {
    let mut points = points.iter().map(|at| place.at(*at));
    if let Some(first) = points.next() {
        path.move_to(first);
        points.for_each(|next| path.line_to(next));
    }
}

pub(super) fn draw(path: PathBuilder, color: impl Into<Background>, window: &mut Window) {
    // 只有空路径会失败，没有东西可画
    if let Ok(path) = path.build() {
        window.paint_path(path, color);
    }
}

/// 从上到下
pub(super) fn downward([top, bottom]: [Hsla; 2]) -> Background {
    linear_gradient(
        180.,
        linear_color_stop(top, 0.),
        linear_color_stop(bottom, 1.),
    )
}

/// 从左到右
pub(super) fn rightward([left, right]: [Hsla; 2]) -> Background {
    linear_gradient(
        90.,
        linear_color_stop(left, 0.),
        linear_color_stop(right, 1.),
    )
}

/// 一笔画到全长的 `progress` 时经过的点
pub(super) fn partial(points: &[(f32, f32)], progress: f32) -> Vec<(f32, f32)> {
    let length = |a: (f32, f32), b: (f32, f32)| (b.0 - a.0).hypot(b.1 - a.1);
    let total: f32 = points.windows(2).map(|pair| length(pair[0], pair[1])).sum();
    let mut left = total * progress.clamp(0., 1.);
    let mut drawn: Vec<_> = points.first().copied().into_iter().collect();
    for pair in points.windows(2) {
        if left <= 0. {
            break;
        }
        let (from, to) = (pair[0], pair[1]);
        let part = (left / length(from, to)).min(1.);
        drawn.push((
            from.0 + (to.0 - from.0) * part,
            from.1 + (to.1 - from.1) * part,
        ));
        left -= length(from, to);
    }
    drawn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_follows_the_line() {
        // 两段等长的折线
        let line = [(0., 0.), (4., 0.), (4., 4.)];
        assert_eq!(partial(&line, 0.), [(0., 0.)]);
        assert_eq!(partial(&line, 0.25), [(0., 0.), (2., 0.)]);
        assert_eq!(partial(&line, 0.75), [(0., 0.), (4., 0.), (4., 2.)]);
        assert_eq!(partial(&line, 1.), line);
        // 曲线越过终点时不多画
        assert_eq!(partial(&line, 1.2), line);
        assert!(partial(&[], 0.5).is_empty());
    }

    #[test]
    fn angles_start_at_the_top_and_go_clockwise() {
        let near = |(x, y): (f32, f32), (a, b): (f32, f32)| {
            assert!((x - a).abs() < 1e-4 && (y - b).abs() < 1e-4, "{x} {y}");
        };
        near(on_circle((10., 10.), 8., 0.), (10., 2.));
        near(on_circle((10., 10.), 8., 90.), (18., 10.));
        near(on_circle((10., 10.), 8., 180.), (10., 18.));
    }
}
