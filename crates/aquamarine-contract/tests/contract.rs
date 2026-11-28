//! Runs every contract case against `CONTRACT_BASE_URL`, or the cases whose
//! name contains the first argument:
//!
//!   cargo test -p aquamarine-contract --test contract -- projects/
//!
//! Without `CONTRACT_BASE_URL` it runs nothing and succeeds, so the suite
//! does not need a server in a plain `cargo test`.
mod cases;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::ExitCode;

use aquamarine_contract::Env;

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
    let cases: Vec<_> = cases::all()
        .into_iter()
        .filter(|c| filter.as_deref().is_none_or(|f| c.name.contains(f)))
        .collect();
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
