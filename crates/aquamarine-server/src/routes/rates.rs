//! `GET /rates`: the European Central Bank's daily reference rates, which
//! the app's calculator in notes uses to convert currencies. The device
//! sends nothing but the request; the server fetches the ECB file and keeps
//! it, so every device and person shares one fetch.
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use axum::routing::get;
use axum::{Json, Router};
use chrono::NaiveDate;
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::AppState;
use crate::auth::{Controller, Ctx, Rule};

pub struct RatesController;

impl Controller for RatesController {
    const PATH: &'static str = "rates";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/rates", get(show))
}

/// The ECB publishes once a working day, around 16:00 CET.
const KEEP_FOR: Duration = Duration::from_secs(6 * 60 * 60);
/// After a failed fetch the last rates stay; the next try waits this long.
const RETRY_AFTER: Duration = Duration::from_secs(15 * 60);
const ECB_URL: &str = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
const MAX_BYTES: u64 = 256 * 1024;

/// Units of each currency per euro, on the day the ECB set them.
#[derive(Clone, Debug, PartialEq)]
struct Rates {
    date: NaiveDate,
    per_euro: BTreeMap<String, f64>,
}

/// The rates last fetched, and when to fetch again.
static CACHE: Mutex<Option<(Instant, Option<Rates>)>> = Mutex::const_new(None);

/// `GET /rates`: `{ base: "EUR", date, rates }`, with `date` null and
/// `rates` empty when no rates were ever fetched.
async fn show(_ctx: Ctx<RatesController>) -> Json<Value> {
    let rates = latest().await;
    Json(match rates {
        Some(r) => {
            let mut all = r.per_euro.clone();
            all.insert("EUR".into(), 1.0);
            json!({ "base": "EUR", "date": r.date.to_string(), "rates": all })
        }
        None => json!({ "base": "EUR", "date": null, "rates": {} }),
    })
}

/// The lock is held through the fetch, so a burst of requests makes one.
async fn latest() -> Option<Rates> {
    let mut cached = CACHE.lock().await;
    if let Some((next, rates)) = cached.as_ref()
        && Instant::now() < *next
    {
        return rates.clone();
    }
    let (rates, wait) = match fetch().await {
        Some(rates) => (Some(rates), KEEP_FOR),
        None => (cached.as_ref().and_then(|(_, r)| r.clone()), RETRY_AFTER),
    };
    *cached = Some((Instant::now() + wait, rates.clone()));
    rates
}

/// `AQUAMARINE_ECB_RATES_URL` replaces the ECB's address, so the route can
/// be checked with the ECB out of reach.
fn rates_url() -> String {
    std::env::var("AQUAMARINE_ECB_RATES_URL").unwrap_or_else(|_| ECB_URL.into())
}

async fn fetch() -> Option<Rates> {
    let url = rates_url();
    let answer = tokio::task::spawn_blocking(move || -> Result<Option<String>, ureq::Error> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(3)))
            .timeout_global(Some(Duration::from_secs(8)))
            .build()
            .into();
        let mut response = agent
            .get(&url)
            .header("User-Agent", "aquamarine-server")
            .call()?;
        if !response.status().is_success() {
            return Ok(None);
        }
        response
            .body_mut()
            .with_config()
            .limit(MAX_BYTES)
            .read_to_string()
            .map(Some)
    })
    .await;
    match answer {
        Ok(Ok(Some(text))) => {
            let parsed = parse(&text);
            if parsed.is_none() {
                tracing::warn!("the ECB rates file could not be read");
            }
            parsed
        }
        Ok(Ok(None)) => None,
        Ok(Err(error)) => {
            tracing::warn!(%error, "fetching the ECB rates");
            None
        }
        Err(error) => {
            tracing::warn!(%error, "fetching the ECB rates");
            None
        }
    }
}

/// The value of `name='…'` or `name="…"` in `tag`.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let start = tag.find(&format!("{name}="))? + name.len() + 1;
    let quote = tag[start..]
        .chars()
        .next()
        .filter(|c| *c == '\'' || *c == '"')?;
    let rest = &tag[start + 1..];
    Some(&rest[..rest.find(quote)?])
}

/// The ECB's `eurofxref-daily.xml`: one `<Cube time='…'>` holding a
/// `<Cube currency='USD' rate='1.08'/>` per currency. `None` without a day
/// or without a rate.
fn parse(xml: &str) -> Option<Rates> {
    let mut date = None;
    let mut per_euro = BTreeMap::new();
    for tag in xml.split("<Cube").skip(1) {
        let tag = &tag[..tag.find('>').unwrap_or(tag.len())];
        if let Some(time) = attribute(tag, "time") {
            date = NaiveDate::parse_from_str(time, "%Y-%m-%d").ok();
        }
        let (Some(code), Some(rate)) = (attribute(tag, "currency"), attribute(tag, "rate")) else {
            continue;
        };
        let rate: f64 = match rate.parse() {
            Ok(r) if r > 0.0 && f64::is_finite(r) => r,
            _ => continue,
        };
        if code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase()) {
            per_euro.insert(code.to_string(), rate);
        }
    }
    (!per_euro.is_empty()).then_some(Rates {
        date: date?,
        per_euro,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_ecb_daily_file_and_skips_what_is_not_a_rate() {
        let xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<gesmes:Envelope xmlns:gesmes=\"http://www.gesmes.org/xml/2002-08-01\">\n\
\t<gesmes:subject>Reference rates</gesmes:subject>\n\
\t<Cube>\n\
\t\t<Cube time='2026-12-10'>\n\
\t\t\t<Cube currency='USD' rate='1.0855'/>\n\
\t\t\t<Cube currency=\"AUD\" rate=\"1.6486\"/>\n\
\t\t\t<Cube currency='JPY' rate='174.98'/>\n\
\t\t\t<Cube currency='XX' rate='2'/>\n\
\t\t\t<Cube currency='GBP' rate='n/a'/>\n\
\t\t\t<Cube currency='CHF' rate='-1'/>\n\
\t\t</Cube>\n\
\t</Cube>\n\
</gesmes:Envelope>";
        let rates = parse(xml).unwrap();
        assert_eq!(rates.date, NaiveDate::from_ymd_opt(2026, 12, 10).unwrap());
        assert_eq!(
            rates.per_euro.into_iter().collect::<Vec<_>>(),
            vec![
                ("AUD".to_string(), 1.6486),
                ("JPY".to_string(), 174.98),
                ("USD".to_string(), 1.0855)
            ]
        );
    }

    #[test]
    fn a_page_that_is_not_the_rates_file_gives_nothing() {
        for text in [
            "",
            "<html><body>Service unavailable</body></html>",
            "<Cube><Cube time='2026-12-10'></Cube></Cube>",
            "<Cube currency='USD' rate='1.08'/>",
        ] {
            assert_eq!(parse(text), None, "{text:?}");
        }
    }
}
