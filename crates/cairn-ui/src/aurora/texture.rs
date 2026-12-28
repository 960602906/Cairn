//! 贴图的像素。两张极光、一张光幕，都在启动时算出来，不随程序带图片文件。
//!
//! 画法：一条光带是一条起伏的下沿，加上从下沿往上长的光柱。沿着下沿密密地取点，
//! 每一点往上画一根逐渐变暗、变色的光；光带自己打褶的地方，光柱叠在一起就更亮。
//! 每张贴图叠三条光带。

use std::f32::consts::TAU;

use gpui_kit::{Hsla, Rgba};

use crate::theme::aurora::{ASK_RIBBONS, CURTAIN, Ribbon, WORK_RIBBONS};
use crate::theme::color;

/// 一张贴图：BGRA，颜色没有预先乘过不透明度
pub(super) struct Texture {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

type Rgb = [f32; 3];

/// 正弦起伏：幅度、整个宽度里转几圈、起始相位
struct Wave(f32, f32, f32);

impl Wave {
    fn at(&self, t: f32) -> f32 {
        self.0 * (t * TAU * self.1 + self.2).sin()
    }
}

/// 一条光带的形状。长度都是占贴图高或宽的比例
struct Shape {
    /// 下沿的高度，加上起伏
    base: f32,
    crest: [Wave; 3],
    /// 左右打褶
    fold: [Wave; 2],
    /// 光柱的长度
    length: f32,
    strength: f32,
    /// 光柱往右倾斜多少
    lean: f32,
    seed: u32,
}

const WORK_SHAPES: [Shape; 3] = [
    Shape {
        base: 0.55,
        crest: [
            Wave(0.080, 1.0, 0.4),
            Wave(0.040, 2.3, 1.1),
            Wave(0.012, 5.1, 0.2),
        ],
        fold: [Wave(0.050, 2.1, 0.3), Wave(0.012, 6.0, 1.9)],
        length: 0.21,
        strength: 3.4,
        lean: 0.06,
        seed: 11,
    },
    Shape {
        base: 0.72,
        crest: [
            Wave(0.070, 0.8, 2.6),
            Wave(0.034, 2.9, 0.4),
            Wave(0.010, 6.3, 1.2),
        ],
        fold: [Wave(0.045, 1.8, 2.0), Wave(0.012, 5.2, 0.7)],
        length: 0.15,
        strength: 2.3,
        lean: 0.10,
        seed: 29,
    },
    Shape {
        base: 0.42,
        crest: [
            Wave(0.055, 0.7, 4.4),
            Wave(0.034, 1.9, 3.0),
            Wave(0.008, 4.3, 0.6),
        ],
        fold: [Wave(0.040, 1.4, 1.0), Wave(0.010, 4.4, 0.0)],
        length: 0.27,
        strength: 1.5,
        lean: 0.03,
        seed: 47,
    },
];

const ASK_SHAPES: [Shape; 3] = [
    Shape {
        base: 0.54,
        crest: [
            Wave(0.078, 1.1, 2.9),
            Wave(0.040, 2.2, 0.6),
            Wave(0.012, 4.7, 2.2),
        ],
        fold: [Wave(0.050, 2.0, 1.4), Wave(0.012, 5.6, 0.4)],
        length: 0.21,
        strength: 3.6,
        lean: 0.06,
        seed: 13,
    },
    Shape {
        base: 0.72,
        crest: [
            Wave(0.066, 0.9, 5.1),
            Wave(0.032, 2.7, 1.7),
            Wave(0.010, 6.1, 0.1),
        ],
        fold: [Wave(0.045, 1.7, 0.2), Wave(0.012, 5.0, 1.8)],
        length: 0.15,
        strength: 2.4,
        lean: 0.10,
        seed: 31,
    },
    Shape {
        base: 0.41,
        crest: [
            Wave(0.052, 0.8, 1.2),
            Wave(0.034, 1.8, 5.0),
            Wave(0.008, 4.1, 1.6),
        ],
        fold: [Wave(0.040, 1.5, 3.0), Wave(0.010, 4.6, 2.0)],
        length: 0.27,
        strength: 1.5,
        lean: 0.03,
        seed: 53,
    },
];

/// 在推进：绿色
pub(super) fn work() -> Texture {
    sky(&WORK_SHAPES, &WORK_RIBBONS)
}

/// 等你决定：玫红
pub(super) fn ask() -> Texture {
    sky(&ASK_SHAPES, &ASK_RIBBONS)
}

/// 每个像素宽度里取几个点。打褶会把间距拉大，取少了会露出竖纹
const DENSITY: usize = 3;
/// 光柱从下沿往上的明暗和颜色先算成表，下标是走了几个光柱长度
const TABLE: usize = 512;
const REACH: f32 = 5.;

fn sky(shapes: &[Shape; 3], ribbons: &[Ribbon; 3]) -> Texture {
    const WIDTH: usize = 800;
    const HEIGHT: usize = 450;
    let mut light = vec![[0f32; 3]; WIDTH * HEIGHT];
    for (shape, ribbon) in shapes.iter().zip(ribbons) {
        add_ribbon(&mut light, WIDTH, HEIGHT, shape, ribbon.map(rgb));
    }

    // 再亮也不超过状态色本身：对比度是按那个颜色算的。减掉底色，是因为贴图半透明的地方
    // 会透出一点底色，加起来仍然不能超
    let (limit, ground) = (rgb(ribbons[0][0]), rgb(color::GROUND));
    let limit: Rgb = std::array::from_fn(|c| limit[c] - ground[c]);
    let edge = |t: f32| smooth(t.min(1. - t) / 0.04);
    paint(WIDTH, HEIGHT, 71, |column, row, u, v| {
        let fade = edge(u) * edge(v);
        let light = light[row * WIDTH + column];
        let light: Rgb =
            std::array::from_fn(|c| limit[c] * (1. - (-light[c] / limit[c]).exp()) * fade);
        let alpha = light[0].max(light[1]).max(light[2]).max(1e-6);
        (light.map(|c| c / alpha), alpha)
    })
}

fn add_ribbon(light: &mut [Rgb], width: usize, height: usize, shape: &Shape, colors: [Rgb; 3]) {
    let table: Vec<Rgb> = (0..TABLE)
        .map(|index| {
            let t = index as f32 / TABLE as f32 * REACH;
            let color = if t < 0.9 {
                mix(colors[0], colors[1], smooth(t / 0.9))
            } else {
                mix(colors[1], colors[2], ((t - 0.9) / 1.6).min(1.))
            };
            let fade = (-t * 1.15).exp() * (1. - (t / REACH).powi(3));
            color.map(|c| c * fade)
        })
        .collect();
    let (w, h) = (width as f32, height as f32);
    // 两头各多画一截，打褶时不会缺角
    let count = (w * DENSITY as f32 * 1.3) as usize;
    let sum = |waves: &[Wave], t: f32| waves.iter().map(|wave| wave.at(t)).sum::<f32>();
    let noise = |t: f32, layer: u32| noise(t, shape.seed + layer);
    for index in 0..count {
        let s = index as f32 / count as f32 * 1.3 - 0.15;
        let along = |s: f32| s + sum(&shape.fold, s);
        let x = along(s);
        let crest = shape.base + sum(&shape.crest, s);
        // 光带折回来的地方光柱挤成一根细线，按挤的程度压暗
        let turn = ((along(s + 1e-3) - x) / 1e-3).abs();
        let crowd = (turn + 0.03).min(1.).powf(0.88);
        let (broad, patch, mid, fine) = (
            noise(s * 3.6, 0),
            noise(s * 13., 4),
            noise(s * 42., 1),
            noise(s * 130., 2),
        );
        let rays = 0.34 + 0.40 * mid * mid + 0.26 * fine * mid + 0.25 * patch * patch;
        let strength =
            shape.strength * (0.30 + 0.90 * broad * broad) * rays * crowd / DENSITY as f32;
        let length = shape.length * (0.60 + 0.8 * noise(s * 7., 3)) * (0.70 + 0.55 * mid);
        for row in 0..height {
            let above = crest - (row as f32 + 0.5) / h;
            let color = if above >= 0. {
                match table.get((above / length / REACH * TABLE as f32) as usize) {
                    Some(color) => *color,
                    None => continue,
                }
            } else {
                // 下沿也不是一刀切：一小段软边，加一层更淡的余光
                let glow = 0.72 * (-(above / 0.020).powi(2)).exp() + 0.28 * (above / 0.060).exp();
                if glow < 0.002 {
                    break;
                }
                colors[0].map(|c| c * glow)
            };
            // 落在像素之间，按远近分给三个像素。只分给两个的话，相邻光柱的间距和像素
            // 对不齐，会叠出一层斜纹
            let at = (x + shape.lean * above) * w - 0.5;
            let center = at.round();
            let off = at - center;
            let shares = [
                0.5 * (0.5 - off).powi(2),
                0.75 - off * off,
                0.5 * (0.5 + off).powi(2),
            ];
            for (step, share) in shares.into_iter().enumerate() {
                let column = center + step as f32 - 1.;
                if (0. ..w).contains(&column) {
                    let pixel = &mut light[row * width + column as usize];
                    for (sum, color) in pixel.iter_mut().zip(color) {
                        *sum += color * strength * share;
                    }
                }
            }
        }
    }
}
/// 切换画面时扫过的光幕：前缘陡，后面拖得长，四周淡出
pub(super) fn curtain() -> Texture {
    let colors = CURTAIN.map(rgb);
    paint(560, 320, 79, |_, _, u, v| {
        let s = u + 0.16 * (v - 0.5) + 0.012 * (v * 7. + 1.).sin();
        let body = smooth((s - 0.06) / 0.52) * smooth((0.90 - s) / 0.20);
        let rays = 0.42
            + 0.34 * noise(s * 11., 61)
            + 0.34 * noise(s * 37., 62).powi(2)
            + 0.16 * noise(s * 120., 63);
        let core = (-((s - 0.70) / 0.10).powi(2)).exp();
        let ends = smooth(v / 0.10) * smooth((1. - v) / 0.10);
        let edge = smooth(u / 0.05) * smooth((1. - u) / 0.05);
        let bright = (body * rays * (0.66 + 0.5 * core)).min(1.) * edge * (0.75 + 0.25 * ends);
        let at = v * (colors.len() - 1) as f32;
        let below = (at as usize).min(colors.len() - 2);
        let color = mix(colors[below], colors[below + 1], smooth(at - below as f32));
        // 最亮的一道往白里偏一点
        (mix(color, [1.; 3], 0.28 * core * bright), bright * 0.92)
    })
}

/// 逐像素算出颜色和不透明度，拼成贴图。`draw` 收到像素的下标和 0 到 1 的位置
fn paint(
    width: usize,
    height: usize,
    seed: u32,
    draw: impl Fn(usize, usize, f32, f32) -> (Rgb, f32),
) -> Texture {
    let mut pixels = Vec::with_capacity(width * height * 4);
    for row in 0..height {
        for column in 0..width {
            let u = (column as f32 + 0.5) / width as f32;
            let v = (row as f32 + 0.5) / height as f32;
            let (color, alpha) = draw(column, row, u, v);
            // GPUI 画图片时不加抖动，暗处的渐变会出现色带，所以自己加一点噪点
            let (x, y) = (column as i32, (row * width) as i32);
            let grain = hash(x + y, seed) + hash(x - y, seed + 1) - 1.;
            let alpha = (alpha * 255. + grain * 1.2).round().clamp(0., 255.) as u8;
            let [r, g, b] = color.map(|c| (c * 255.).round() as u8);
            pixels.extend([b, g, r, alpha]);
        }
    }
    Texture {
        width: width as u32,
        height: height as u32,
        pixels,
    }
}

fn rgb(color: Hsla) -> Rgb {
    let Rgba { r, g, b, .. } = color.into();
    [r, g, b]
}

fn mix(from: Rgb, to: Rgb, t: f32) -> Rgb {
    std::array::from_fn(|c| from[c] + (to[c] - from[c]) * t)
}

fn smooth(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// 平滑的一维噪声，0 到 1
fn noise(t: f32, seed: u32) -> f32 {
    let left = t.floor();
    let [from, to] = [0, 1].map(|step| hash(left as i32 + step, seed));
    from + (to - from) * smooth(t - left)
}

/// 把整数打散成 0 到 1 的数，同样的输入总是同样的结果
fn hash(n: i32, seed: u32) -> f32 {
    let mut x = (n as u32).wrapping_mul(2_654_435_769) ^ seed.wrapping_mul(2_246_822_507);
    for multiplier in [739_982_445, 695_872_825] {
        x = (x ^ (x >> 15)).wrapping_mul(multiplier);
    }
    (x ^ (x >> 15)) as f32 / u32::MAX as f32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::color::{ASK, GROUND, WORK};

    fn channels(texture: &Texture) -> impl Iterator<Item = [f32; 4]> {
        let pixels = texture.pixels.as_chunks::<4>().0.iter();
        pixels.map(|pixel| [pixel[2], pixel[1], pixel[0], pixel[3]].map(|c| c as f32 / 255.))
    }

    /// 对比度测试把贴图最亮处当成状态色本身，这里保证真的没有更亮的像素
    #[test]
    fn no_pixel_is_brighter_than_the_state_color() {
        let ground = rgb(GROUND);
        for (texture, limit) in [(work(), WORK), (ask(), ASK)] {
            let limit = rgb(limit);
            let mut brightest: f32 = 0.;
            for [r, g, b, a] in channels(&texture) {
                for (c, value) in [r, g, b].into_iter().enumerate() {
                    let shown = ground[c] + (value - ground[c]) * a;
                    assert!(shown <= limit[c] + 0.5 / 255., "{shown} {}", limit[c]);
                    brightest = brightest.max(shown / limit[c]);
                }
            }
            // 也不能画得太暗，白白浪费规格给的亮度
            assert!(brightest > 0.9, "{brightest}");
        }
    }

    /// 贴图会移动，边上有残留的话会露出一条直线
    #[test]
    fn textures_fade_out_at_the_edges() {
        for texture in [work(), ask()] {
            let (width, height) = (texture.width as usize, texture.height as usize);
            assert_eq!((width, height), (800, 450));
            let alpha = |x: usize, y: usize| texture.pixels[(y * width + x) * 4 + 3];
            for x in 0..width {
                assert!(alpha(x, 0) <= 2 && alpha(x, height - 1) <= 2, "{x}");
            }
            for y in 0..height {
                assert!(alpha(0, y) <= 2 && alpha(width - 1, y) <= 2, "{y}");
            }
        }
        let texture = curtain();
        let (width, height) = (texture.width as usize, texture.height as usize);
        assert_eq!((width, height), (560, 320));
        for y in 0..height {
            for x in [0, width - 1] {
                assert!(texture.pixels[(y * width + x) * 4 + 3] <= 2, "{y}");
            }
        }
    }
}
