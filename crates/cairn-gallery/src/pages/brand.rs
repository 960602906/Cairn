//! 界面里的 logo，和 `icon.ico` 里的九张图。

use std::sync::Arc;

use cairn_ui::components::{Logo, Switch};
use cairn_ui::theme::{color, layout, radius, space};
use gpui_kit::prelude::*;
use gpui_kit::{App, Context, Div, Image, ImageFormat, Rgba, Window, div, img, point, px};

use super::{caption, section, sky};
use crate::copy::brand as words;

const LOGOS: [f32; 5] = [16., 20., 24., 32., 48.];

/// 接近 Windows 11 深色、浅色任务栏的底色。这是系统的颜色，不是主题的
const TASKBARS: [Rgba; 2] = [gray(0x1C), gray(0xF0)];

const fn gray(level: u8) -> Rgba {
    let level = level as f32 / 255.;
    Rgba {
        r: level,
        g: level,
        b: level,
        a: 1.,
    }
}

pub struct Brand {
    ask: bool,
    icons: Vec<(u32, Arc<Image>)>,
}

impl Brand {
    pub fn new() -> Self {
        let file = include_bytes!("../../../../assets/brand/icon.ico");
        let icons = split(file)
            .into_iter()
            .map(|(size, bytes)| (size, Arc::new(Image::from_bytes(ImageFormat::Ico, bytes))))
            .collect();
        Self { ask: false, icons }
    }

    fn logos(&self, cx: &mut Context<Self>) -> Div {
        let this = cx.entity().downgrade();
        let ask = self.ask;
        let logos = LOGOS.map(|size| {
            named(
                words::pixels(size as u32),
                Logo::new(("logo", size as usize), px(size)).ask(ask),
                cx,
            )
        });
        let large = Logo::new("logo-large", layout::NEW_SESSION_LOGO)
            .ask(ask)
            .glow();
        sky(point(px(380.), px(0.)), cx)
            .flex()
            .items_center()
            .justify_between()
            .px(px(36.))
            .py(px(40.))
            .child(
                div()
                    .relative()
                    .flex()
                    .items_end()
                    .gap(px(36.))
                    .children(logos),
            )
            .child(named(words::pixels(88), large, cx).relative())
            .child(
                div()
                    .relative()
                    .flex()
                    .items_center()
                    .gap(space::MD)
                    .child(div().text_color(color::TEXT_2).child(words::ASK))
                    .child(Switch::new("ask", words::ASK).checked(ask).on_change(
                        move |ask, _, cx| {
                            this.update(cx, |this, cx| {
                                this.ask = ask;
                                cx.notify();
                            })
                            .ok();
                        },
                    )),
            )
    }

    fn icons(&self) -> Div {
        let taskbars = TASKBARS.map(|background| {
            let icon = |(size, image): &(u32, Arc<Image>)| {
                img(image.clone()).flex_none().size(px(*size as f32))
            };
            let (large, small): (Vec<_>, Vec<_>) =
                self.icons.iter().partition(|(size, _)| *size >= 128);
            let line = |icons: Vec<&(u32, Arc<Image>)>| {
                let icons = icons.into_iter().map(icon);
                div().flex().items_end().gap(px(18.)).children(icons)
            };
            div()
                .flex()
                .flex_col()
                .flex_1()
                .gap(px(28.))
                .p(px(28.))
                .rounded(radius::CONTROL)
                .bg(background)
                .child(line(small))
                .child(line(large))
        });
        div().flex().gap(space::LG).children(taskbars)
    }
}

fn named(name: String, item: impl IntoElement, cx: &App) -> Div {
    div()
        .flex()
        .flex_col()
        .items_center()
        .gap(space::MD)
        .child(item)
        .child(caption(name, cx))
}

/// 把一个多尺寸的 ICO 拆成几个只有一张图的，GPUI 才能分别显示；整个交给它只会取最大的一张
fn split(file: &[u8]) -> Vec<(u32, Vec<u8>)> {
    const HEADER: usize = 6;
    const ENTRY: usize = 16;
    let read = |at: usize| u32::from_le_bytes(file[at..at + 4].try_into().unwrap()) as usize;
    let count = u16::from_le_bytes([file[4], file[5]]) as usize;
    (0..count)
        .map(|index| {
            let entry = HEADER + ENTRY * index;
            let (length, offset) = (read(entry + 8), read(entry + 12));
            let mut single = vec![0, 0, 1, 0, 1, 0];
            single.extend(&file[entry..entry + 12]);
            single.extend(((HEADER + ENTRY) as u32).to_le_bytes());
            single.extend(&file[offset..offset + length]);
            // 256 写成 0
            let size = match file[entry] {
                0 => 256,
                size => size.into(),
            };
            (size, single)
        })
        .collect()
}

impl Render for Brand {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .gap(px(40.))
            .child(section(words::LOGO.0, words::LOGO.1, cx).child(self.logos(cx)))
            .child(section(words::ICON.0, words::ICON.1, cx).child(self.icons()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_every_size_in_the_icon_file() {
        let icons = split(include_bytes!("../../../../assets/brand/icon.ico"));
        let sizes: Vec<_> = icons.iter().map(|(size, _)| *size).collect();
        assert_eq!(sizes, [16, 20, 24, 32, 40, 48, 64, 128, 256]);
        for (size, bytes) in icons {
            assert_eq!(bytes[..6], [0, 0, 1, 0, 1, 0], "{size}");
            assert_eq!(bytes[6] as u32, size % 256);
        }
    }
}
