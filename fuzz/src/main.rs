use std::io::Read;
mod cases;
mod triage;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    match a[1].as_str() {
        "speed" => speed(),
        "gen" => cases::run(a[2].parse().unwrap(), a[3].parse().unwrap(), a.get(4).is_some()),
        "try" => {
            let mut s = String::new();
            std::io::stdin().read_to_string(&mut s).unwrap();
            for line in s.lines().filter(|l| !l.is_empty()) {
                let v: serde_json::Value = serde_json::from_str(line).unwrap();
                let (o, n) = (v[0].as_str().unwrap(), v[1].as_str().unwrap());
                println!("TEXT {n:?}");
                let b = base::markdown::without_new_images(n, &base::markdown::KnownImages::of(&[o]), |_| false);
                let w = new::markdown::without_new_images(n, &new::markdown::KnownImages::of(&[o]), |_| false);
                println!("  base {}", if b == n { "same".into() } else { format!("{b:?}") });
                println!("  new  {}", if w == n { "same".into() } else { format!("{w:?}") });
            }
        }
        "linear" => {
            let time = |s: &str| {
                let t = std::time::Instant::now();
                let k = new::markdown::KnownImages::of(&[s]);
                new::markdown::without_new_images(&format!("a {s}"), &k, |_| false);
                new::markdown::without_new_images(s, &new::markdown::KnownImages::default(), |_| false);
                t.elapsed().as_millis()
            };
            for u in ["](", "]:", "[a]:", "[a]: ", "![", "![a", "![a]", "]", "<img ", "<a b=\"", "<a:b ", "<a:b=\"", "<a>", "<b c=\"d\">", "`a` ", "`a` <b c=d> ", "[a](<b c>) ", "![a [b]](c) ", "<!--", "%%", "x\n```\n<img a>\n```\n", "<textarea>"] {
                let t: Vec<u128> = [25_000, 50_000, 100_000].iter().map(|n| time(&u.repeat(n / u.len()))).collect();
                println!("{u:?} 25/50/100 kB: {t:?} ms");
            }
            let unit = "Some text with a [link](https://example.com/a/b) and [Doc](<files/My doc.pdf>) and <span class=\"x\">tags</span> here.\n\n- item [[Note]] <b>x</b>\n\n```\na\n```\n\n";
            println!("mixed 0.5/1/2/4 MB: {:?} ms", [500_000, 1_000_000, 2_000_000, 4_000_000].map(|n| time(&unit.repeat(n / unit.len()))));
            let nested = |n: usize| format!("{}a{}", "![".repeat(n), "]".repeat(n));
            println!("nested {:?}", [2000, 4000, 8000].map(|n| time(&nested(n))));
        }
        "titles" => cases::titles(a[2].parse().unwrap(), a[3].parse().unwrap()),
        "twin" => {
            for line in std::io::stdin().lines() {
                let line = line.unwrap();
                let v: serde_json::Value = serde_json::from_str(&line).unwrap();
                if v["bad"].is_null() { continue; }
                let bad: Vec<String> = v["bad"].as_array().unwrap().iter().map(|b| b[1].as_str().unwrap().to_string()).collect();
                let stored = v["stored"].as_str().unwrap();
                let t = triage::twin(v["new"].as_str().unwrap(), stored, &bad);
                let t = base::markdown::without_new_images(&t, &base::markdown::KnownImages::of(&[stored]), |_| false);
                let page = |t: &str| new::markdown::render_html(&new::markdown::publish::snapshot(t), &Default::default());
                let plain = |t: &str| { let mut o = comrak::Options::default(); o.render.r#unsafe = true; comrak::markdown_to_html(t, &o) };
                println!("{}", serde_json::json!([stored, t, v["new"], page(stored), page(&t), "", plain(stored), plain(&t), "", bad]));
            }
        }
        _ => panic!(),
    }
}
fn speed() {
    let units: Vec<(&str, String)> = vec![
        ("mixed", "Some text with a [link](https://example.com/a/b) and [Doc](<files/My doc.pdf>) and <span class=\"x\">tags</span> here.\n\n- item [[Note]] <b>x</b>\n- other ![p](https://pics.example/p.png)\n\n<details open>\n<summary>More</summary>\n\ntext `code` and [r][ref]\n\n</details>\n\n".into()),
        ("one block", "Some [link](https://example.com/a/b) and [Doc](<files/My doc.pdf>) <span class=\"x\">t</span>\n".into()),
        ("fences", "Some [link](https://example.com/a/b) text\n\n```html\n<img src=\"a.png\">\n```\n\n".into()),
        ("bad fences", "<?x\n\nSome [link](https://example.com/a/b) text\n\n```html\n<img src=\"a.png\">\n```\n\n".into()),
        ("fences under text", "Some [link](https://example.com/a/b) text\n```html\n<img src=\"a.png\">\n```\n\n".into()),
        ("defs", "See [a][x] <i class=\"a\">\n\n[x]: https://example.com/a\n\n".into()),
        ("images", "![a `b`](https://pics.example/p.png) and [l](https://e.example) <span id=\"a\">\n\n".into()),
        ("html blocks", "<div class=\"a\">\n<p style=\"color:red\">t</p>\n</div>\n\n".into()),
    ];
    for (name, u) in units {
        let mut stored = u.repeat(950_000 / u.len());
        // distinct lines
        let mut n = 0;
        stored = stored.split_inclusive('\n').map(|l| { n += 1; if l.starts_with("Some") { l.replacen("Some", &format!("Some{n}"), 1) } else { l.to_string() } }).collect();
        let mid = stored[..stored.len() / 2].rfind("Some").unwrap_or_else(|| stored[..stored.len() / 2].rfind("\n\n").unwrap() + 2);
        let mut text = stored.clone();
        text.insert_str(mid, "Edited ");
        // The best of five, as the machine has other work.
        let best = |f: &dyn Fn()| (0..5).map(|_| { let t = std::time::Instant::now(); f(); t.elapsed().as_millis() }).min().unwrap();
        let b = best(&|| { base::markdown::without_new_images(&text, &base::markdown::KnownImages::of(&[&stored]), |_| false); });
        let n = best(&|| { new::markdown::without_new_images(&text, &new::markdown::KnownImages::of(&[&stored]), |_| false); });
        let half = text.len() / 2; let half = (half..).find(|&i| text.is_char_boundary(i)).unwrap();
        let h = best(&|| { new::markdown::without_new_images(&text[..half], &new::markdown::KnownImages::of(&[&stored[..half - 7]]), |_| false); });
        println!("{name:20} start commit {b} ms, branch {n} ms, half the note {h} ms");
    }
}
