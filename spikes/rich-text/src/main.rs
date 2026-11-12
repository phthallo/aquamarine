//! Headless render of a sample note: blocks are Slint elements, inline spans
//! are `StyledText`. Writes PNGs with the software renderer; never opens a window.

use std::ops::Range;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
use slint::platform::{Platform, PointerEventButton, WindowAdapter, WindowEvent};
use slint::{
    ComponentHandle, LogicalPosition, Model, ModelRc, PhysicalSize, Rgb8Pixel, Rgba8Pixel,
    SharedPixelBuffer, VecModel,
};

slint::include_modules!();

struct HeadlessPlatform {
    window: Rc<MinimalSoftwareWindow>,
}

impl Platform for HeadlessPlatform {
    fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, slint::PlatformError> {
        Ok(self.window.clone())
    }
}

/// Removes `>` markers from continuation lines so an inline slice taken from
/// inside a block quote parses as plain inline Markdown.
fn strip_quote_markers(src: &str, depth: i32) -> String {
    if depth == 0 {
        return src.to_string();
    }
    src.lines()
        .enumerate()
        .map(|(i, line)| {
            if i == 0 {
                return line.to_string();
            }
            let mut rest = line.trim_start();
            for _ in 0..depth {
                if let Some(r) = rest.strip_prefix('>') {
                    rest = r.strip_prefix(' ').unwrap_or(r);
                }
            }
            rest.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Direction of the first strong character (Hebrew or Arabic script ranges vs
/// any other letter). A real implementation would use the Unicode bidi classes.
fn is_rtl(src: &str) -> bool {
    src.chars()
        .find(|c| c.is_alphabetic())
        .is_some_and(|c| matches!(c as u32, 0x0590..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF))
}

fn styled(src: &str, failures: &mut Vec<String>) -> Result<slint::StyledText, String> {
    slint::StyledText::from_markdown(src).map_err(|e| {
        let msg = format!("{e} <- {src:?}");
        failures.push(msg.clone());
        msg
    })
}

fn fallback(depth: i32, msg: String) -> Block {
    Block { kind: BlockKind::Fallback, quote_depth: depth, code: msg.into(), ..Default::default() }
}

// Slint's own decoders come in through a windowing backend; this headless
// build has none, so decode with the image crate.
fn load_image(path: &Path) -> slint::Image {
    let Ok(img) = image::open(path) else {
        return slint::Image::default();
    };
    let rgba = img.into_rgba8();
    let buf = SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(rgba.as_raw(), rgba.width(), rgba.height());
    slint::Image::from_rgba8(buf)
}

enum Container {
    Paragraph,
    Heading(i32),
    Cell,
}

fn blocks_from_markdown(md: &str, root: &Path, failures: &mut Vec<String>) -> Vec<Block> {
    let parser = Parser::new_ext(md, Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH);
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut list_skip: Option<usize> = None;
    let mut container: Option<Container> = None;
    let mut inner: Option<Range<usize>> = None;
    let mut image: Option<(Range<usize>, String)> = None;
    let mut code: Option<String> = None;
    let mut rows: Vec<TableRow> = Vec::new();
    let mut cells: Vec<slint::StyledText> = Vec::new();
    let mut in_head = false;

    for (event, range) in parser.into_offset_iter() {
        if let Some(level) = list_skip.as_mut() {
            match &event {
                Event::Start(Tag::List(_)) => *level += 1,
                Event::End(TagEnd::List(_)) => *level -= 1,
                _ => {}
            }
            if *level == 0 {
                list_skip = None;
            }
            continue;
        }
        if let Some(buf) = code.as_mut() {
            match event {
                Event::Text(t) => buf.push_str(&t),
                Event::End(TagEnd::CodeBlock) => {
                    let text = code.take().unwrap();
                    out.push(Block {
                        kind: BlockKind::Code,
                        quote_depth: depth,
                        code: text.trim_end().into(),
                        ..Default::default()
                    });
                }
                _ => {}
            }
            continue;
        }

        match event {
            Event::Start(Tag::BlockQuote(_)) => depth += 1,
            Event::End(TagEnd::BlockQuote(_)) => depth -= 1,
            Event::Start(Tag::List(_)) => {
                let src = strip_quote_markers(md[range.clone()].trim_end(), depth);
                out.push(match styled(&src, failures) {
                    Ok(text) => Block { kind: BlockKind::List, quote_depth: depth, text, ..Default::default() },
                    Err(msg) => fallback(depth, msg),
                });
                list_skip = Some(1);
            }
            Event::Start(Tag::CodeBlock(_)) => code = Some(String::new()),
            Event::Rule => out.push(Block { kind: BlockKind::Rule, quote_depth: depth, ..Default::default() }),
            Event::Html(h) => out.push(fallback(depth, format!("HTML block: {}", h.trim()))),
            Event::Start(Tag::Table(_)) => rows.clear(),
            Event::Start(Tag::TableHead) => in_head = true,
            Event::End(TagEnd::TableHead) => {
                in_head = false;
                rows.push(TableRow { cells: ModelRc::new(VecModel::from(std::mem::take(&mut cells))) });
            }
            Event::End(TagEnd::TableRow) => {
                rows.push(TableRow { cells: ModelRc::new(VecModel::from(std::mem::take(&mut cells))) });
            }
            Event::End(TagEnd::Table) => out.push(Block {
                kind: BlockKind::Table,
                quote_depth: depth,
                rows: ModelRc::new(VecModel::from(std::mem::take(&mut rows))),
                ..Default::default()
            }),
            Event::Start(Tag::Paragraph) => {
                container = Some(Container::Paragraph);
                inner = None;
                image = None;
            }
            Event::Start(Tag::Heading { level, .. }) => {
                container = Some(Container::Heading(level as i32));
                inner = None;
            }
            Event::Start(Tag::TableCell) => {
                container = Some(Container::Cell);
                inner = None;
            }
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::TableCell) => {
                let inner_range = inner.take();
                let src = inner_range
                    .clone()
                    .map(|r| strip_quote_markers(&md[r], depth))
                    .unwrap_or_default();
                let rtl = is_rtl(&src);
                match container.take() {
                    Some(Container::Paragraph) => {
                        // A paragraph that is exactly one image becomes an image block.
                        let lone_image = image.take().filter(|(r, _)| Some(r) == inner_range.as_ref());
                        if let Some((_, url)) = lone_image {
                            out.push(Block {
                                kind: BlockKind::Image,
                                quote_depth: depth,
                                image: load_image(&root.join(url)),
                                ..Default::default()
                            });
                        } else {
                            out.push(match styled(&src, failures) {
                                Ok(text) => Block { kind: BlockKind::Paragraph, quote_depth: depth, rtl, text, ..Default::default() },
                                Err(msg) => fallback(depth, msg),
                            });
                        }
                    }
                    // StyledText has no font-weight property, so heading weight
                    // comes from wrapping the inline source in strong emphasis.
                    Some(Container::Heading(level)) => {
                        out.push(match styled(&format!("**{src}**"), failures) {
                            Ok(text) => Block { kind: BlockKind::Heading, level, quote_depth: depth, rtl, text, ..Default::default() },
                            Err(msg) => fallback(depth, msg),
                        });
                    }
                    Some(Container::Cell) => {
                        let src = if in_head { format!("**{src}**") } else { src };
                        cells.push(styled(&src, failures).unwrap_or_else(|msg| {
                            slint::StyledText::from_plain_text(&msg)
                        }));
                    }
                    None => {}
                }
            }
            ev if container.is_some() => {
                if let Event::Start(Tag::Image { dest_url, .. }) = &ev {
                    if inner.is_none() {
                        image = Some((range.clone(), dest_url.to_string()));
                    }
                }
                inner = Some(match inner.take() {
                    Some(r) => r.start.min(range.start)..r.end.max(range.end),
                    None => range,
                });
            }
            _ => {}
        }
    }
    out
}

/// Clicks a grid of points until a link fires, proving `link-clicked` works.
fn probe_links(window: &MinimalSoftwareWindow, ui: &NoteView, width: f32, height: f32) -> Option<(f32, f32, String)> {
    let mut y = 0.0;
    while y < height {
        let mut x = 20.0;
        while x < width.min(400.0) {
            let position = LogicalPosition::new(x, y);
            window.dispatch_event(WindowEvent::PointerMoved { position });
            window.dispatch_event(WindowEvent::PointerPressed { position, button: PointerEventButton::Left });
            window.dispatch_event(WindowEvent::PointerReleased { position, button: PointerEventButton::Left });
            if ui.get_link_clicks() > 0 {
                return Some((x, y, ui.get_last_link().to_string()));
            }
            x += 4.0;
        }
        y += 4.0;
    }
    None
}

fn render(window: &MinimalSoftwareWindow, ui: &NoteView, logical_width: f32, scale: f32, path: &Path) {
    window.dispatch_event(WindowEvent::ScaleFactorChanged { scale_factor: scale });
    let w = (logical_width * scale) as u32;
    // Lay out in a very tall window, then crop to where the content ends.
    window.set_size(PhysicalSize::new(w, (20000.0 * scale) as u32));
    let content_h = ui.get_content_height();
    println!(
        "width {logical_width}: laid-out content height {content_h}, column.preferred-height {}",
        ui.get_preferred_content_height()
    );
    let h = (content_h * scale).ceil() as u32;
    window.set_size(PhysicalSize::new(w, h));
    window.request_redraw();

    let mut buffer = vec![Rgb8Pixel::default(); (w * h) as usize];
    window.draw_if_needed(|renderer| {
        renderer.render(&mut buffer, w as usize);
    });
    let bytes: Vec<u8> = buffer.iter().flat_map(|p| [p.r, p.g, p.b]).collect();
    image::save_buffer(path, &bytes, w, h, image::ExtendedColorType::Rgb8).unwrap();
    println!("wrote {} ({w}x{h}, logical width {logical_width}, scale {scale})", path.display());
}

fn main() {
    let out_dir = PathBuf::from(std::env::args().nth(1).expect("usage: rich-text-spike <out-dir>"));
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest.join("../..");
    let md = std::fs::read_to_string(manifest.join("sample-note.md")).unwrap();

    let window = MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer);
    slint::platform::set_platform(Box::new(HeadlessPlatform { window: window.clone() })).unwrap();

    let ui = NoteView::new().unwrap();
    let mut failures = Vec::new();
    let blocks = blocks_from_markdown(&md, &repo_root, &mut failures);
    println!("{} blocks", blocks.len());
    for b in &blocks {
        println!("  {:?} depth={} rows={}", b.kind, b.quote_depth, b.rows.row_count());
    }
    for f in &failures {
        println!("from_markdown error: {f}");
    }
    ui.set_blocks(ModelRc::new(VecModel::from(blocks)));
    ui.show().unwrap();

    render(&window, &ui, 1000.0, 1.0, &out_dir.join("note-desktop-1000.png"));
    // The owner's laptop panel runs at 1.33.
    render(&window, &ui, 1000.0, 1.33, &out_dir.join("note-desktop-1000@1.33x.png"));
    render(&window, &ui, 360.0, 2.0, &out_dir.join("note-phone-360@2x.png"));

    window.dispatch_event(WindowEvent::ScaleFactorChanged { scale_factor: 1.0 });
    window.set_size(PhysicalSize::new(1000, 20000));
    let h = ui.get_content_height();
    window.set_size(PhysicalSize::new(1000, h as u32));
    match probe_links(&window, &ui, 1000.0, h) {
        Some((x, y, url)) => println!("link-clicked fired at ({x}, {y}) with {url:?}"),
        None => println!("link-clicked never fired"),
    }
}
