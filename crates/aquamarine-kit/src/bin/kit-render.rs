//! Command line for the kit's headless render harness.

use std::path::PathBuf;
use std::process::ExitCode;

use aquamarine_kit::compare::{self, Tolerance};
use aquamarine_kit::render::{self, State, Viewport};

const USAGE: &str = "\
usage:
  kit-render list
  kit-render render <name> --out <file.png> [--state <state>] [--size <size>] [--scale <factor>]
  kit-render gallery <out-dir> [--scale <factor>]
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

fn run(args: &[String]) -> Result<ExitCode, String> {
    let (positional, flags) = split(args)?;
    let known: &[&str] = match positional.first() {
        Some(&"render") => &["out", "state", "size", "scale"],
        Some(&"gallery") => &["scale"],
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

    match positional.as_slice() {
        ["list"] => {
            for entry in render::CATALOG {
                println!("{}", entry.name);
            }
        }
        ["render", name] => {
            let out = flag(&flags, "out").ok_or("render needs --out")?;
            let state = flag(&flags, "state").map_or(Some(State::Default), State::from_name);
            let state = state.ok_or("unknown --state")?;
            let viewport = flag(&flags, "size").map_or(Some(render::DESKTOP), Viewport::from_name);
            let viewport = viewport.ok_or("unknown --size")?;
            let image = render::render(name, state, viewport, scale).map_err(|e| e.to_string())?;
            compare::save_png(&image, &PathBuf::from(out)).map_err(|e| e.to_string())?;
            println!("{out}");
        }
        ["gallery", out_dir] => {
            let written =
                render::gallery(&PathBuf::from(out_dir), scale).map_err(|e| e.to_string())?;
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
