//! Tries the agent scenarios against a real model, which costs money, so
//! only a person starts it. `docs/agent-scenarios.md` says how.
use std::fs::{self, File};
use std::process::ExitCode;

use aquamarine_contract::Env;
use aquamarine_contract::scenarios::live::{self, Model};
use aquamarine_contract::scenarios::load;
use aquamarine_contract::scenarios::report::{Budget, Report};

const USAGE: &str = "usage: scenarios --limit RUNS [--times N] [--save FILE] [--compare FILE] \
    [NAME]\n  --limit    the most model runs to start, over all scenarios\n  --times    how \
    often to try each scenario (3)\n  --save     write the report to a new file, after each try\n  --compare  \
    show what got better and worse since a saved report\n  NAME       only scenarios whose name \
    contains it";

struct Args {
    limit: usize,
    times: usize,
    save: Option<String>,
    compare: Option<String>,
    filter: String,
}

impl Args {
    fn parse(mut sent: impl Iterator<Item = String>) -> Result<Self, String> {
        let (mut limit, mut times, mut save, mut compare, mut filter) = (None, 3, None, None, None);
        while let Some(arg) = sent.next() {
            let mut value = || sent.next().ok_or_else(|| format!("{arg} needs a value"));
            let count = |text: String| {
                text.parse::<usize>()
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or_else(|| format!("{text:?} is not a number above 0"))
            };
            match arg.as_str() {
                "--limit" => limit = Some(count(value()?)?),
                "--times" => times = count(value()?)?,
                "--save" => save = Some(value()?),
                "--compare" => compare = Some(value()?),
                name if !name.starts_with('-') && filter.is_none() => filter = Some(arg),
                _ => return Err(format!("unknown argument {arg}")),
            }
        }
        Ok(Self {
            limit: limit.ok_or("--limit is needed")?,
            times,
            save,
            compare,
            filter: filter.unwrap_or_default(),
        })
    }
}

fn run() -> Result<(), String> {
    let args = Args::parse(std::env::args().skip(1)).map_err(|e| format!("{e}\n{USAGE}"))?;
    let model = Model::from_vars(|name| std::env::var(name).ok())?;
    let scenarios = load(&args.filter)?;
    if scenarios.is_empty() {
        return Err(format!("no scenario's name contains {:?}", args.filter));
    }
    let earlier = args
        .compare
        .map(|path| {
            fs::read_to_string(&path)
                .map_err(|e| e.to_string())
                .and_then(|text| Report::parse(&text))
                .map_err(|e| format!("{path}: {e}"))
        })
        .transpose()?;
    let env = Env::from_env()?.ok_or("CONTRACT_BASE_URL is not set")?;
    env.call_raw("GET", "/up")?.status(200)?;
    // Made before the runs, so that a path that can't be written costs
    // nothing, and removed again, so that a runner stopped before its first
    // result leaves no file.
    if let Some(path) = &args.save {
        File::create_new(path)
            .and_then(|_| fs::remove_file(path))
            .map_err(|e| format!("{path}: {e}"))?;
    }

    let mut saved = Ok(());
    let mut budget = Budget::new(args.limit);
    let report = live::run_all(
        &env,
        &scenarios,
        &model,
        args.times,
        &mut budget,
        &mut |line| println!("{line}"),
        &mut |report| {
            if let Some(path) = &args.save {
                saved = save(path, report).map_err(|e| format!("{path}: {e}"));
            }
            saved.is_ok()
        },
    );
    println!("\n{}", report.table());
    if let Some(earlier) = earlier {
        println!("{}", report.compared(&earlier));
    }
    match (saved, report.left) {
        (saved, None) => saved,
        (Ok(()), Some(left)) => Err(left),
        (Err(error), Some(left)) => Err(format!("{error}\n{left}")),
    }
}

/// Replaces the file in one step, so that a runner stopped while it writes
/// keeps the earlier results.
fn save(path: &str, report: &Report) -> std::io::Result<()> {
    let part = format!("{path}.part");
    fs::write(&part, format!("{:#}\n", report.json()))?;
    fs::rename(&part, path)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("scenarios: {error}");
            ExitCode::FAILURE
        }
    }
}
