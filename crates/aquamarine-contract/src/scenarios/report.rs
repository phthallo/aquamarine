//! What a set of tries came to: the limit on runs, the table, the saved
//! file and the comparison of two of them.
use std::collections::BTreeMap;
use std::fmt::Write;

use serde_json::{Value, json};

use super::live::Try;

/// The most runs that may be started.
pub struct Budget {
    pub limit: usize,
    pub used: usize,
}

impl Budget {
    pub fn new(limit: usize) -> Self {
        Self { limit, used: 0 }
    }

    /// Takes `runs` of what is left, or nothing when there are fewer.
    pub fn take(&mut self, runs: usize) -> bool {
        let fits = runs <= self.limit - self.used;
        if fits {
            self.used += runs;
        }
        fits
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Row {
    /// Tries that ended with an answer to check.
    pub tries: u64,
    pub passed: u64,
    /// Tries that a failure outside the model's behaviour ended, such as a
    /// provider that refused the key. They count neither way.
    pub errors: u64,
    /// Over all `tries`.
    pub steps: u64,
    pub tokens: u64,
    /// How many tries failed each check.
    pub failed: BTreeMap<String, u64>,
    /// In how many tries each rule of the member's was followed.
    pub rules: BTreeMap<String, u64>,
    /// The hash of the scenario's file.
    pub file: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub rows: BTreeMap<String, Row>,
    pub runs: usize,
    /// Why it ended before every try was made.
    pub stopped: Option<String>,
    /// What of the model could not be removed from the test database.
    pub left: Option<String>,
}

impl Report {
    /// A row for each scenario's name and the hash of its file.
    pub fn new<'a>(scenarios: impl Iterator<Item = (&'a str, &'a str)>) -> Self {
        let row = |file: &str| Row {
            file: file.into(),
            ..Row::default()
        };
        Self {
            rows: scenarios
                .map(|(name, file)| (name.into(), row(file)))
                .collect(),
            ..Self::default()
        }
    }

    pub fn add(&mut self, name: &str, outcome: &Result<Try, String>) {
        let row = self.rows.entry(name.into()).or_default();
        let Ok(done) = outcome else {
            row.errors += 1;
            return;
        };
        row.tries += 1;
        row.passed += u64::from(done.failed.is_empty());
        row.steps += done.steps as u64;
        row.tokens += done.tokens.max(0).unsigned_abs();
        for failed in &done.failed {
            *row.failed.entry(failed.check.clone()).or_default() += 1;
        }
        for (rule, followed) in &done.rules {
            *row.rules.entry(rule.clone()).or_default() += u64::from(*followed);
        }
    }

    pub fn table(&self) -> String {
        let width = self.rows.keys().map(|name| name.len()).max().unwrap_or(0);
        let mut out = format!(
            "{:width$}  {:>6}  {:>6}  {:>5}  {:>7}  failed checks\n",
            "scenario", "passes", "errors", "steps", "tokens"
        );
        for (name, row) in &self.rows {
            let mut failed = row
                .failed
                .iter()
                .map(|(check, times)| format!("{times}x {check}"));
            let _ = writeln!(
                out,
                "{name:width$}  {:>6}  {:>6}  {:>5}  {:>7}  {}",
                format!("{}/{}", row.passed, row.tries),
                row.errors,
                mean(row.steps, row.tries),
                mean(row.tokens, row.tries),
                failed.next().unwrap_or_default()
            );
            for check in failed {
                let _ = writeln!(out, "{:indent$}{check}", "", indent = width + 34);
            }
        }
        for (name, row) in &self.rows {
            for (rule, followed) in &row.rules {
                let _ = writeln!(
                    out,
                    "rule followed {followed}/{}  {name}: {rule}",
                    row.tries
                );
            }
        }
        let _ = writeln!(
            out,
            "{} runs. Steps and tokens are the mean of a scenario's tries.",
            self.runs
        );
        if let Some(stopped) = &self.stopped {
            let _ = writeln!(out, "{stopped}");
        }
        out
    }

    /// The saved file. It names no model, address or key, and quotes nothing
    /// a model wrote.
    pub fn json(&self) -> Value {
        let rows: BTreeMap<&str, Value> = self
            .rows
            .iter()
            .map(|(name, row)| {
                let row = json!({ "tries": row.tries, "passed": row.passed, "errors": row.errors,
                    "steps": row.steps, "tokens": row.tokens, "failed": row.failed, "rules": row.rules, "file": row.file });
                (name.as_str(), row)
            })
            .collect();
        json!({ "runs": self.runs, "scenarios": rows })
    }

    pub fn parse(text: &str) -> Result<Self, String> {
        let saved: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        let count = |of: &Value, key: &str| {
            of[key]
                .as_u64()
                .ok_or_else(|| format!("no count of {key:?}"))
        };
        let mut report = Self {
            runs: count(&saved, "runs")? as usize,
            ..Self::default()
        };
        for (name, row) in saved["scenarios"].as_object().ok_or("no scenarios")? {
            let failed = row["failed"].as_object().ok_or("no failed checks")?;
            // A report from before rules were counted has none.
            let rules = row["rules"].as_object().into_iter().flatten();
            let row = Row {
                tries: count(row, "tries")?,
                passed: count(row, "passed")?,
                errors: count(row, "errors")?,
                steps: count(row, "steps")?,
                tokens: count(row, "tokens")?,
                failed: failed
                    .keys()
                    .map(|check| Ok((check.clone(), count(&row["failed"], check)?)))
                    .collect::<Result<_, String>>()?,
                rules: rules
                    .map(|(rule, _)| Ok((rule.clone(), count(&row["rules"], rule)?)))
                    .collect::<Result<_, String>>()?,
                file: row["file"].as_str().ok_or("no hash of a file")?.into(),
            };
            report.rows.insert(name.clone(), row);
        }
        Ok(report)
    }

    /// What got better and worse since `earlier`, by the share of tries that
    /// passed, worst news first.
    pub fn compared(&self, earlier: &Self) -> String {
        let mut lines: Vec<(u8, String)> = Vec::new();
        for (name, now) in &self.rows {
            let Some(before) = earlier.rows.get(name) else {
                lines.push((3, format!("new     {name}")));
                continue;
            };
            let mut end = String::new();
            if now.errors + before.errors > 0 {
                end += &format!(", errors {} -> {}", before.errors, now.errors);
            }
            if now.file != before.file {
                end += "\n          the scenario's file changed between the reports";
            }
            if now.tries == 0 || before.tries == 0 {
                lines.push((3, format!("no tries to compare  {name}{end}")));
                continue;
            }
            // now.passed / now.tries against before.passed / before.tries.
            let (order, word) = match (now.passed * before.tries).cmp(&(before.passed * now.tries))
            {
                std::cmp::Ordering::Less => (0, "worse"),
                std::cmp::Ordering::Greater => (1, "better"),
                std::cmp::Ordering::Equal => (2, "same"),
            };
            let mut line = format!(
                "{word:6}  {name}: {}/{} -> {}/{}, steps {} -> {}, tokens {} -> {}{end}",
                before.passed,
                before.tries,
                now.passed,
                now.tries,
                mean(before.steps, before.tries),
                mean(now.steps, now.tries),
                mean(before.tokens, before.tries),
                mean(now.tokens, now.tries),
            );
            let only_in = |a: &Row, b: &Row, says: &str| -> String {
                a.failed
                    .keys()
                    .filter(|check| !b.failed.contains_key(*check))
                    .map(|check| format!("\n          {says}: {check}"))
                    .collect()
            };
            line += &only_in(now, before, "fails now");
            line += &only_in(before, now, "no longer fails");
            for (rule, followed) in &now.rules {
                if let Some(earlier) = before.rules.get(rule) {
                    line += &format!(
                        "\n          rule followed {earlier}/{} -> {followed}/{}: {rule}",
                        before.tries, now.tries
                    );
                }
            }
            lines.push((order, line));
        }
        for name in earlier.rows.keys() {
            if !self.rows.contains_key(name) {
                lines.push((3, format!("not run {name}")));
            }
        }
        lines.sort();
        lines
            .into_iter()
            .map(|(_, line)| line + "\n")
            .collect::<String>()
    }
}

/// `total` over `of`, rounded, or a dash without any.
fn mean(total: u64, of: u64) -> String {
    (total + of / 2)
        .checked_div(of)
        .map_or_else(|| "-".into(), |mean| mean.to_string())
}
