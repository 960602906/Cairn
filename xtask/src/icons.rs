//! `cargo xtask icons`：从 `assets/brand/` 的 SVG 生成应用图标。
//!
//! 生成物提交进仓库。同一份 `Cargo.lock` 下重复执行，结果逐字节相同，测试会核对。

use std::{fs, path::PathBuf};

use resvg::{
    tiny_skia::{Color, Pixmap, PixmapPaint, Transform},
    usvg,
};

/// 32 以下图形画得更满、环更粗，缩到任务栏大小还认得出来
const SMALL: &str = "cairn-app-small.svg";
const LARGE: &str = "cairn-app.svg";

/// `icon.ico` 里的尺寸和各自的来源，依据 `docs/design-aurora.md` 第 4 节
const ICO_SIZES: [(u32, &str); 9] = [
    (16, SMALL),
    (20, SMALL),
    (24, SMALL),
    (32, LARGE),
    (40, LARGE),
    (48, LARGE),
    (64, LARGE),
    (128, LARGE),
    (256, LARGE),
];
const PNG_SIZE: u32 = 1024;

const ICO: &str = "icon.ico";
const PNG: &str = "icon.png";

/// 生成 `icon.ico` 和 `icon.png`。给了 `sheet` 就再画一张深浅底对照图。
pub fn generate(sheet: Option<&str>) -> Result<(), String> {
    let files = [(PNG, png()?), (ICO, ico()?)];
    for (name, bytes) in &files {
        let path = brand_dir().join(name);
        let same = fs::read(&path).is_ok_and(|old| old == *bytes);
        fs::write(&path, bytes).map_err(|error| format!("写不了 {}：{error}", path.display()))?;
        let state = if same { "没有变化" } else { "已更新" };
        println!("  {name}：{} 字节，{state}", bytes.len());
    }
    if let Some(sheet) = sheet {
        fs::write(sheet, contact_sheet()?).map_err(|error| format!("写不了 {sheet}：{error}"))?;
        println!("  对照图：{sheet}");
    }
    Ok(())
}

fn brand_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../assets/brand")
}

fn png() -> Result<Vec<u8>, String> {
    encode_png(&render(LARGE, PNG_SIZE)?)
}

fn encode_png(pixmap: &Pixmap) -> Result<Vec<u8>, String> {
    pixmap
        .encode_png()
        .map_err(|error| format!("PNG 编码失败：{error}"))
}

/// 把一份 SVG 画成边长 `size` 的正方形。
fn render(name: &str, size: u32) -> Result<Pixmap, String> {
    let path = brand_dir().join(name);
    let svg = fs::read(&path).map_err(|error| format!("读不了 {}：{error}", path.display()))?;
    let tree = usvg::Tree::from_data(&svg, &usvg::Options::default())
        .map_err(|error| format!("{name} 解析失败：{error}"))?;
    // 直接按小尺寸画，不到 1 像素宽的描边会断断续续，所以先放大画再缩回来
    let factor = (2 * PNG_SIZE / size).min(8);
    let mut large = Pixmap::new(size * factor, size * factor).ok_or("尺寸不能是 0")?;
    let scale = (size * factor) as f32 / tree.size().width();
    let transform = Transform::from_scale(scale, scale);
    resvg::render(&tree, transform, &mut large.as_mut());
    shrink(&large, factor)
}

/// 每 `factor` × `factor` 个像素平均成一个。颜色已经乘过透明度，直接平均就是对的
fn shrink(large: &Pixmap, factor: u32) -> Result<Pixmap, String> {
    let size = large.width() / factor;
    let mut small = Pixmap::new(size, size).ok_or("尺寸不能是 0")?;
    let row = large.width() as usize * 4;
    let count = factor * factor;
    for (index, pixel) in small
        .data_mut()
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .enumerate()
    {
        let (x, y) = (index % size as usize, index / size as usize);
        let factor = factor as usize;
        for (channel, value) in pixel.iter_mut().enumerate() {
            let sum: u32 = (0..factor * factor)
                .map(|at| {
                    let (x, y) = (x * factor + at % factor, y * factor + at / factor);
                    u32::from(large.data()[y * row + x * 4 + channel])
                })
                .sum();
            *value = ((sum + count / 2) / count) as u8;
        }
    }
    Ok(small)
}

fn ico() -> Result<Vec<u8>, String> {
    let images = ICO_SIZES
        .iter()
        .map(|&(size, name)| {
            let pixmap = render(name, size)?;
            // 只有 256 用 PNG：更小的尺寸用位图，所有读取图标的程序都认
            let data = if size < 256 {
                bitmap(pixmap)
            } else {
                encode_png(&pixmap)?
            };
            Ok((size, data))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(pack(&images))
}

/// ICO 文件头、目录，然后是各张图。
fn pack(images: &[(u32, Vec<u8>)]) -> Vec<u8> {
    const HEADER: usize = 6;
    const ENTRY: usize = 16;

    let mut file = Vec::new();
    file.extend(0u16.to_le_bytes());
    file.extend(1u16.to_le_bytes());
    file.extend((images.len() as u16).to_le_bytes());
    let mut offset = HEADER + ENTRY * images.len();
    for (size, data) in images {
        // 宽和高各占一个字节，256 记作 0
        file.extend([*size as u8, *size as u8, 0, 0]);
        file.extend(1u16.to_le_bytes());
        file.extend(32u16.to_le_bytes());
        file.extend((data.len() as u32).to_le_bytes());
        file.extend((offset as u32).to_le_bytes());
        offset += data.len();
    }
    for (_, data) in images {
        file.extend(data);
    }
    file
}

/// ICO 里的 32 位位图：信息头、自下而上的 BGRA、按透明度算出的掩码。
fn bitmap(pixmap: Pixmap) -> Vec<u8> {
    let size = pixmap.width();
    let rgba = pixmap.take_demultiplied();
    let rows = || rgba.chunks_exact(size as usize * 4).rev();
    // 掩码每行按 4 字节对齐
    let mask_stride = size.div_ceil(32) as usize * 4;

    let mut data = Vec::new();
    data.extend(40u32.to_le_bytes());
    data.extend(size.to_le_bytes());
    // 高度按图像加掩码算
    data.extend((size * 2).to_le_bytes());
    data.extend(1u16.to_le_bytes());
    data.extend(32u16.to_le_bytes());
    data.extend([0; 24]);
    for row in rows() {
        for pixel in row.as_chunks::<4>().0 {
            data.extend([pixel[2], pixel[1], pixel[0], pixel[3]]);
        }
    }
    for row in rows() {
        let mut mask = vec![0u8; mask_stride];
        for (x, pixel) in row.as_chunks::<4>().0.iter().enumerate() {
            if pixel[3] == 0 {
                mask[x / 8] |= 0x80 >> (x % 8);
            }
        }
        data.extend(mask);
    }
    data
}

/// 各尺寸按实际像素摆在深色和浅色底上，下面一行把最小的三个放大 6 倍。
fn contact_sheet() -> Result<Vec<u8>, String> {
    const GAP: i32 = 28;
    const ZOOM: i32 = 6;
    // 接近 Windows 11 深色、浅色任务栏的底色
    const BACKGROUNDS: [(u8, u8, u8); 2] = [(0x1C, 0x1C, 0x1C), (0xF0, 0xF0, 0xF0)];

    let icons = ICO_SIZES
        .iter()
        .map(|&(size, name)| render(name, size))
        .collect::<Result<Vec<_>, String>>()?;
    let width = icons
        .iter()
        .map(|icon| icon.width() as i32 + GAP)
        .sum::<i32>()
        + GAP;
    let zoomed = 24 * ZOOM;
    let panel = GAP * 3 + 256 + zoomed;
    let mut sheet = Pixmap::new(width as u32, panel as u32 * 2).ok_or("对照图尺寸不对")?;

    for (index, (r, g, b)) in BACKGROUNDS.into_iter().enumerate() {
        let top = panel * index as i32;
        let mut background = Pixmap::new(width as u32, panel as u32).ok_or("对照图尺寸不对")?;
        background.fill(Color::from_rgba8(r, g, b, 255));
        let paint = PixmapPaint::default();
        let mut draw = |icon: &Pixmap, x: i32, y: i32, scale: i32| {
            let at = Transform::from_scale(scale as f32, scale as f32)
                .post_translate(x as f32, y as f32);
            sheet.draw_pixmap(0, 0, icon.as_ref(), &paint, at, None);
        };
        draw(&background, 0, top, 1);
        let (mut x, mut zoom_x) = (GAP, GAP);
        for icon in &icons {
            let size = icon.height() as i32;
            draw(icon, x, top + GAP + 256 - size, 1);
            x += size + GAP;
            if size <= 24 {
                let y = top + GAP * 2 + 256 + zoomed - size * ZOOM;
                draw(icon, zoom_x, y, ZOOM);
                zoom_x += size * ZOOM + GAP;
            }
        }
    }
    encode_png(&sheet)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brand(name: &str) -> Vec<u8> {
        fs::read(brand_dir().join(name)).unwrap()
    }

    fn u32_at(bytes: &[u8], at: usize) -> usize {
        u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
    }

    #[test]
    fn sizes_and_sources_match_the_spec() {
        let of = |source| {
            ICO_SIZES
                .iter()
                .filter(|(_, name)| *name == source)
                .map(|(size, _)| size.to_string())
                .collect::<Vec<_>>()
                .join("、")
        };
        let roadmap = include_str!("../../docs/roadmap.md");
        for text in [
            format!("{} 用 `{SMALL}`", of(SMALL)),
            format!("{} 用 `{LARGE}`", of(LARGE)),
        ] {
            assert!(roadmap.contains(&text), "路线文档里找不到：{text}");
        }
    }

    #[test]
    fn committed_files_are_up_to_date() {
        assert!(brand(ICO) == ico().unwrap(), "重新运行 cargo xtask icons");
        assert!(brand(PNG) == png().unwrap(), "重新运行 cargo xtask icons");
    }

    #[test]
    fn brand_svgs_are_exact_copies() {
        for name in [
            "cairn-app.svg",
            "cairn-app-small.svg",
            "cairn-ui.svg",
            "cairn-ui-small.svg",
        ] {
            let original = brand_dir().join("../../docs/assets/logo").join(name);
            assert!(brand(name) == fs::read(original).unwrap(), "{name}");
        }
    }

    #[test]
    fn ico_directory_lists_nine_images() {
        let file = brand(ICO);
        assert_eq!(file[..6], [0, 0, 1, 0, 9, 0]);
        let mut end = 6 + 16 * ICO_SIZES.len();
        for (index, (size, _)) in ICO_SIZES.iter().enumerate() {
            let entry = &file[6 + 16 * index..][..16];
            assert_eq!(entry[0] as u32, size % 256);
            assert_eq!(entry[1] as u32, size % 256);
            let (length, offset) = (u32_at(entry, 8), u32_at(entry, 12));
            assert_eq!(offset, end, "{size}：各张图要首尾相接");
            end = offset + length;
            let image = &file[offset..end];
            if *size == 256 {
                assert_eq!(image[..8], *b"\x89PNG\r\n\x1a\n");
            } else {
                let pixels = (size * size * 4) as usize;
                let mask = size.div_ceil(32) as usize * 4 * *size as usize;
                assert_eq!(length, 40 + pixels + mask, "{size}");
                assert_eq!(u32_at(image, 4) as u32, *size);
                assert_eq!(u32_at(image, 8) as u32, size * 2);
            }
        }
        assert_eq!(end, file.len());
    }

    /// 旧版素材是橙红色的；新图标的每个像素都是绿色分量不低于红色。
    #[test]
    fn icons_have_no_orange_or_red() {
        for (size, name) in ICO_SIZES.into_iter().chain([(PNG_SIZE, LARGE)]) {
            for pixel in render(name, size).unwrap().pixels() {
                assert!(pixel.green() >= pixel.red(), "{size} 里有偏红的像素");
            }
        }
    }

    /// 四角透明，中间不透明：图标是圆角方块，不带底。
    #[test]
    fn icons_are_rounded_tiles() {
        for (size, name) in ICO_SIZES {
            let icon = render(name, size).unwrap();
            assert!(icon.pixel(0, 0).unwrap().alpha() < 32, "{size}");
            assert_eq!(icon.pixel(size / 2, size / 2).unwrap().alpha(), 255);
        }
    }
}
