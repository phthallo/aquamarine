//! Handwriting on text: where a group of pen strokes is anchored, and where
//! its points land when the text is edited or wraps at another width.
//!
//! Offsets are UTF-16 code units, as the DOM counts them, so the device
//! passes its own offsets through unchanged.
//!
//! A group is anchored to a range of the text by its quote and up to
//! `CONTEXT` units on either side, plus the offset it started at as a hint.
//! Each point is kept in text space: a character of the range, and em from
//! that character's top-left corner. A *text* group (an underline, a circle,
//! a strike) maps each point to its nearest character, so when the range
//! wraps onto two lines the stroke splits there. A *pin* group (a margin
//! note) maps every point to one character, so it keeps its shape and size
//! and moves with that character.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};

/// Units of context kept on each side of the quote.
pub const CONTEXT: usize = 32;
/// Positions are kept at 1/64 em.
const QUANT: f64 = 64.0;
/// Pen points closer than this to the line through their neighbours are
/// dropped (Ramer-Douglas-Peucker), in device pixels.
pub const SIMPLIFY_PX: f64 = 0.3;
/// The most occurrences of a quote weighed when re-anchoring.
const MAX_CANDIDATES: usize = 2000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
    /// Where the quote started when it was anchored.
    pub start: u32,
}

/// Where an anchor is in the text now. `exact` when the quote and all its
/// context were found unchanged.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placed {
    pub start: usize,
    pub end: usize,
    pub exact: bool,
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

/// `at` moved off the second half of a surrogate pair, so a slice never
/// splits a character. `forward` moves it past the pair instead.
fn boundary(t: &[u16], at: usize, forward: bool) -> usize {
    let at = at.min(t.len());
    if at > 0 && at < t.len() && (0xDC00..0xE000).contains(&t[at]) {
        if forward { at + 1 } else { at - 1 }
    } else {
        at
    }
}

fn string(t: &[u16]) -> String {
    String::from_utf16_lossy(t)
}

/// The anchor of `start..end` in `text`.
pub fn anchor(text: &str, start: usize, end: usize) -> Anchor {
    let t = units(text);
    let start = boundary(&t, start, false);
    let end = boundary(&t, end.max(start), true);
    let before = boundary(&t, start.saturating_sub(CONTEXT), true);
    let after = boundary(&t, end + CONTEXT, false);
    Anchor {
        quote: string(&t[start..end]),
        prefix: string(&t[before..start]),
        suffix: string(&t[end..after]),
        start: start as u32,
    }
}

fn occurrences(t: &[u16], q: &[u16]) -> Vec<usize> {
    if q.is_empty() || q.len() > t.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for i in 0..=t.len() - q.len() {
        if t[i] == q[0] && &t[i..i + q.len()] == q {
            out.push(i);
            if out.len() == MAX_CANDIDATES {
                break;
            }
        }
    }
    out
}

/// How many units `a` and `b` share at their ends.
fn common_tail(a: &[u16], b: &[u16]) -> usize {
    a.iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(x, y)| x == y)
        .count()
}

fn common_head(a: &[u16], b: &[u16]) -> usize {
    a.iter().zip(b).take_while(|(x, y)| x == y).count()
}

/// The candidate with the most matching context, nearest the hint on a tie.
fn best(
    candidates: impl Iterator<Item = (usize, usize, usize)>,
    hint: usize,
) -> Option<(usize, usize, usize)> {
    candidates.max_by(|a, b| {
        a.2.cmp(&b.2)
            .then(b.0.abs_diff(hint).cmp(&a.0.abs_diff(hint)))
    })
}

/// Where `anchor` is in `text` now, or None when it cannot be placed: the
/// quoted words are gone. Ink that cannot be placed is kept, never deleted.
pub fn reanchor(text: &str, anchor: &Anchor) -> Option<Placed> {
    let t = units(text);
    let (q, p, s) = (
        units(&anchor.quote),
        units(&anchor.prefix),
        units(&anchor.suffix),
    );
    let hint = anchor.start as usize;
    if q.is_empty() {
        return None;
    }
    // The quote itself, scored by how much context still matches.
    let found = best(
        occurrences(&t, &q).into_iter().map(|i| {
            let score = common_tail(&t[..i], &p) + common_head(&t[i + q.len()..], &s);
            (i, i + q.len(), score)
        }),
        hint,
    );
    if let Some((start, end, score)) = found {
        return Some(Placed {
            start,
            end,
            exact: score == p.len() + s.len(),
        });
    }
    // Edited inside: the text between the prefix and the suffix, when both
    // are still there and not too far apart.
    let quote_len = q.len();
    let reach = (quote_len * 2).max(quote_len + 64);
    let ends_of_prefix: Vec<usize> = if p.is_empty() {
        vec![0]
    } else {
        occurrences(&t, &p)
            .into_iter()
            .map(|i| i + p.len())
            .collect()
    };
    let starts_of_suffix: Vec<usize> = if s.is_empty() {
        vec![t.len()]
    } else {
        occurrences(&t, &s)
    };
    let between = best(
        ends_of_prefix.iter().flat_map(|&a| {
            starts_of_suffix
                .iter()
                .filter(move |&&b| b > a && b - a <= reach)
                .map(move |&b| (a, b, usize::MAX - (b - a).abs_diff(quote_len)))
        }),
        hint,
    );
    if let Some((start, end, _)) = between {
        return Some(Placed {
            start,
            end,
            exact: false,
        });
    }
    // Edited inside and at one edge: the half of the quote that is left,
    // next to its own context.
    let half = q.len() / 2;
    if half >= 3 {
        let head = best(
            occurrences(&t, &q[..half])
                .into_iter()
                .map(|i| (i, i, common_tail(&t[..i], &p)))
                .filter(|c| c.2 >= p.len().min(8)),
            hint,
        );
        if let Some((start, _, _)) = head {
            let end = boundary(&t, (start + q.len()).min(t.len()), true);
            return Some(Placed {
                start,
                end,
                exact: false,
            });
        }
        let tail = &q[q.len() - half..];
        let tail_at = best(
            occurrences(&t, tail)
                .into_iter()
                .map(|i| (i, i + half, common_head(&t[i + half..], &s)))
                .filter(|c| c.2 >= s.len().min(8)),
            hint,
        );
        if let Some((_, end, _)) = tail_at {
            let start = boundary(&t, end.saturating_sub(q.len()), false);
            return Some(Placed {
                start,
                end,
                exact: false,
            });
        }
    }
    None
}

/// One character's box as the device measured it: its left and right edges
/// and its top in pixels, its font size, and which line it is on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CharBox {
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub em: f64,
    pub line: u32,
}

impl CharBox {
    /// Rows of five numbers, as the device sends them.
    pub fn rows(flat: &[f64]) -> Vec<CharBox> {
        flat.chunks_exact(5)
            .map(|r| CharBox {
                left: r[0],
                right: r[1],
                top: r[2],
                em: r[3],
                line: r[4].max(0.0) as u32,
            })
            .collect()
    }
}

/// A point in text space: the character (from the start of the range), em
/// from that character's top-left corner, and pressure (0 to 1, or none).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextPoint {
    pub char: u32,
    pub dx: f64,
    pub dy: f64,
    pub pressure: Option<f64>,
}

/// A point in pixels, with its pressure.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    pub pressure: Option<f64>,
}

/// The character `p` is nearest: on the line whose band holds it, else the
/// nearest line, then the nearest by x on that line.
/// How much a point's distance below a line counts against its distance
/// above the next one. An underline drawn by hand often sits nearer the next
/// line's tops than its own words; at a fifth, a point in the gap belongs
/// to the line above until five sixths of the way down.
const BELOW: f64 = 0.2;

fn nearest(boxes: &[CharBox], p: &Point) -> usize {
    let vertical = |b: &CharBox| {
        let bottom = b.top + b.em;
        if p.y < b.top {
            b.top - p.y
        } else if p.y > bottom {
            (p.y - bottom) * BELOW
        } else {
            0.0
        }
    };
    let horizontal = |b: &CharBox| {
        if p.x < b.left {
            b.left - p.x
        } else if p.x > b.right {
            p.x - b.right
        } else {
            0.0
        }
    };
    // Height counts four times width, so a point keeps to its line, but a
    // circle's top arc over a word still goes with that word rather than
    // with a short heading above it that has no characters there.
    let mut best = 0;
    let mut score = f64::INFINITY;
    for (i, b) in boxes.iter().enumerate() {
        let s = vertical(b) * 4.0 + horizontal(b);
        if s < score {
            best = i;
            score = s;
        }
    }
    best
}

fn quantise(v: f64) -> f64 {
    (v * QUANT).round() / QUANT
}

/// Pixel strokes in text space. `pin` maps every point to the character
/// nearest the group's first point, so the group keeps its shape.
pub fn to_text(strokes: &[Vec<Point>], boxes: &[CharBox], pin: bool) -> Vec<Vec<TextPoint>> {
    if boxes.is_empty() {
        return Vec::new();
    }
    // A pinned group follows the character under its middle, so a circle
    // moves with the word inside it.
    let pinned = pin
        .then(|| {
            let points: Vec<&Point> = strokes.iter().flatten().collect();
            let n = points.len() as f64;
            (n > 0.0).then(|| {
                let middle = Point {
                    x: points.iter().map(|p| p.x).sum::<f64>() / n,
                    y: points.iter().map(|p| p.y).sum::<f64>() / n,
                    pressure: None,
                };
                nearest(boxes, &middle)
            })
        })
        .flatten();
    strokes
        .iter()
        .map(|stroke| {
            let chars: Vec<usize> = stroke
                .iter()
                .map(|p| pinned.unwrap_or_else(|| nearest(boxes, p)))
                .collect();
            // A point where the character changes is kept, so the stroke
            // can still split where a line wraps between two characters.
            let fixed: Vec<bool> = (0..stroke.len())
                .map(|i| {
                    i == 0
                        || i + 1 == stroke.len()
                        || chars[i] != chars[i - 1]
                        || chars[i] != chars[i + 1]
                })
                .collect();
            simplify(stroke, SIMPLIFY_PX, &fixed)
                .into_iter()
                .map(|k| {
                    let p = stroke[k];
                    let b = &boxes[chars[k]];
                    let em = if b.em > 0.0 { b.em } else { 16.0 };
                    TextPoint {
                        char: chars[k] as u32,
                        dx: quantise((p.x - b.left) / em),
                        dy: quantise((p.y - b.top) / em),
                        pressure: p
                            .pressure
                            .map(|v| (v.clamp(0.0, 1.0) * 255.0).round() / 255.0),
                    }
                })
                .collect()
        })
        .filter(|s: &Vec<TextPoint>| !s.is_empty())
        .collect()
}

/// Where text-space strokes land on the boxes measured now. A range that
/// grew or shrank since the ink was drawn (`drawn_len` units then, `boxes`
/// now) has its characters spread over the new length. A stroke splits
/// where consecutive points land on different lines.
pub fn place(strokes: &[Vec<TextPoint>], boxes: &[CharBox], drawn_len: usize) -> Vec<Vec<Point>> {
    let mut out = Vec::new();
    if boxes.is_empty() {
        return out;
    }
    let last = boxes.len() - 1;
    let spread = |c: u32| -> usize {
        let c = c as usize;
        if drawn_len <= 1 || drawn_len == boxes.len() {
            c.min(last)
        } else {
            ((c as f64 * last as f64 / (drawn_len - 1) as f64).round() as usize).min(last)
        }
    };
    for stroke in strokes {
        let mut segment: Vec<Point> = Vec::new();
        let mut line = None;
        for p in stroke {
            let b = &boxes[spread(p.char)];
            if line.is_some_and(|l| l != b.line) && !segment.is_empty() {
                out.push(std::mem::take(&mut segment));
            }
            line = Some(b.line);
            segment.push(Point {
                x: b.left + p.dx * b.em,
                y: b.top + p.dy * b.em,
                pressure: p.pressure,
            });
        }
        if !segment.is_empty() {
            out.push(segment);
        }
    }
    out
}

/// How a group anchored to a box (an event's block, a day's column, an
/// extension's keyed element) follows the box when its size changes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BoxScale {
    /// Stretched with the box: each point keeps its share of the width and
    /// height, at 1/(64 × `BOX_UNIT`) of the box.
    Box,
    /// Kept in em from the box's top-left corner, so handwriting keeps its
    /// size; shrunk to fit when the box gets too small for it.
    Em,
}

/// A box-scaled point's share of its box, times this, so it is kept at the
/// same 1/64 steps as em: 1/4096 of the box.
const BOX_UNIT: f64 = 64.0;
/// The most a box shrinks an em-scaled group to keep it inside.
const MIN_FIT: f64 = 0.25;

/// Pixel strokes, from the box's top-left corner, kept relative to a box
/// `width` × `height` pixels whose font size is `em`. Every point is on
/// character 0, so `encode` keeps them as text-space points are kept.
pub fn to_box(
    strokes: &[Vec<Point>],
    width: f64,
    height: f64,
    em: f64,
    scale: BoxScale,
) -> Vec<Vec<TextPoint>> {
    let em = if em > 0.0 { em } else { 16.0 };
    let (sx, sy) = match scale {
        BoxScale::Box if width > 0.0 && height > 0.0 => (BOX_UNIT / width, BOX_UNIT / height),
        _ => (1.0 / em, 1.0 / em),
    };
    strokes
        .iter()
        .map(|stroke| {
            let fixed: Vec<bool> = (0..stroke.len())
                .map(|i| i == 0 || i + 1 == stroke.len())
                .collect();
            simplify(stroke, SIMPLIFY_PX, &fixed)
                .into_iter()
                .map(|k| {
                    let p = stroke[k];
                    TextPoint {
                        char: 0,
                        dx: quantise(p.x * sx),
                        dy: quantise(p.y * sy),
                        pressure: p
                            .pressure
                            .map(|v| (v.clamp(0.0, 1.0) * 255.0).round() / 255.0),
                    }
                })
                .collect()
        })
        .filter(|s: &Vec<TextPoint>| !s.is_empty())
        .collect()
}

/// Where box-anchored strokes land in a box measured now: `left` and `top`
/// its corner, `width` × `height` its size and `em` its font size. Answers
/// the points and the factor an em-scaled group was shrunk by to fit (1
/// when it fits, or for a box-scaled group).
pub fn place_box(
    strokes: &[Vec<TextPoint>],
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    em: f64,
    scale: BoxScale,
) -> (Vec<Vec<Point>>, f64) {
    let em = if em > 0.0 { em } else { 16.0 };
    let (sx, sy, fit) = match scale {
        BoxScale::Box => (width / BOX_UNIT, height / BOX_UNIT, 1.0),
        BoxScale::Em => {
            let (mut right, mut bottom) = (0.0f64, 0.0f64);
            for p in strokes.iter().flatten() {
                right = right.max(p.dx * em);
                bottom = bottom.max(p.dy * em);
            }
            let mut fit = 1.0f64;
            if right > width && width > 0.0 {
                fit = fit.min(width / right);
            }
            if bottom > height && height > 0.0 {
                fit = fit.min(height / bottom);
            }
            let fit = fit.max(MIN_FIT);
            (em * fit, em * fit, fit)
        }
    };
    let out = strokes
        .iter()
        .map(|stroke| {
            stroke
                .iter()
                .map(|p| Point {
                    x: left + p.dx * sx,
                    y: top + p.dy * sy,
                    pressure: p.pressure,
                })
                .collect()
        })
        .filter(|s: &Vec<Point>| !s.is_empty())
        .collect();
    (out, fit)
}

/// The indexes of the points Ramer-Douglas-Peucker keeps, with every `fixed`
/// one kept.
fn simplify(points: &[Point], tolerance: f64, fixed: &[bool]) -> Vec<usize> {
    let mut keep: Vec<bool> = (0..points.len())
        .map(|i| fixed[i] || i == 0 || i + 1 == points.len())
        .collect();
    let anchors: Vec<usize> = (0..points.len()).filter(|&i| keep[i]).collect();
    let mut stack: Vec<(usize, usize)> = anchors.windows(2).map(|w| (w[0], w[1])).collect();
    while let Some((from, to)) = stack.pop() {
        let (a, b) = (&points[from], &points[to]);
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let len = dx * dx + dy * dy;
        let mut worst = (0.0, 0);
        for (i, p) in points.iter().enumerate().take(to).skip(from + 1) {
            let t = if len > 0.0 {
                (((p.x - a.x) * dx + (p.y - a.y) * dy) / len).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let d = (p.x - (a.x + t * dx)).hypot(p.y - (a.y + t * dy));
            if d > worst.0 {
                worst = (d, i);
            }
        }
        if worst.0 > tolerance {
            keep[worst.1] = true;
            stack.push((from, worst.1));
            stack.push((worst.1, to));
        }
    }
    (0..points.len()).filter(|&i| keep[i]).collect()
}

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

fn unzigzag(v: u64) -> i64 {
    ((v >> 1) as i64) ^ -((v & 1) as i64)
}

fn put(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn take(bytes: &[u8], at: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let b = *bytes.get(*at)?;
        *at += 1;
        v |= u64::from(b & 0x7f) << shift;
        if b & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

/// Text-space strokes as base64: a version byte, whether points carry
/// pressure, then per stroke its point count and per point the deltas of
/// character, x and y (1/64 em, zigzag varints) and a pressure byte.
pub fn encode(strokes: &[Vec<TextPoint>]) -> String {
    let pressure = strokes.iter().flatten().any(|p| p.pressure.is_some());
    let mut out = vec![1u8, u8::from(pressure)];
    put(&mut out, strokes.len() as u64);
    let (mut c, mut x, mut y) = (0i64, 0i64, 0i64);
    for stroke in strokes {
        put(&mut out, stroke.len() as u64);
        for p in stroke {
            let (pc, px, py) = (
                i64::from(p.char),
                (p.dx * QUANT).round() as i64,
                (p.dy * QUANT).round() as i64,
            );
            put(&mut out, zigzag(pc - c));
            put(&mut out, zigzag(px - x));
            put(&mut out, zigzag(py - y));
            (c, x, y) = (pc, px, py);
            if pressure {
                out.push((p.pressure.unwrap_or(0.5) * 255.0).round() as u8);
            }
        }
    }
    STANDARD.encode(out)
}

/// The strokes `encode` wrote, or None when the data is not that.
pub fn decode(data: &str) -> Option<Vec<Vec<TextPoint>>> {
    let bytes = STANDARD.decode(data).ok()?;
    if bytes.first() != Some(&1) {
        return None;
    }
    let pressure = *bytes.get(1)? == 1;
    let mut at = 2;
    let count = take(&bytes, &mut at)? as usize;
    let mut strokes = Vec::with_capacity(count.min(4096));
    let (mut c, mut x, mut y) = (0i64, 0i64, 0i64);
    for _ in 0..count {
        let n = take(&bytes, &mut at)? as usize;
        let mut stroke = Vec::with_capacity(n.min(1 << 16));
        for _ in 0..n {
            c += unzigzag(take(&bytes, &mut at)?);
            x += unzigzag(take(&bytes, &mut at)?);
            y += unzigzag(take(&bytes, &mut at)?);
            let p = if pressure {
                let v = *bytes.get(at)?;
                at += 1;
                Some(f64::from(v) / 255.0)
            } else {
                None
            };
            stroke.push(TextPoint {
                char: u32::try_from(c).ok()?,
                dx: x as f64 / QUANT,
                dy: y as f64 / QUANT,
                pressure: p,
            });
        }
        strokes.push(stroke);
    }
    (at == bytes.len()).then_some(strokes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = "The quick brown fox jumps over the lazy dog. The quick brown cat sleeps.";

    fn range_of(text: &str, word: &str) -> (usize, usize) {
        let start = text.find(word).unwrap();
        (start, start + word.len())
    }

    #[test]
    fn unchanged_text_places_exactly() {
        let (s, e) = range_of(TEXT, "brown fox");
        let a = anchor(TEXT, s, e);
        assert_eq!(
            reanchor(TEXT, &a),
            Some(Placed {
                start: s,
                end: e,
                exact: true
            })
        );
    }

    #[test]
    fn repeated_quote_follows_its_own_context() {
        // "The quick brown" is in the text twice; the anchor is on the second.
        let second = TEXT.rfind("quick brown").unwrap();
        let a = anchor(TEXT, second, second + "quick brown".len());
        let edited = format!("Intro. {TEXT}");
        let placed = reanchor(&edited, &a).unwrap();
        assert_eq!(&edited[placed.start..placed.end], "quick brown");
        assert_eq!(placed.start, second + "Intro. ".len());
    }

    #[test]
    fn edits_before_inside_and_after() {
        let (s, e) = range_of(TEXT, "jumps over");
        let a = anchor(TEXT, s, e);
        let cases = [
            (
                "insert before",
                TEXT.replace("quick", "very quick"),
                "jumps over",
            ),
            ("delete before", TEXT.replace("quick ", ""), "jumps over"),
            (
                "insert after",
                TEXT.replace("lazy", "very lazy"),
                "jumps over",
            ),
            (
                "delete after",
                TEXT.replace(" the lazy dog", ""),
                "jumps over",
            ),
            (
                "insert inside",
                TEXT.replace("jumps over", "jumps right over"),
                "jumps right over",
            ),
            (
                "delete inside",
                TEXT.replace("jumps over", "jumpsover"),
                "jumpsover",
            ),
        ];
        for (name, text, expected) in cases {
            let placed = reanchor(&text, &a).unwrap_or_else(|| panic!("{name}: not placed"));
            assert_eq!(&text[placed.start..placed.end], expected, "{name}");
        }
    }

    #[test]
    fn quote_and_context_gone_is_loose() {
        let (s, e) = range_of(TEXT, "lazy dog");
        let a = anchor(TEXT, s, e);
        assert_eq!(reanchor("Something else entirely.", &a), None);
        // The quoted words deleted, their context left touching.
        assert_eq!(reanchor(&TEXT.replace("lazy dog", ""), &a), None);
    }

    #[test]
    fn offsets_are_utf16_and_never_split_a_pair() {
        let text = "Pick 🍎 apples today";
        let units: Vec<u16> = text.encode_utf16().collect();
        // "apples" in UTF-16 units: "Pick " 5 + apple 2 + " " 1.
        let a = anchor(text, 8, 14);
        assert_eq!(a.quote, "apples");
        assert_eq!(a.prefix, "Pick 🍎 ");
        let p = reanchor(&format!("Then {text}"), &a).unwrap();
        assert_eq!((p.start, p.end), (13, 19));
        // A range starting or ending inside the emoji's pair takes all of it.
        assert_eq!(units.len(), 20);
        assert_eq!(anchor(text, 6, 7).quote, "🍎");
        assert_eq!(anchor(text, 5, 6).quote, "🍎");
    }

    /// One box per character of `n`, `per_line` to a line, 10 px wide and
    /// 16 px type, lines 24 px apart.
    fn grid(n: usize, per_line: usize) -> Vec<CharBox> {
        (0..n)
            .map(|i| {
                let (line, col) = (i / per_line, i % per_line);
                let left = col as f64 * 10.0;
                CharBox {
                    left,
                    right: left + 10.0,
                    top: line as f64 * 24.0,
                    em: 16.0,
                    line: line as u32,
                }
            })
            .collect()
    }

    fn underline(boxes: &[CharBox]) -> Vec<Point> {
        let y = boxes[0].top + 18.0;
        let end = boxes.last().unwrap().right;
        (0..=20)
            .map(|i| Point {
                x: end * f64::from(i) / 20.0,
                y,
                pressure: Some(0.5),
            })
            .collect()
    }

    #[test]
    fn underline_covers_the_same_words_after_reflow() {
        // 30 characters on one line at 1280 px; 12 to a line at 390 px.
        let wide = grid(30, 100);
        let text = to_text(&[underline(&wide)], &wide, false);
        let narrow = grid(30, 12);
        let placed = place(&text, &narrow, 30);
        assert_eq!(placed.len(), 3, "one segment per line");
        for (segment, line) in placed.iter().zip(0..) {
            for p in segment {
                assert!(
                    (p.y - (f64::from(line) * 24.0 + 18.0)).abs() < 0.5,
                    "under its own line"
                );
            }
        }
        // The same characters are underlined: first to last.
        assert!(placed[0][0].x <= 1.0);
        assert!((placed[2].last().unwrap().x - narrow[29].right).abs() <= 10.0);
    }

    #[test]
    fn underline_low_in_the_gap_stays_with_the_line_above() {
        // Lines 27 px apart with 16 px type, as a note's paragraphs are; the
        // pen runs 25 px below the line's top, 2 px above the next line.
        let boxes: Vec<CharBox> = grid(24, 12)
            .into_iter()
            .map(|b| CharBox {
                top: f64::from(b.line) * 27.0,
                ..b
            })
            .collect();
        let pen: Vec<Point> = (0..=10)
            .map(|i| Point {
                x: 120.0 * f64::from(i) / 10.0,
                y: 25.0,
                pressure: None,
            })
            .collect();
        let text = to_text(&[pen], &boxes, false);
        assert!(
            text[0].iter().all(|p| p.char < 12),
            "every point on the first line"
        );
        // A mark just above the second line's words is still on that line.
        let over = Point {
            x: 5.0,
            y: 26.0,
            pressure: None,
        };
        assert_eq!(nearest(&boxes, &over), 12);
    }

    #[test]
    fn circle_top_over_a_word_stays_with_it_under_a_short_heading() {
        // A heading of 3 characters, then a line of 12; the circle's top is
        // 5 px above character 13, 6 px below the heading's line.
        let mut boxes = grid(3, 12);
        boxes.extend(grid(12, 12).into_iter().map(|b| CharBox {
            top: 27.0,
            line: 1,
            ..b
        }));
        let top_arc = Point {
            x: 105.0,
            y: 22.0,
            pressure: None,
        };
        assert_eq!(nearest(&boxes, &top_arc), 13);
    }

    #[test]
    fn pinned_circle_follows_the_character_in_its_middle() {
        let boxes = grid(30, 100);
        // A loop around characters 10 to 14, starting on its left side.
        let circle: Vec<Point> = (0..=16)
            .map(|i| {
                let a = std::f64::consts::PI * f64::from(i) / 8.0;
                Point {
                    x: 125.0 - 30.0 * a.cos(),
                    y: 8.0 + 14.0 * a.sin(),
                    pressure: None,
                }
            })
            .collect();
        let text = to_text(&[circle], &boxes, true);
        assert!(text[0].iter().all(|p| p.char == 12));
    }

    #[test]
    fn pinned_note_keeps_its_shape_after_reflow() {
        let wide = grid(30, 100);
        // A note in the margin right of the line, 40 px wide.
        let note: Vec<Point> = (0..10)
            .map(|i| Point {
                x: 320.0 + f64::from(i) * 4.0,
                y: 4.0 + f64::from(i % 2) * 8.0,
                pressure: None,
            })
            .collect();
        let text = to_text(std::slice::from_ref(&note), &wide, true);
        let placed = place(&text, &grid(30, 12), 30);
        assert_eq!(placed.len(), 1, "a pinned group never splits");
        let xs: Vec<f64> = placed[0].iter().map(|p| p.x).collect();
        assert!(
            (xs.last().unwrap() - xs[0] - 36.0).abs() < 0.5,
            "same width"
        );
    }

    #[test]
    fn range_that_grew_spreads_points_over_it() {
        let wide = grid(10, 100);
        let text = to_text(&[underline(&wide)], &wide, false);
        let placed = place(&text, &grid(20, 100), 10);
        let last = placed[0].last().unwrap();
        assert!(last.x >= 190.0, "reaches the end of the longer range");
    }

    #[test]
    fn encoding_round_trips() {
        let wide = grid(30, 12);
        let mut strokes = to_text(&[underline(&wide)], &wide, false);
        strokes.push(vec![TextPoint {
            char: 3,
            dx: -1.5,
            dy: 2.25,
            pressure: None,
        }]);
        let back = decode(&encode(&strokes)).unwrap();
        assert_eq!(back.len(), strokes.len());
        for (a, b) in back.iter().flatten().zip(strokes.iter().flatten()) {
            assert_eq!((a.char, a.dx, a.dy), (b.char, b.dx, b.dy));
            assert!((a.pressure.unwrap_or(0.5) - b.pressure.unwrap_or(0.5)).abs() < 1.0 / 255.0);
        }
        assert_eq!(decode("not base64!"), None);
        assert_eq!(decode(&STANDARD.encode([2u8, 0, 0])), None);
    }

    #[test]
    fn simplify_drops_points_on_a_line() {
        // 100 samples along a straight line over one character.
        let line: Vec<Point> = (0..100)
            .map(|i| Point {
                x: f64::from(i) * 0.09,
                y: 4.0,
                pressure: None,
            })
            .collect();
        let boxes = grid(10, 100);
        assert_eq!(to_text(&[line], &boxes, false)[0].len(), 2);
    }

    fn cross() -> Vec<Vec<Point>> {
        let p = |x: f64, y: f64| Point {
            x,
            y,
            pressure: Some(0.5),
        };
        vec![
            vec![p(10.0, 10.0), p(90.0, 40.0)],
            vec![p(90.0, 10.0), p(10.0, 40.0)],
        ]
    }

    #[test]
    fn box_scaled_ink_stretches_with_its_box() {
        // Drawn on a 100 × 50 block, which then doubles in width and height.
        let kept = decode(&encode(&to_box(&cross(), 100.0, 50.0, 16.0, BoxScale::Box))).unwrap();
        let (placed, fit) = place_box(&kept, 5.0, 7.0, 200.0, 100.0, 16.0, BoxScale::Box);
        assert_eq!(fit, 1.0);
        let first = placed[0][0];
        let end = placed[0][1];
        assert!((first.x - 25.0).abs() < 0.1 && (first.y - 27.0).abs() < 0.1);
        assert!((end.x - 185.0).abs() < 0.1 && (end.y - 87.0).abs() < 0.1);
    }

    #[test]
    fn em_scaled_ink_keeps_its_size_and_shrinks_only_to_fit() {
        let kept = to_box(&cross(), 100.0, 50.0, 16.0, BoxScale::Em);
        // A wider box leaves the writing as it was.
        let (wide, fit) = place_box(&kept, 0.0, 0.0, 400.0, 200.0, 16.0, BoxScale::Em);
        assert_eq!(fit, 1.0);
        assert!((wide[0][1].x - 90.0).abs() < 0.1);
        // Half as wide: shrunk to fit, keeping its shape.
        let (narrow, fit) = place_box(&kept, 0.0, 0.0, 45.0, 200.0, 16.0, BoxScale::Em);
        assert!((fit - 0.5).abs() < 0.01);
        assert!((narrow[0][1].x - 45.0).abs() < 0.1 && (narrow[0][1].y - 20.0).abs() < 0.1);
        // Never smaller than a quarter.
        assert_eq!(
            place_box(&kept, 0.0, 0.0, 1.0, 1.0, 16.0, BoxScale::Em).1,
            MIN_FIT
        );
    }
}
