//! Command line for the kit's headless render harness.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use aquamarine_kit::theme::{self, Preferences, SchemePreference};
use aquamarine_kit_gallery::compare::{self, Tolerance};
use aquamarine_kit_gallery::render::{self, State, Viewport};

const USAGE: &str = "\
usage:
  kit-render list
  kit-render render <name> --out <file.png> [--state <state>] [--size <size>] [--scale <factor>]
                    [--theme <stock theme id or file.json>] [--scheme light|dark] [--direction ltr|rtl]
  kit-render themes
  kit-render gallery <out-dir> [--size <size>[,<size>...]] [--scale <factor>]
                     [--theme <stock theme id or file.json>] [--scheme light|dark] [--direction ltr|rtl]
  kit-render compare <actual.png> <reference.png> [--diff <file.png>] [--channel <0-255>] [--pixels <count>]

states: default hover focus pressed disabled loading error
sizes:  phone tablet desktop small-tile large-tile";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(code) => code,
        Err(message) => {
            eprintln!("kit-render: {message}\n\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

type Flags<'a> = Vec<(&'a str, &'a str)>;

/// Splits `args` into positional arguments and `--flag value` pairs.
fn split(args: &[String]) -> Result<(Vec<&str>, Flags<'_>), String> {
    let mut positional = Vec::new();
    let mut flags = Vec::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if let Some(flag) = arg.strip_prefix("--") {
            let value = iter.next().ok_or(format!("--{flag} needs a value"))?;
            flags.push((flag, value.as_str()));
        } else {
            positional.push(arg.as_str());
        }
    }
    Ok((positional, flags))
}

fn flag<'a>(flags: &[(&str, &'a str)], name: &str) -> Option<&'a str> {
    flags
        .iter()
        .rev()
        .find(|(f, _)| *f == name)
        .map(|(_, v)| *v)
}

fn parsed<T: std::str::FromStr>(
    flags: &[(&str, &str)],
    name: &str,
    default: T,
) -> Result<T, String> {
    flag(flags, name).map_or(Ok(default), |v| {
        v.parse().map_err(|_| format!("bad --{name} {v:?}"))
    })
}

/// The theme `--theme` names, in the scheme `--scheme` asks for or else the
/// theme's own scheme (light for `system`), with default preferences.
fn look(theme: Option<&str>, scheme: Option<&str>) -> Result<theme::ResolvedTheme, String> {
    let file = match theme {
        None => theme::default_theme(),
        Some(t) if t.ends_with(".json") => theme::load(Path::new(t)).map_err(|e| e.to_string())?,
        Some(t) => theme::preset(t)
            .ok_or(format!("no stock theme {t:?}; see `kit-render themes`"))?
            .map_err(|e| e.to_string())?,
    };
    let mut prefs = Preferences::default().with_theme(&file);
    match scheme {
        None => {}
        Some("light") => prefs.scheme = SchemePreference::Light,
        Some("dark") => prefs.scheme = SchemePreference::Dark,
        Some(s) => return Err(format!("bad --scheme {s:?}")),
    }
    Ok(theme::resolve(&file, &prefs, false))
}

fn run(args: &[String]) -> Result<ExitCode, String> {
    let (positional, flags) = split(args)?;
    let known: &[&str] = match positional.first() {
        Some(&"render") => &[
            "out",
            "state",
            "size",
            "scale",
            "theme",
            "scheme",
            "direction",
        ],
        Some(&"gallery") => &["size", "scale", "theme", "scheme", "direction"],
        Some(&"compare") => &["diff", "channel", "pixels"],
        _ => &[],
    };
    if let Some((unknown, _)) = flags.iter().find(|(f, _)| !known.contains(f)) {
        return Err(format!("unknown option --{unknown}"));
    }
    let scale: f32 = parsed(&flags, "scale", 1.0)?;
    if !(scale.is_finite() && scale > 0.0) {
        return Err(format!("bad --scale {scale}"));
    }
    let right_to_left = match flag(&flags, "direction") {
        None | Some("ltr") => false,
        Some("rtl") => true,
        Some(d) => return Err(format!("bad --direction {d:?}")),
    };

    match positional.as_slice() {
        ["list"] => {
            for entry in render::CATALOG {
                println!("{}", entry.name);
            }
        }
        ["themes"] => {
            for id in theme::preset_ids() {
                println!("{id}");
            }
        }
        ["render", name] => {
            let out = flag(&flags, "out").ok_or("render needs --out")?;
            let state = flag(&flags, "state").map_or(Some(State::Default), State::from_name);
            let state = state.ok_or("unknown --state")?;
            let viewport = flag(&flags, "size").map_or(Some(render::DESKTOP), Viewport::from_name);
            let viewport = viewport.ok_or("unknown --size")?;
            let look = look(flag(&flags, "theme"), flag(&flags, "scheme"))?;
            let shot = render::Shot {
                state,
                viewport,
                scale,
                right_to_left,
            };
            let image = render::render_shot(name, shot, &look).map_err(|e| e.to_string())?;
            compare::save_png(&image, &PathBuf::from(out)).map_err(|e| e.to_string())?;
            println!("{out}");
        }
        ["gallery", out_dir] => {
            let viewports = match flag(&flags, "size") {
                None => render::VIEWPORTS.to_vec(),
                Some(list) => list
                    .split(',')
                    .map(|s| Viewport::from_name(s).ok_or(format!("unknown --size {s:?}")))
                    .collect::<Result<_, _>>()?,
            };
            let look = look(flag(&flags, "theme"), flag(&flags, "scheme"))?;
            let written = render::gallery(
                &PathBuf::from(out_dir),
                &viewports,
                scale,
                right_to_left,
                &look,
            )
            .map_err(|e| e.to_string())?;
            println!("wrote {} images to {out_dir}", written.len());
        }
        ["compare", actual, reference] => {
            let tolerance = Tolerance {
                channel: parsed(&flags, "channel", Tolerance::default().channel)?,
                pixels: parsed(&flags, "pixels", Tolerance::default().pixels)?,
            };
            let actual = compare::load_png(&PathBuf::from(actual)).map_err(|e| e.to_string())?;
            let reference =
                compare::load_png(&PathBuf::from(reference)).map_err(|e| e.to_string())?;
            let result = compare::compare(&actual, &reference, tolerance);
            if result.passed() {
                println!("match ({} pixels differ)", result.differing_pixels);
                return Ok(ExitCode::SUCCESS);
            }
            let size = if result.size_matches {
                ""
            } else {
                ", sizes differ"
            };
            println!("mismatch: {} pixels differ{size}", result.differing_pixels);
            if let Some(diff) = flag(&flags, "diff") {
                compare::save_png(&result.diff, &PathBuf::from(diff)).map_err(|e| e.to_string())?;
                println!("diff: {diff}");
            }
            return Ok(ExitCode::FAILURE);
        }
        _ => return Err("unknown command".to_string()),
    }
    Ok(ExitCode::SUCCESS)
}
