//! A published canvas as one SVG whose viewBox is the canvas's bounds, so
//! it fits the screen with no script. Shapes, arrows and ink are SVG; each
//! card's text is HTML in a foreignObject. Positions are SVG attributes, as
//! the page's policy allows no inline styles. The canvas script only moves
//! the viewBox.
use aquamarine_core::markdown::{RenderOptions, render_html};
use serde_json::Value;

use crate::browser::esc;

/// Room around the cards, and above them for a group's label.
const PAD: f64 = 32.0;
const LABEL_ROOM: f64 = 24.0;
const ARROW_LENGTH: f64 = 12.0;
const ARROW_HALF: f64 = 5.0;

#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn num(v: f64) -> String {
    let r = (v * 100.0).round() / 100.0;
    if r == 0.0 { "0".into() } else { format!("{r}") }
}

fn f(v: &Value, key: &str) -> f64 {
    v[key].as_f64().filter(|n| n.is_finite()).unwrap_or(0.0)
}

fn rect(node: &Value) -> Rect {
    Rect {
        x: f(node, "x"),
        y: f(node, "y"),
        w: f(node, "width"),
        h: f(node, "height"),
    }
}

/// A preset colour as a `data-color` attribute the stylesheet colours, or a
/// hex colour as SVG paint attributes, which the policy allows where it
/// refuses inline styles. `paint` names the attributes a hex colour sets.
fn colour(color: Option<&str>, paint: &[&str]) -> String {
    match color {
        Some(c) if matches!(c, "1" | "2" | "3" | "4" | "5" | "6") => {
            format!(" data-color=\"{c}\"")
        }
        _ => hex(color, paint),
    }
}

/// A hex colour as SVG paint attributes; nothing for any other colour.
fn hex(color: Option<&str>, paint: &[&str]) -> String {
    match color {
        Some(c) if c.starts_with('#') && c[1..].chars().all(|c| c.is_ascii_hexdigit()) => paint
            .iter()
            .map(|attr| format!(" {attr}=\"{c}\""))
            .collect(),
        _ => String::new(),
    }
}

/// The SVG element for a card's outline in `shape`.
fn outline(shape: &str, r: Rect, class: &str, attrs: &str) -> String {
    match shape {
        "ellipse" => format!(
            "<ellipse class=\"{class}\" cx=\"{}\" cy=\"{}\" rx=\"{}\" ry=\"{}\"{attrs}/>",
            num(r.x + r.w / 2.0),
            num(r.y + r.h / 2.0),
            num(r.w / 2.0),
            num(r.h / 2.0)
        ),
        "diamond" => format!(
            "<polygon class=\"{class}\" points=\"{},{} {},{} {},{} {},{}\"{attrs}/>",
            num(r.x + r.w / 2.0),
            num(r.y),
            num(r.x + r.w),
            num(r.y + r.h / 2.0),
            num(r.x + r.w / 2.0),
            num(r.y + r.h),
            num(r.x),
            num(r.y + r.h / 2.0)
        ),
        _ => format!(
            "<rect class=\"{class}\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" rx=\"6\"{attrs}/>",
            num(r.x),
            num(r.y),
            num(r.w),
            num(r.h)
        ),
    }
}

/// HTML laid over a card's box.
fn over(r: Rect, class: &str, html: &str) -> String {
    format!(
        "<foreignObject x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\">\
         <div xmlns=\"http://www.w3.org/1999/xhtml\" class=\"{class}\">{html}</div></foreignObject>",
        num(r.x),
        num(r.y),
        num(r.w),
        num(r.h)
    )
}

fn card(node: &Value) -> String {
    let r = rect(node);
    let color = node["color"].as_str();
    let shape = node["shape"].as_str().unwrap_or("rectangle");
    // A card is its box, a tint of its colour over that, then its text.
    let boxed = |shape: &str, extra: &str| {
        let mut out = outline(shape, r, &format!("pc-box{extra}"), "");
        if color.is_some() {
            let class = if shape == "sticky" {
                "pc-tint sticky"
            } else {
                "pc-tint"
            };
            out.push_str(&outline(
                shape,
                r,
                class,
                &colour(color, &["fill", "stroke"]),
            ));
        }
        out
    };
    match node["type"].as_str().unwrap_or("") {
        "group" => {
            let mut out = outline("rectangle", r, "pc-group", &colour(color, &["stroke"]));
            if let Some(label) = node["label"].as_str() {
                out.push_str(&format!(
                    "<text class=\"pc-group-label\" x=\"{}\" y=\"{}\">{}</text>",
                    num(r.x + 2.0),
                    num(r.y - 8.0),
                    esc(label)
                ));
            }
            out
        }
        "text" => {
            let text = with_line_breaks(node["text"].as_str().unwrap_or(""));
            let html = render_html(&text, &RenderOptions::default());
            let class = if shape == "rectangle" {
                "pc-card".to_string()
            } else {
                format!("pc-card {shape}")
            };
            boxed(shape, if shape == "sticky" { " sticky" } else { "" })
                + &over(r, &class, &format!("<div class=\"prose\">{html}</div>"))
        }
        "file" => {
            if let Some(note) = node["note"].as_str() {
                let name = note
                    .strip_suffix(".canvas")
                    .filter(|n| !n.is_empty())
                    .unwrap_or(note);
                let title = match node["href"].as_str() {
                    Some(href) => format!("<a href=\"{}\">{}</a>", esc(href), esc(name)),
                    None => format!("<span>{}</span>", esc(name)),
                };
                return boxed("rectangle", "")
                    + &over(r, "pc-card", &format!("<p class=\"pc-title\">{title}</p>"));
            }
            let file = node["file"].as_str().unwrap_or("");
            match node["src"].as_str() {
                Some(src) => format!(
                    "<image href=\"{}\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" \
                     preserveAspectRatio=\"xMidYMid meet\" role=\"img\" aria-label=\"{}\"/>",
                    esc(src),
                    num(r.x),
                    num(r.y),
                    num(r.w),
                    num(r.h),
                    esc(file)
                ),
                None => {
                    boxed("rectangle", " missing")
                        + &over(
                            r,
                            "pc-card",
                            &format!("<p class=\"pc-title\">{}</p>", esc(file)),
                        )
                }
            }
        }
        "link" => {
            let html = match node["url"].as_str() {
                Some(url) => {
                    let host = url
                        .split_once("://")
                        .map_or(url, |(_, rest)| rest)
                        .split(['/', '?', '#'])
                        .next()
                        .unwrap_or(url);
                    format!(
                        "<p class=\"pc-title\"><a href=\"{}\" rel=\"noopener nofollow ugc\">{}</a></p>\
                         <p class=\"pc-url\">{}</p>",
                        esc(url),
                        esc(host),
                        esc(url)
                    )
                }
                None => String::new(),
            };
            boxed("rectangle", "") + &over(r, "pc-card", &html)
        }
        _ => boxed("rectangle", " missing"),
    }
}

fn anchor(r: Rect, side: &str) -> Point {
    match side {
        "top" => Point {
            x: r.x + r.w / 2.0,
            y: r.y,
        },
        "bottom" => Point {
            x: r.x + r.w / 2.0,
            y: r.y + r.h,
        },
        "left" => Point {
            x: r.x,
            y: r.y + r.h / 2.0,
        },
        _ => Point {
            x: r.x + r.w,
            y: r.y + r.h / 2.0,
        },
    }
}

fn horizontal(side: &str) -> bool {
    side == "left" || side == "right"
}

fn outward(side: &str) -> (f64, f64) {
    match side {
        "top" => (0.0, -1.0),
        "bottom" => (0.0, 1.0),
        "left" => (-1.0, 0.0),
        _ => (1.0, 0.0),
    }
}

/// The sides of `from` and `to` that face each other (`facingSides` in
/// edges.tsx).
fn facing(from: Rect, to: Rect) -> (&'static str, &'static str) {
    let dx = to.x + to.w / 2.0 - (from.x + from.w / 2.0);
    let dy = to.y + to.h / 2.0 - (from.y + from.h / 2.0);
    if dx.abs() >= dy.abs() {
        if dx >= 0.0 {
            ("right", "left")
        } else {
            ("left", "right")
        }
    } else if dy >= 0.0 {
        ("bottom", "top")
    } else {
        ("top", "bottom")
    }
}

fn bend(start: Point, a: &str, end: Point, b: &str) -> Option<Vec<Point>> {
    if horizontal(a) == horizontal(b) {
        return None;
    }
    let corner = if horizontal(a) {
        Point {
            x: end.x,
            y: start.y,
        }
    } else {
        Point {
            x: start.x,
            y: end.y,
        }
    };
    let (ax, ay) = outward(a);
    let (bx, by) = outward(b);
    let leaves = (corner.x - start.x) * ax + (corner.y - start.y) * ay > 0.0;
    let enters = (corner.x - end.x) * bx + (corner.y - end.y) * by > 0.0;
    (leaves && enters).then(|| vec![start, corner, end])
}

/// The points an arrow passes through (`edgePoints` in edges.tsx).
fn edge_points(edge: &Value, from: Rect, to: Rect) -> Vec<Point> {
    let (fs, ts) = facing(from, to);
    let from_side = edge["fromSide"].as_str();
    let a = from_side.unwrap_or(fs);
    let start = anchor(from, a);
    if from_side.is_some() && edge["toSide"].as_str().is_none() {
        let across = if horizontal(a) {
            if start.y < to.y + to.h / 2.0 {
                "top"
            } else {
                "bottom"
            }
        } else if start.x < to.x + to.w / 2.0 {
            "left"
        } else {
            "right"
        };
        if let Some(bent) = bend(start, a, anchor(to, across), across) {
            return bent;
        }
    }
    let b = edge["toSide"].as_str().unwrap_or(ts);
    let end = anchor(to, b);
    bend(start, a, end, b).unwrap_or_else(|| vec![start, end])
}

fn arrow_head(tip: Point, from: Point, attrs: &str) -> String {
    let (dx, dy) = (tip.x - from.x, tip.y - from.y);
    let length = dx.hypot(dy);
    if length == 0.0 {
        return String::new();
    }
    let (ux, uy) = (dx / length, dy / length);
    let (bx, by) = (tip.x - ux * ARROW_LENGTH, tip.y - uy * ARROW_LENGTH);
    format!(
        "<polygon class=\"pc-arrow\" points=\"{},{} {},{} {},{}\"{attrs}/>",
        num(tip.x),
        num(tip.y),
        num(bx - uy * ARROW_HALF),
        num(by + ux * ARROW_HALF),
        num(bx + uy * ARROW_HALF),
        num(by - ux * ARROW_HALF)
    )
}

/// A free arrow's point end as a card of no size, so it routes as a card.
fn point_end(edge: &Value, key: &str) -> Option<Rect> {
    let (x, y) = (edge[key][0].as_f64()?, edge[key][1].as_f64()?);
    Some(Rect {
        x,
        y,
        w: 0.0,
        h: 0.0,
    })
}

fn edge(edge: &Value, nodes: &[Value]) -> String {
    let find = |card: &str, point: &str| {
        let Some(id) = edge[card].as_str() else {
            return point_end(edge, point);
        };
        nodes
            .iter()
            .find(|n| n["id"].as_str() == Some(id))
            .map(rect)
    };
    let (Some(from), Some(to)) = (find("fromNode", "from"), find("toNode", "to")) else {
        return String::new();
    };
    let p = edge_points(edge, from, to);
    let color = edge["color"].as_str();
    let line: Vec<String> = p
        .iter()
        .map(|q| format!("{},{}", num(q.x), num(q.y)))
        .collect();
    let mut out = format!(
        "<g class=\"pc-edge\"{}><polyline points=\"{}\"{}/>",
        colour(color, &[]),
        line.join(" "),
        hex(color, &["stroke"])
    );
    let head = hex(color, &["fill"]);
    if edge["toEnd"].as_str() != Some("none") {
        out.push_str(&arrow_head(p[p.len() - 1], p[p.len() - 2], &head));
    }
    if edge["fromEnd"].as_str() == Some("arrow") {
        out.push_str(&arrow_head(p[0], p[1], &head));
    }
    if let Some(label) = edge["label"].as_str() {
        let at = if p.len() == 3 {
            p[1]
        } else {
            Point {
                x: (p[0].x + p[1].x) / 2.0,
                y: (p[0].y + p[1].y) / 2.0,
            }
        };
        out.push_str(&format!(
            "<text x=\"{}\" y=\"{}\">{}</text>",
            num(at.x),
            num(at.y),
            esc(label)
        ));
    }
    out + "</g>"
}

fn points(stroke: &Value) -> Vec<Point> {
    stroke["points"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            Some(Point {
                x: p.get(0)?.as_f64()?,
                y: p.get(1)?.as_f64()?,
            })
        })
        .collect()
}

fn ink(stroke: &Value) -> String {
    let p = points(stroke);
    let Some(first) = p.first() else {
        return String::new();
    };
    let mut d = format!("M{} {}", num(first.x), num(first.y));
    if p.len() == 1 {
        // A dot: a round cap needs a line to draw on.
        d.push_str(" l0.01 0");
    }
    for q in &p[1..] {
        d.push_str(&format!(" L{} {}", num(q.x), num(q.y)));
    }
    format!(
        "<path class=\"pc-ink\" d=\"{d}\" stroke-width=\"{}\"{}/>",
        num(f(stroke, "size")),
        colour(stroke["color"].as_str(), &["stroke"])
    )
}

/// The area the canvas covers, with room around it.
fn bounds(nodes: &[Value], strokes: &[Value], arrows: &[Value]) -> Option<Rect> {
    let mut boxes: Vec<Rect> = nodes.iter().map(rect).collect();
    for arrow in arrows {
        boxes.extend(
            ["from", "to"]
                .iter()
                .filter_map(|key| point_end(arrow, key)),
        );
    }
    for stroke in strokes {
        let half = f(stroke, "size") / 2.0;
        boxes.extend(points(stroke).into_iter().map(|p| Rect {
            x: p.x - half,
            y: p.y - half,
            w: half * 2.0,
            h: half * 2.0,
        }));
    }
    let first = boxes.first()?;
    let (mut x0, mut y0, mut x1, mut y1) = (first.x, first.y, first.x + first.w, first.y + first.h);
    for b in &boxes {
        x0 = x0.min(b.x);
        y0 = y0.min(b.y);
        x1 = x1.max(b.x + b.w);
        y1 = y1.max(b.y + b.h);
    }
    Some(Rect {
        x: x0 - PAD,
        y: y0 - PAD - LABEL_ROOM,
        w: x1 - x0 + PAD * 2.0,
        h: y1 - y0 + PAD * 2.0 + LABEL_ROOM,
    })
}

/// The canvas a publication's view holds, as an `<svg>` labelled by the
/// element with id `labelled_by`.
pub(super) fn svg(canvas: &Value, labelled_by: &str) -> String {
    let list = |key: &str| canvas[key].as_array().cloned().unwrap_or_default();
    let (nodes, strokes, arrows) = (
        list("nodes"),
        list("x_aquamarine_ink"),
        list("x_aquamarine_arrows"),
    );
    let mut edges = list("edges");
    edges.extend(arrows.iter().cloned());
    let Some(b) = bounds(&nodes, &strokes, &arrows) else {
        return "<p class=\"published-canvas-empty\">This canvas is empty.</p>".into();
    };
    let mut out = format!(
        "<svg class=\"published-canvas-svg\" viewBox=\"{} {} {} {}\" \
         preserveAspectRatio=\"xMidYMid meet\" role=\"group\" aria-labelledby=\"{}\" \
         tabindex=\"0\" data-canvas>",
        num(b.x),
        num(b.y),
        num(b.w),
        num(b.h),
        esc(labelled_by)
    );
    for node in &nodes {
        out.push_str(&card(node));
    }
    for e in &edges {
        out.push_str(&edge(e, &nodes));
    }
    for stroke in &strokes {
        out.push_str(&ink(stroke));
    }
    out + "</svg>"
}

/// A text card's single line breaks made hard ones, as Obsidian draws a
/// canvas card; code fences are left as they are.
fn with_line_breaks(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out = String::with_capacity(text.len() + lines.len() * 2);
    let mut in_code = false;
    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        let fence = trimmed.starts_with("```") || trimmed.starts_with("~~~");
        if fence {
            in_code = !in_code;
        }
        out.push_str(line);
        if let Some(next) = lines.get(i + 1) {
            if !fence && !in_code && !line.trim().is_empty() && !next.trim().is_empty() {
                out.push_str("  ");
            }
            out.push('\n');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_a_text_cards_single_line_breaks_but_not_in_code() {
        let canvas = json!({
            "nodes": [{ "id": "a", "type": "text", "text": "a\nb\n\n```\nx\ny\n```", "x": 0, "y": 0, "width": 200, "height": 100 }],
        });
        let svg = svg(&canvas, "title");
        assert!(svg.contains("<p>a<br />\nb</p>"), "{svg}");
        assert!(svg.contains("x\ny\n</code>"), "{svg}");
    }

    #[test]
    fn draws_cards_arrows_shapes_and_ink_in_svg_with_escaped_text() {
        let canvas = json!({
            "nodes": [
                { "id": "a", "type": "text", "text": "**Plan** <script>", "x": 0, "y": 0, "width": 200, "height": 100, "color": "4" },
                { "id": "b", "type": "text", "text": "Decide", "shape": "diamond", "x": 400, "y": 0, "width": 120, "height": 120, "color": "#1a9e8f" },
                { "id": "n", "type": "file", "note": "Budget", "href": "/p/budget", "x": 0, "y": 300, "width": 200, "height": 80 },
                { "id": "p", "type": "file", "note": "Diary", "x": 300, "y": 300, "width": 200, "height": 80 },
                { "id": "g", "type": "group", "label": "Week & more", "x": -20, "y": -20, "width": 600, "height": 200 }
            ],
            "edges": [ { "id": "e", "fromNode": "a", "toNode": "b", "label": "then" } ],
            "x_aquamarine_ink": [ { "points": [[10, 500], [60, 520]], "size": 4, "color": "1" } ]
        });
        let svg = svg(&canvas, "title");
        // Bounds: x -20 to 580 and y -20 to 522 (the ink's round end),
        // padded, with room above for the group's label.
        assert!(svg.contains("viewBox=\"-52 -76 664 630\""), "{svg}");
        assert!(
            svg.contains("<strong>Plan</strong> &lt;script&gt;"),
            "{svg}"
        );
        assert!(svg.contains("class=\"pc-tint\" x=\"0\" y=\"0\" width=\"200\" height=\"100\" rx=\"6\" data-color=\"4\""), "{svg}");
        assert!(
            svg.contains("<polygon class=\"pc-tint\" points=\"460,0 520,60 460,120 400,60\" fill=\"#1a9e8f\" stroke=\"#1a9e8f\"/>"),
            "{svg}"
        );
        // A note card links only to a published note.
        assert!(svg.contains("<a href=\"/p/budget\">Budget</a>"), "{svg}");
        assert!(
            svg.contains("<span>Diary</span>") && !svg.contains("href=\"/p/diary"),
            "{svg}"
        );
        assert!(svg.contains("Week &amp; more"), "{svg}");
        // The arrow runs from a's right side to the diamond's left, with a
        // head at the diamond.
        assert!(
            svg.contains("<polyline points=\"200,50 400,60\"/>"),
            "{svg}"
        );
        assert!(svg.contains("class=\"pc-arrow\" points=\"400,60"), "{svg}");
        assert!(svg.contains(">then</text>"), "{svg}");
        assert!(
            svg.contains(
                "<path class=\"pc-ink\" d=\"M10 500 L60 520\" stroke-width=\"4\" data-color=\"1\"/>"
            ),
            "{svg}"
        );
    }

    #[test]
    fn draws_a_free_arrow_to_its_point_and_frames_the_point() {
        let canvas = json!({
            "nodes": [{ "id": "a", "type": "text", "text": "", "x": 0, "y": 0, "width": 100, "height": 100 }],
            "edges": [],
            "x_aquamarine_arrows": [{ "id": "f", "fromNode": "a", "fromSide": "right", "to": [400.0, 50.0] }]
        });
        let svg = svg(&canvas, "title");
        assert!(
            svg.contains("<polyline points=\"100,50 400,50\"/>"),
            "{svg}"
        );
        // x 0 to 400, padded, so the point is inside the frame.
        assert!(svg.contains("viewBox=\"-32 -56 464 188\""), "{svg}");
    }
}
