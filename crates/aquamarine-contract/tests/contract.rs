//! Runs every contract case against `CONTRACT_BASE_URL`, or the cases whose
//! name contains the first argument:
//!
//!   cargo test -p aquamarine-contract --test contract -- projects/
//!
//! `CONTRACT_SHARD=2/3` runs the second of three parts of those cases, each
//! part against its own server and database.
//!
//! Without `CONTRACT_BASE_URL` it runs nothing and succeeds, so the suite
//! does not need a server in a plain `cargo test`.
mod cases;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::ExitCode;

use aquamarine_contract::Env;

/// `CONTRACT_SHARD` as the shard's number, from 1, and how many there are.
fn shard() -> Result<(usize, usize), String> {
    let Some(value) = std::env::var_os("CONTRACT_SHARD") else {
        return Ok((1, 1));
    };
    value
        .to_str()
        .and_then(|v| v.split_once('/'))
        .and_then(|(shard, of)| Some((shard.parse::<usize>().ok()?, of.parse::<usize>().ok()?)))
        .filter(|(shard, of)| (1..=*of).contains(shard))
        .ok_or_else(|| format!("CONTRACT_SHARD must look like 2/3, not {value:?}"))
}

fn main() -> ExitCode {
    let filter = std::env::args().skip(1).find(|a| !a.starts_with('-'));
    let env = match Env::from_env() {
        Ok(Some(env)) => env,
        Ok(None) => {
            eprintln!("contract: CONTRACT_BASE_URL is not set, skipping");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("contract: {e}");
            return ExitCode::FAILURE;
        }
    };
    let (shard, shards) = match shard() {
        Ok(shard) => shard,
        Err(e) => {
            eprintln!("contract: {e}");
            return ExitCode::FAILURE;
        }
    };
    let selected: Vec<_> = cases::all()
        .into_iter()
        .filter(|c| filter.as_deref().is_none_or(|f| c.name.contains(f)))
        .collect();
    let cases: Vec<_> = selected.iter().skip(shard - 1).step_by(shards).collect();
    if shards > 1 {
        println!(
            "shard {shard} of {shards}: {} of {} contract cases\n",
            cases.len(),
            selected.len(),
        );
    }
    let mut failed = Vec::new();
    for case in &cases {
        let outcome = catch_unwind(AssertUnwindSafe(|| (case.run)(&env)))
            .unwrap_or_else(|_| Err("panicked".to_string()));
        match outcome {
            Ok(()) => println!("ok   {}", case.name),
            Err(e) => {
                println!("FAIL {}: {e}", case.name);
                failed.push(case.name);
            }
        }
    }
    println!(
        "\n{} of {} contract cases passed",
        cases.len() - failed.len(),
        cases.len(),
    );
    if failed.is_empty() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
