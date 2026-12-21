use std::{collections::VecDeque, sync::OnceLock};
use tauri::Runtime;

/// Embed the window icon at compile time so it works in both dev and prod builds.
const WINDOW_ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

fn embedded_icon(size: Option<u32>) -> Option<tauri::image::Image<'static>> {
    match image::load_from_memory_with_format(WINDOW_ICON_PNG, image::ImageFormat::Png) {
        Ok(img) => {
            let rgba = if let Some(size) = size {
                img.resize_exact(size, size, image::imageops::FilterType::Lanczos3)
                    .to_rgba8()
            } else {
                img.to_rgba8()
            };
            let (width, height) = rgba.dimensions();
            Some(tauri::image::Image::new_owned(
                rgba.into_raw(),
                width,
                height,
            ))
        }
        Err(err) => {
            eprintln!("overlay: failed to decode window icon: {err}");
            None
        }
    }
}

fn tray_background(pixel: &image::Rgba<u8>) -> bool {
    let [r, g, b, a] = pixel.0;
    if a == 0 {
        return false;
    }

    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let lum = (u16::from(r) + u16::from(g) + u16::from(b)) / 3;
    max - min <= 28 && lum >= 150
}

fn queue_tray_pixel(
    rgba: &image::RgbaImage,
    seen: &mut [bool],
    queue: &mut VecDeque<(u32, u32)>,
    x: u32,
    y: u32,
) {
    let idx = (y * rgba.width() + x) as usize;
    if seen[idx] || !tray_background(rgba.get_pixel(x, y)) {
        return;
    }
    seen[idx] = true;
    queue.push_back((x, y));
}

fn clear_tray_background(rgba: &mut image::RgbaImage) {
    let (width, height) = rgba.dimensions();
    let mut seen = vec![false; (width * height) as usize];
    let mut queue = VecDeque::new();

    for x in 0..width {
        queue_tray_pixel(rgba, &mut seen, &mut queue, x, 0);
        queue_tray_pixel(rgba, &mut seen, &mut queue, x, height - 1);
    }
    for y in 1..height.saturating_sub(1) {
        queue_tray_pixel(rgba, &mut seen, &mut queue, 0, y);
        queue_tray_pixel(rgba, &mut seen, &mut queue, width - 1, y);
    }

    while let Some((x, y)) = queue.pop_front() {
        rgba.get_pixel_mut(x, y).0[3] = 0;

        if x > 0 {
            queue_tray_pixel(rgba, &mut seen, &mut queue, x - 1, y);
        }
        if x + 1 < width {
            queue_tray_pixel(rgba, &mut seen, &mut queue, x + 1, y);
        }
        if y > 0 {
            queue_tray_pixel(rgba, &mut seen, &mut queue, x, y - 1);
        }
        if y + 1 < height {
            queue_tray_pixel(rgba, &mut seen, &mut queue, x, y + 1);
        }
    }
}

fn crop_tray_icon(rgba: image::RgbaImage) -> Option<image::RgbaImage> {
    let (width, height) = rgba.dimensions();
    let mut left = width;
    let mut top = height;
    let mut right = 0;
    let mut bottom = 0;

    for y in 0..height {
        for x in 0..width {
            if rgba.get_pixel(x, y).0[3] == 0 {
                continue;
            }
            left = left.min(x);
            top = top.min(y);
            right = right.max(x);
            bottom = bottom.max(y);
        }
    }

    if left == width || top == height {
        return None;
    }

    let pad = ((right - left + 1).min(bottom - top + 1) / 18).max(12);
    let left = left.saturating_sub(pad);
    let top = top.saturating_sub(pad);
    let right = (right + pad).min(width - 1);
    let bottom = (bottom + pad).min(height - 1);

    Some(image::imageops::crop_imm(&rgba, left, top, right - left + 1, bottom - top + 1).to_image())
}

fn tray_icon_from_bundle() -> Option<tauri::image::Image<'static>> {
    match image::load_from_memory_with_format(WINDOW_ICON_PNG, image::ImageFormat::Png) {
        Ok(img) => {
            let mut rgba = img.to_rgba8();
            clear_tray_background(&mut rgba);
            let rgba = crop_tray_icon(rgba)?;
            let rgba = image::DynamicImage::ImageRgba8(rgba)
                .resize_exact(32, 32, image::imageops::FilterType::Lanczos3)
                .to_rgba8();
            Some(tauri::image::Image::new_owned(rgba.into_raw(), 32, 32))
        }
        Err(err) => {
            eprintln!("overlay: failed to decode tray icon: {err}");
            None
        }
    }
}

pub(crate) fn set_window_icon<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    if let Some(icon) = embedded_icon(None) {
        if let Err(error) = window.set_icon(icon) {
            eprintln!("overlay: [window_icon_failed] {error}");
        }
    }
}
// The tray icon is decoded once (PNG decode + Lanczos3 resize + flood-fill)
// and cached for the lifetime of the process.

struct CachedIcon {
    rgba: Vec<u8>,
    width: u32,
    height: u32,
}

fn cached_icon_image(cached: &'static CachedIcon) -> tauri::image::Image<'static> {
    tauri::image::Image::new(cached.rgba.as_slice(), cached.width, cached.height)
}

fn build_normal_tray_icon() -> CachedIcon {
    if let Some(icon) = tray_icon_from_bundle() {
        let width = icon.width();
        let height = icon.height();
        return CachedIcon {
            rgba: icon.rgba().to_vec(),
            width,
            height,
        };
    }

    let size: u32 = 32;
    let mut rgba = vec![0u8; (size * size * 4) as usize];
    let cx = size as f64 / 2.0;
    let cy = size as f64 / 2.0;
    let r = 12.0;

    for y in 0..size {
        for x in 0..size {
            let dx = x as f64 - cx;
            let dy = y as f64 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * size + x) * 4) as usize;

            if dist <= r {
                rgba[idx] = 0x5b;
                rgba[idx + 1] = 0x8d;
                rgba[idx + 2] = 0xef;
                let edge = r - dist;
                rgba[idx + 3] = if edge >= 1.0 {
                    255
                } else {
                    (edge * 255.0) as u8
                };
            }
        }
    }

    CachedIcon {
        rgba,
        width: size,
        height: size,
    }
}

pub(crate) fn create_tray_icon() -> tauri::image::Image<'static> {
    static CACHED: OnceLock<CachedIcon> = OnceLock::new();
    cached_icon_image(CACHED.get_or_init(build_normal_tray_icon))
}
