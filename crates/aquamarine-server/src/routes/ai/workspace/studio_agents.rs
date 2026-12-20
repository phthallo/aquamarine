//! The Studio agents' rule passes (WP 7.9, G39): a palette for each new
//! reference image (R5), and new images offered to the moodboards whose tag
//! they carry (R1). No model, so they run with AI off. Each change is
//! recorded with the workspace's own tools (`fixed_step::record_as`), so it
//! waits in Needs you on the agent's tier, and a change any run of the agent
//! proposed before is never proposed again. Sealed references, files and
//! canvases are skipped and counted; their bytes are never read.
use std::collections::{HashMap, HashSet};
use std::io::Cursor;

use chrono::TimeDelta;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::super::fixed_step;
use super::super::toolbox::{self, Tool};
use super::study_agents::{earlier, own_tool, with_skipped};
use crate::files::Files;
use crate::routes::extension_records::TAG_NAMES;
use crate::routes::pages::canvas;
use crate::routes::tasks::Ws;
use crate::{ApiError, encryption, tags, time};

pub(crate) const IMAGE_PALETTES: &str = "image_palettes";
pub(crate) const MOODBOARD_OFFERS: &str = "moodboard_offers";

pub(crate) const SCANS: &[&str] = &[IMAGE_PALETTES, MOODBOARD_OFFERS];

const TAG_TOOL: &str = "studio_references_update";
const PALETTE_TOOL: &str = "studio_palettes_add";
const CARD_TOOL: &str = "notes_add_card";
/// References added this far back are new.
const NEW_DAYS: i64 = 14;
const REFERENCES_READ: i64 = 50;
/// Larger files are not decoded.
const MAX_BYTES: i64 = 20 * 1024 * 1024;
const MAX_PIXELS: u64 = 40_000_000;
/// Images are shrunk to fit this square before their colours are counted.
const SAMPLE_SIDE: u32 = 64;
/// The most colours taken from one image.
const COLOURS: usize = 5;
/// A colour that covers less of the image than this is left out.
const MIN_SHARE: f64 = 0.03;
/// Colours closer than this (CIE76 ΔE) count as one.
const SAME_COLOUR: f64 = 12.0;
/// A palette is close to an image when the image's colours are, weighted by
/// how much of it each covers, on average this near (ΔE) a palette colour.
pub(crate) const CLOSE_PALETTE: f64 = 15.0;
const PALETTE_NAME_CHARS: usize = 80;
const SKIPPED_IMAGES: &str = "encrypted images skipped";
const SKIPPED_BOARDS: &str = "encrypted moodboards skipped";

pub(in crate::routes::ai) fn tools() -> Vec<Tool> {
    [
        (
            IMAGE_PALETTES,
            "For each reference image added to Studio's library in the last 2 weeks, take its main colours (up to 5). When a saved palette is close to them, propose tagging the image with the palette's name; otherwise propose a new palette of those colours.",
        ),
        (
            MOODBOARD_OFFERS,
            "For each reference image added to Studio's library in the last 2 weeks, propose adding it to each moodboard whose library tag the image has, when the board's canvas doesn't show it yet.",
        ),
    ]
    .into_iter()
    .map(|(name, description)| Tool {
        name: name.to_string(),
        description: description.to_string(),
        input_schema: json!({ "type": "object", "properties": {} }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    })
    .collect()
}

pub(crate) async fn scan(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    name: &str,
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    match name {
        IMAGE_PALETTES => image_palettes(pool, by, saves, ws).await,
        MOODBOARD_OFFERS => moodboard_offers(pool, by, saves, ws).await,
        _ => Ok(Err(format!("{name} is not a Studio agent's pass."))),
    }
}

/// A colour in CIELAB under D65.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Lab(f64, f64, f64);

impl Lab {
    fn of(rgb: [u8; 3]) -> Self {
        let linear = |c: u8| {
            let c = f64::from(c) / 255.0;
            if c <= 0.04045 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        };
        let (r, g, b) = (linear(rgb[0]), linear(rgb[1]), linear(rgb[2]));
        let x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
        let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
        let f = |t: f64| {
            if t > 216.0 / 24389.0 {
                t.cbrt()
            } else {
                (24389.0 / 27.0 * t + 16.0) / 116.0
            }
        };
        let (fx, fy, fz) = (f(x), f(y), f(z));
        Self(116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))
    }

    /// CIE76 ΔE.
    fn distance(self, other: Self) -> f64 {
        ((self.0 - other.0).powi(2) + (self.1 - other.1).powi(2) + (self.2 - other.2).powi(2))
            .sqrt()
    }
}

/// One of an image's main colours and how much of the image it covers.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Swatch {
    pub(crate) rgb: [u8; 3],
    pub(crate) share: f64,
}

/// An image's main colours from its pixels (RGBA), most covering first: up
/// to 5, each covering 3% of the opaque pixels or more. Pixels are counted
/// in bins of 16 levels a channel; the fullest bins are taken in turn, and
/// one within ΔE 12 of a colour already taken adds to that colour instead.
pub(crate) fn main_colours(pixels: &[[u8; 4]]) -> Vec<Swatch> {
    // Each bin's channel sums and pixel count.
    type Bin = ([u64; 3], u64);
    let mut bins: HashMap<[u8; 3], Bin> = HashMap::new();
    for p in pixels.iter().filter(|p| p[3] >= 128) {
        let bin = bins.entry([p[0] >> 4, p[1] >> 4, p[2] >> 4]).or_default();
        for (sum, channel) in bin.0.iter_mut().zip(p) {
            *sum += u64::from(*channel);
        }
        bin.1 += 1;
    }
    let total: u64 = bins.values().map(|b| b.1).sum();
    if total == 0 {
        return Vec::new();
    }
    let mut ordered: Vec<([u8; 3], Bin)> = bins.into_iter().collect();
    ordered.sort_by(|a, b| b.1.1.cmp(&a.1.1).then(a.0.cmp(&b.0)));
    let mut taken: Vec<([u8; 3], Lab, u64)> = Vec::new();
    for (_, (sum, count)) in ordered {
        let mean = sum.map(|s| u8::try_from(s / count).unwrap_or(u8::MAX));
        let lab = Lab::of(mean);
        if let Some(near) = taken
            .iter_mut()
            .find(|(_, t, _)| t.distance(lab) < SAME_COLOUR)
        {
            near.2 += count;
        } else if taken.len() < COLOURS {
            taken.push((mean, lab, count));
        }
    }
    let mut out: Vec<Swatch> = taken
        .into_iter()
        .map(|(rgb, _, count)| Swatch {
            rgb,
            share: count as f64 / total as f64,
        })
        .filter(|s| s.share >= MIN_SHARE)
        .collect();
    out.sort_by(|a, b| b.share.total_cmp(&a.share).then(a.rgb.cmp(&b.rgb)));
    out
}

/// How far a palette is from an image's colours: for each of the image's
/// colours, the ΔE to the palette's nearest colour, averaged by how much of
/// the image each covers.
pub(crate) fn palette_distance(image: &[Swatch], palette: &[[u8; 3]]) -> f64 {
    let labs: Vec<Lab> = palette.iter().map(|c| Lab::of(*c)).collect();
    let (mut sum, mut weight) = (0.0, 0.0);
    for swatch in image {
        let lab = Lab::of(swatch.rgb);
        let nearest = labs
            .iter()
            .map(|p| p.distance(lab))
            .fold(f64::INFINITY, f64::min);
        sum += swatch.share * nearest;
        weight += swatch.share;
    }
    if weight == 0.0 {
        f64::INFINITY
    } else {
        sum / weight
    }
}

/// The index of the saved palette closest to the image's colours, when one
/// is close (`CLOSE_PALETTE`); the first of equally close ones.
pub(crate) fn closest_palette(image: &[Swatch], palettes: &[Vec<[u8; 3]>]) -> Option<usize> {
    palettes
        .iter()
        .enumerate()
        .map(|(i, p)| (i, palette_distance(image, p)))
        .filter(|(_, d)| *d <= CLOSE_PALETTE)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(i, _)| i)
}

/// `#rrggbb` as RGB.
fn parse_hex(text: &str) -> Option<[u8; 3]> {
    let hex = text.strip_prefix('#')?.get(..6)?;
    let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some([byte(0)?, byte(2)?, byte(4)?])
}

fn hex(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

/// A plain name for a colour, such as "Dark blue" or "Light grey".
pub(crate) fn colour_name(rgb: [u8; 3]) -> String {
    let [r, g, b] = rgb.map(|c| f64::from(c) / 255.0);
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let light = f64::midpoint(max, min);
    let chroma = max - min;
    let saturation = if chroma == 0.0 {
        0.0
    } else {
        chroma / (1.0 - (2.0 * light - 1.0).abs())
    };
    let hue = if chroma == 0.0 {
        0.0
    } else if max == r {
        60.0 * ((g - b) / chroma).rem_euclid(6.0)
    } else if max == g {
        60.0 * ((b - r) / chroma + 2.0)
    } else {
        60.0 * ((r - g) / chroma + 4.0)
    };
    let base = if light < 0.1 {
        return "Black".into();
    } else if light > 0.94 {
        return "White".into();
    } else if saturation < 0.15 || chroma < 0.08 {
        "grey"
    } else if (15.0..65.0).contains(&hue) && light < 0.4 {
        "brown"
    } else if !(15.0..335.0).contains(&hue) && light > 0.7 {
        "pink"
    } else {
        match hue {
            h if h < 15.0 => "red",
            h if h < 40.0 => "orange",
            h if h < 65.0 => "yellow",
            h if h < 170.0 => "green",
            h if h < 200.0 => "teal",
            h if h < 255.0 => "blue",
            h if h < 290.0 => "purple",
            h if h < 335.0 => "pink",
            _ => "red",
        }
    };
    let shade = if light < 0.3 {
        "Dark "
    } else if light > 0.75 {
        "Light "
    } else {
        ""
    };
    if shade.is_empty() {
        let mut name = base.to_string();
        name[..1].make_ascii_uppercase();
        name
    } else {
        format!("{shade}{base}")
    }
}

/// The main colours of an image file, or None when it can't be read or is
/// larger than `MAX_PIXELS` once decoded.
fn image_colours(bytes: &[u8]) -> Option<Vec<Swatch>> {
    let reader = || {
        image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()
    };
    let (width, height) = reader()?.into_dimensions().ok()?;
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    let mut decoder = reader()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    decoder.limits(limits);
    let decoded = decoder.decode().ok()?;
    let small = if width > SAMPLE_SIDE || height > SAMPLE_SIDE {
        decoded.thumbnail(SAMPLE_SIDE, SAMPLE_SIDE).to_rgba8()
    } else {
        decoded.to_rgba8()
    };
    let pixels: Vec<[u8; 4]> = small.pixels().map(|p| p.0).collect();
    Some(main_colours(&pixels))
}

/// A Studio record the server can read.
struct Record {
    id: Uuid,
    data: Value,
    tags: Vec<String>,
}

/// Studio's records in `collection` (newest first, those added since
/// `since` when given), and how many are sealed.
async fn records(
    conn: &mut PgConnection,
    account: Uuid,
    collection: &str,
    since: Option<chrono::NaiveDateTime>,
) -> Result<(Vec<Record>, i64), ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT id, data, (ciphertext IS NOT NULL AND ciphertext <> '') AS sealed, {TAG_NAMES} \
         FROM extension_records WHERE account_id = $1 AND extension_id = 'studio' \
         AND collection = $2 AND ($3::timestamp IS NULL OR created_at > $3) \
         ORDER BY created_at DESC, id LIMIT $4"
    ))
    .bind(account)
    .bind(collection)
    .bind(since)
    .bind(REFERENCES_READ)
    .fetch_all(&mut *conn)
    .await?;
    let key = encryption::key()?;
    let (mut out, mut sealed) = (Vec::new(), 0);
    for row in rows {
        if row.try_get::<bool, _>("sealed")? {
            sealed += 1;
            continue;
        }
        let Some(data) = row
            .try_get::<Option<String>, _>("data")?
            .and_then(|d| key.decrypt(&d).ok())
            .and_then(|clear| serde_json::from_str::<Value>(&clear).ok())
        else {
            continue;
        };
        out.push(Record {
            id: row.try_get("id")?,
            data,
            tags: row.try_get("tags")?,
        });
    }
    Ok((out, sealed))
}

/// The references added in the last 2 weeks that show a file, and how many
/// are sealed.
async fn new_references(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<(Vec<Record>, i64), ApiError> {
    let since = time::now() - TimeDelta::days(NEW_DAYS);
    let (refs, sealed) = records(conn, account, "references", Some(since)).await?;
    Ok((
        refs.into_iter()
            .filter(|r| r.data["file"].as_str().is_some_and(|f| !f.is_empty()))
            .collect(),
        sealed,
    ))
}

fn title(record: &Record, key: &str) -> String {
    record.data[key].as_str().unwrap_or("").trim().to_string()
}

/// G39 Studio (R5): a palette for each new reference image. Its main
/// colours are compared with the saved palettes: a close one is proposed as
/// a tag on the image, else the colours as a new palette named after it.
async fn image_palettes(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, _, account) = by;
    let mut conn = pool.acquire().await?;
    let (refs, mut skipped) = new_references(&mut conn, account).await?;
    if refs.is_empty() {
        return Ok(Ok(with_skipped(
            "No new reference images.".into(),
            skipped,
            SKIPPED_IMAGES,
        )));
    }
    let (Some(tag_tool), Some(palette_tool)) = (
        own_tool(&mut conn, account, TAG_TOOL).await?,
        own_tool(&mut conn, account, PALETTE_TOOL).await?,
    ) else {
        return Ok(Err("Studio isn't installed.".to_string()));
    };
    let palettes: Vec<(String, Vec<[u8; 3]>)> = records(&mut conn, account, "palettes", None)
        .await?
        .0
        .into_iter()
        .filter_map(|p| {
            let name = title(&p, "name");
            let colours: Vec<[u8; 3]> = p.data["colors"]
                .as_array()?
                .iter()
                .filter_map(|c| parse_hex(c.as_str()?))
                .collect();
            (!name.is_empty() && !colours.is_empty()).then_some((name, colours))
        })
        .collect();
    let tagged: HashSet<String> = earlier(&mut conn, account, run, TAG_TOOL)
        .await?
        .into_iter()
        .filter_map(|(_, a)| a["id"].as_str().map(str::to_string))
        .collect();
    let offered: HashSet<Vec<String>> = earlier(&mut conn, account, run, PALETTE_TOOL)
        .await?
        .into_iter()
        .map(|(_, a)| hexes(&a["colors"]))
        .collect();
    let sealed_files: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM attachments WHERE account_id = $1 AND sealed)",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    let Ok(files) = Files::from_env() else {
        return Ok(Err("The workspace's files can't be read.".to_string()));
    };
    let colour_sets: Vec<Vec<[u8; 3]>> = palettes.iter().map(|(_, c)| c.clone()).collect();
    let (mut tags_proposed, mut palettes_proposed) = (0, 0);
    for reference in &refs {
        if tagged.contains(&reference.id.to_string()) {
            continue;
        }
        let file = reference.data["file"].as_str().unwrap_or_default();
        let found: Option<(String, i64)> = sqlx::query_as(
            "SELECT sha256, size FROM attachments WHERE account_id = $1 AND NOT sealed \
             AND lower(name) = lower($2)",
        )
        .bind(account)
        .bind(file)
        .fetch_optional(&mut *conn)
        .await?;
        let Some((sha256, size)) = found else {
            // A sealed file has no name the server can read.
            if sealed_files {
                skipped += 1;
            }
            continue;
        };
        if size > MAX_BYTES {
            continue;
        }
        let Ok(Some(bytes)) = files.read(account, &sha256).await else {
            continue;
        };
        let Ok(Some(swatches)) = tokio::task::spawn_blocking(move || image_colours(&bytes)).await
        else {
            continue;
        };
        if swatches.is_empty() {
            continue;
        }
        let lines: Vec<String> = swatches
            .iter()
            .map(|s| format!("{} {}", hex(s.rgb), colour_name(s.rgb)))
            .collect();
        if offered.contains(&hexes(&json!(lines))) {
            continue;
        }
        let name = title(reference, "title");
        if let Some(i) = closest_palette(&swatches, &colour_sets) {
            let palette = &palettes[i].0;
            let tag = tags::normalize(palette);
            if reference.tags.iter().any(|t| tags::normalize(t) == tag) {
                continue;
            }
            // `tags` replaces the record's tags, so it holds them all.
            let mut all = reference.tags.clone();
            all.push(palette.clone());
            let mut args = Map::new();
            args.insert("id".into(), json!(reference.id.to_string()));
            args.insert("tags".into(), json!(all));
            let line = format!(
                "Tag {} with the {} palette",
                toolbox::quoted(&name),
                toolbox::quoted(palette)
            );
            if fixed_step::record_as(
                pool,
                pool.acquire().await?,
                by,
                &tag_tool,
                args,
                saves,
                ws,
                Some(line),
            )
            .await?
            .is_ok()
            {
                tags_proposed += 1;
            }
        } else {
            let palette: String = name.chars().take(PALETTE_NAME_CHARS).collect();
            let mut args = Map::new();
            args.insert("name".into(), json!(palette));
            args.insert("colors".into(), json!(lines));
            let line = format!("Add a palette from {}", toolbox::quoted(&name));
            if fixed_step::record_as(
                pool,
                pool.acquire().await?,
                by,
                &palette_tool,
                args,
                saves,
                ws,
                Some(line),
            )
            .await?
            .is_ok()
            {
                palettes_proposed += 1;
            }
        }
    }
    let reply = match (tags_proposed, palettes_proposed) {
        (0, 0) => "No new palettes or palette tags.".to_string(),
        (t, p) => {
            [
                plural(
                    t,
                    "image tagged with a palette",
                    "images tagged with a palette",
                ),
                plural(p, "new palette", "new palettes"),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(", ")
                + "."
        }
    };
    Ok(Ok(with_skipped(reply, skipped, SKIPPED_IMAGES)))
}

fn plural(n: usize, one: &str, many: &str) -> Option<String> {
    match n {
        0 => None,
        1 => Some(format!("1 {one}")),
        n => Some(format!("{n} {many}")),
    }
}

/// The hex codes of a palette's `colors`, in order.
fn hexes(colors: &Value) -> Vec<String> {
    colors
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| c.as_str()?.get(..7).map(str::to_lowercase))
        .collect()
}

/// The file names a canvas body's file cards show, in lower case.
fn shown_files(body: &str) -> HashSet<String> {
    let doc: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    doc["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["type"] == json!("file") && n.get(canvas::PAGE_FIELD).is_none())
        .filter_map(|n| n["file"].as_str().map(str::to_lowercase))
        .collect()
}

/// G39 Studio (R1): each new reference image is offered to each moodboard
/// whose library tag it has, as a file card on the board's canvas, unless
/// the canvas shows it already.
async fn moodboard_offers(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (run, _, account) = by;
    let mut conn = pool.acquire().await?;
    let (refs, _) = new_references(&mut conn, account).await?;
    let (boards, mut skipped) = records(&mut conn, account, "boards", None).await?;
    let boards: Vec<(Record, String)> = boards
        .into_iter()
        .filter_map(|b| {
            let tag = tags::normalize(b.data["tag"].as_str()?);
            (!tag.is_empty() && b.data["note_id"].as_str().is_some()).then_some((b, tag))
        })
        .collect();
    let refs: Vec<&Record> = refs
        .iter()
        .filter(|r| {
            r.tags
                .iter()
                .any(|t| boards.iter().any(|(_, tag)| tags::normalize(t) == *tag))
        })
        .collect();
    if refs.is_empty() {
        return Ok(Ok(with_skipped(
            "No new images for moodboards.".into(),
            skipped,
            SKIPPED_BOARDS,
        )));
    }
    let Some(add_card) = own_tool(&mut conn, account, CARD_TOOL).await? else {
        return Ok(Err("Canvases can't be changed here.".to_string()));
    };
    let asked: HashSet<(String, String)> = earlier(&mut conn, account, run, CARD_TOOL)
        .await?
        .into_iter()
        .map(|(_, a)| {
            (
                a["id"].as_str().unwrap_or_default().to_string(),
                a["file"].as_str().unwrap_or_default().to_lowercase(),
            )
        })
        .collect();
    let mut offered = 0;
    for (board, tag) in &boards {
        let note_id = board.data["note_id"].as_str().unwrap_or_default();
        let Ok(note) = Uuid::parse_str(note_id) else {
            continue;
        };
        let canvas: Option<(Option<String>, bool)> = sqlx::query_as(
            "SELECT body, ciphertext IS NOT NULL FROM pages WHERE account_id = $1 AND id = $2 \
             AND kind = 'canvas' AND archived_at IS NULL",
        )
        .bind(account)
        .bind(note)
        .fetch_optional(&mut *conn)
        .await?;
        let shown = match canvas {
            None => continue,
            Some((_, true)) => {
                skipped += 1;
                continue;
            }
            Some((body, false)) => shown_files(&body.unwrap_or_default()),
        };
        for reference in &refs {
            if !reference.tags.iter().any(|t| tags::normalize(t) == *tag) {
                continue;
            }
            let file = reference.data["file"].as_str().unwrap_or_default();
            if shown.contains(&file.to_lowercase())
                || asked.contains(&(note_id.to_string(), file.to_lowercase()))
            {
                continue;
            }
            let mut args = Map::new();
            args.insert("id".into(), json!(note_id));
            args.insert("file".into(), json!(file));
            let line = format!(
                "Add {} to the {} moodboard",
                toolbox::quoted(&title(reference, "title")),
                toolbox::quoted(&title(board, "title"))
            );
            if fixed_step::record_as(
                pool,
                pool.acquire().await?,
                by,
                &add_card,
                args,
                saves,
                ws,
                Some(line),
            )
            .await?
            .is_ok()
            {
                offered += 1;
            }
        }
    }
    let reply = match offered {
        0 => "No new images for moodboards.".to_string(),
        1 => "1 image offered to a moodboard.".to_string(),
        n => format!("{n} images offered to moodboards."),
    };
    Ok(Ok(with_skipped(reply, skipped, SKIPPED_BOARDS)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixels(parts: &[([u8; 3], usize)]) -> Vec<[u8; 4]> {
        parts
            .iter()
            .flat_map(|(rgb, n)| std::iter::repeat_n([rgb[0], rgb[1], rgb[2], 255], *n))
            .collect()
    }

    #[test]
    fn main_colours_are_the_largest_distinct_areas() {
        let navy = [0x1d, 0x35, 0x57];
        let red = [0xe6, 0x39, 0x46];
        let cream = [0xf1, 0xfa, 0xee];
        type Case = (&'static str, Vec<[u8; 4]>, Vec<([u8; 3], f64)>);
        let cases: [Case; 5] = [
            (
                "three flat areas, largest first",
                pixels(&[(red, 20), (navy, 50), (cream, 30)]),
                vec![(navy, 0.5), (cream, 0.3), (red, 0.2)],
            ),
            (
                "near shades of one colour count as one",
                pixels(&[(navy, 60), ([0x1f, 0x37, 0x5a], 20), (red, 20)]),
                vec![(navy, 0.8), (red, 0.2)],
            ),
            (
                "a colour under 3% is left out",
                pixels(&[(navy, 98), (red, 2)]),
                vec![(navy, 0.98)],
            ),
            (
                "at most five colours",
                pixels(&[
                    ([255, 0, 0], 20),
                    ([0, 255, 0], 19),
                    ([0, 0, 255], 18),
                    ([255, 255, 0], 17),
                    ([0, 0, 0], 16),
                    ([255, 255, 255], 10),
                ]),
                vec![
                    ([255, 0, 0], 0.2),
                    ([0, 255, 0], 0.19),
                    ([0, 0, 255], 0.18),
                    ([255, 255, 0], 0.17),
                    ([0, 0, 0], 0.16),
                ],
            ),
            (
                "transparent pixels are not counted",
                vec![[9, 9, 9, 0]; 10],
                vec![],
            ),
        ];
        for (what, input, want) in cases {
            let got: Vec<([u8; 3], f64)> = main_colours(&input)
                .into_iter()
                .map(|s| (s.rgb, (s.share * 100.0).round() / 100.0))
                .collect();
            assert_eq!(got, want, "{what}");
        }
    }

    #[test]
    fn a_palette_is_close_when_the_image_colours_are_near_it_on_average() {
        let image = vec![
            Swatch {
                rgb: [0x1d, 0x35, 0x57],
                share: 0.6,
            },
            Swatch {
                rgb: [0xe6, 0x39, 0x46],
                share: 0.4,
            },
        ];
        let cases: [(&str, Vec<[u8; 3]>, bool); 5] = [
            (
                "the same colours",
                vec![[0x1d, 0x35, 0x57], [0xe6, 0x39, 0x46]],
                true,
            ),
            (
                "a few shades off",
                vec![[0x22, 0x3a, 0x5c], [0xdc, 0x35, 0x40]],
                true,
            ),
            (
                "extra colours don't count against it",
                vec![[0x1d, 0x35, 0x57], [0xe6, 0x39, 0x46], [0xff, 0xd1, 0x66]],
                true,
            ),
            ("one colour missing", vec![[0x1d, 0x35, 0x57]], false),
            (
                "other colours",
                vec![[0x2a, 0x9d, 0x8f], [0xe9, 0xc4, 0x6a]],
                false,
            ),
        ];
        for (what, palette, close) in cases {
            assert_eq!(
                closest_palette(&image, &[palette]).is_some(),
                close,
                "{what}"
            );
        }
        let near = vec![[0x22, 0x3a, 0x5c], [0xdc, 0x35, 0x40]];
        let exact = vec![[0x1d, 0x35, 0x57], [0xe6, 0x39, 0x46]];
        assert_eq!(closest_palette(&image, &[near, exact]), Some(1));
    }

    #[test]
    fn colours_get_plain_names() {
        let cases = [
            ([0x1d, 0x35, 0x57], "Dark blue"),
            ([0xe6, 0x39, 0x46], "Red"),
            ([0xf1, 0xfa, 0xee], "White"),
            ([0x00, 0x00, 0x00], "Black"),
            ([0x80, 0x80, 0x80], "Grey"),
            ([0xc8, 0xc8, 0xc8], "Light grey"),
            ([0x8b, 0x5a, 0x2b], "Brown"),
            ([0xff, 0xa5, 0x00], "Orange"),
            ([0x2a, 0x9d, 0x8f], "Teal"),
            ([0xff, 0xc0, 0xcb], "Light pink"),
        ];
        for (rgb, want) in cases {
            assert_eq!(colour_name(rgb), want, "{}", hex(rgb));
        }
    }

    #[test]
    fn colours_are_read_from_png_files() {
        let mut png = Vec::new();
        let image = image::RgbaImage::from_fn(10, 10, |x, _| {
            if x < 7 {
                image::Rgba([0x1d, 0x35, 0x57, 255])
            } else {
                image::Rgba([0xe6, 0x39, 0x46, 255])
            }
        });
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let got: Vec<[u8; 3]> = image_colours(&png)
            .unwrap()
            .into_iter()
            .map(|s| s.rgb)
            .collect();
        assert_eq!(got, [[0x1d, 0x35, 0x57], [0xe6, 0x39, 0x46]]);
        assert_eq!(image_colours(b"not an image"), None);
    }

    #[test]
    fn every_studio_pack_runs_a_studio_pass() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../community/agents/studio");
        let mut seen = 0;
        for entry in std::fs::read_dir(root).unwrap() {
            let pack: Value =
                serde_json::from_str(&std::fs::read_to_string(entry.unwrap().path()).unwrap())
                    .unwrap();
            for workflow in pack["workflows"].as_array().unwrap() {
                assert!(SCANS.contains(&workflow["tool"].as_str().unwrap()));
                seen += 1;
            }
        }
        assert_eq!(seen, SCANS.len());
    }
}
