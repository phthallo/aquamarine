//! The tokens a run's model calls reported, and what they count toward the
//! monthly token limit.
use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::providers::Stored as Provider;

/// What a run counts toward the limits, over `ai_runs`. Runs from before
/// cached tokens were stored have no `counted_tokens`.
pub(crate) const COUNTED_TOKENS: &str = "COALESCE((usage ->> 'counted_tokens')::bigint, \
     COALESCE((usage ->> 'input_tokens')::bigint, 0) \
     + COALESCE((usage ->> 'output_tokens')::bigint, 0))";

/// Whether a model call of any of the `ai_runs` summed over came back without
/// token counts, so that their sum is too low.
pub(crate) const ANY_UNREPORTED: &str = "COALESCE(bool_or(usage ? 'unreported'), false)";

/// The tokens of `run` and of `first`, the run it continues, as one run's; none
/// when neither reached a model.
pub(super) async fn of_both(
    conn: &mut PgConnection,
    run: Uuid,
    first: &Value,
) -> Result<Option<Value>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT jsonb_object_agg(key, CASE WHEN jsonb_typeof(value) = 'number' \
           THEN to_jsonb(total) ELSE value END) FROM (SELECT DISTINCT ON (u.key) u.key, u.value, \
           sum(CASE WHEN jsonb_typeof(u.value) = 'number' THEN u.value::text::numeric END) \
             OVER (PARTITION BY u.key) AS total \
           FROM ai_runs r, jsonb_each(r.usage) u WHERE r.id::text IN ($1, $2)) both_runs",
    )
    .bind(run.to_string())
    .bind(first.as_str())
    .fetch_one(conn)
    .await
}

/// One answer's tokens. `input` leaves out what was read from the provider's
/// cache or written to it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Tokens {
    input: i64,
    cache_read: i64,
    cache_write: i64,
    output: i64,
}

impl Tokens {
    /// The tokens a provider's answer reports, in Anthropic's or OpenAI's
    /// names. Anthropic's `input_tokens` leaves the cached ones out, OpenAI's
    /// `prompt_tokens` includes them.
    pub(super) fn of(answer: &Value) -> Option<Self> {
        let usage = answer.get("usage").filter(|u| u.is_object())?;
        let count = |path: &str| {
            usage
                .pointer(path)
                .and_then(Value::as_i64)
                .filter(|n| *n >= 0)
        };
        let output = count("/output_tokens").or_else(|| count("/completion_tokens"));
        if let Some(input) = count("/input_tokens") {
            return Some(Self {
                input,
                cache_read: count("/cache_read_input_tokens").unwrap_or(0),
                cache_write: count("/cache_creation_input_tokens").unwrap_or(0),
                output: output.unwrap_or(0),
            });
        }
        let prompt = count("/prompt_tokens");
        if prompt.is_none() && output.is_none() {
            return None;
        }
        let prompt = prompt.unwrap_or(0);
        let cache_read = count("/prompt_tokens_details/cached_tokens").unwrap_or(0);
        let cache_write = count("/prompt_tokens_details/cache_write_tokens").unwrap_or(0);
        Some(Self {
            input: prompt
                .saturating_sub(cache_read.saturating_add(cache_write))
                .max(0),
            cache_read,
            cache_write,
            output: output.unwrap_or(0),
        })
    }

    /// The tokens as the monthly limit counts them.
    fn counted(&self, prices: CachePrices) -> i64 {
        let cached = self
            .cache_read
            .saturating_mul(prices.read)
            .saturating_add(self.cache_write.saturating_mul(prices.write));
        self.input
            .saturating_add(self.output)
            .saturating_add(cached.saturating_add(999) / 1000)
    }
}

/// What a cached token costs, in thousandths of an input token.
#[derive(Debug, Clone, Copy, PartialEq)]
struct CachePrices {
    read: i64,
    write: i64,
}

impl CachePrices {
    /// The list prices of the models known here, for a cache that lasts 5
    /// minutes. Cached tokens of any other count as input.
    fn of(host: &str, model: &str) -> Self {
        let model = model.replace('.', "-");
        let (maker, model) = match host {
            "api.anthropic.com" => ("anthropic", model.as_str()),
            "api.openai.com" => ("openai", model.as_str()),
            // `~anthropic/claude-opus-latest` is the newest Opus.
            "openrouter.ai" => model
                .trim_start_matches('~')
                .split_once('/')
                .unwrap_or(("", "")),
            _ => ("", ""),
        };
        // A digit after the name belongs to a date or another version:
        // `gpt-6-2026-10-01` is not GPT-6.2.
        let is = |names: &[&str]| {
            names.iter().any(|name| {
                model
                    .strip_prefix(name)
                    .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_digit()))
            })
        };
        let (read, write) = match maker {
            "anthropic"
                if is(&[
                    "claude-fable-5-1",
                    "claude-fable-5-2",
                    "claude-mythos-5-1",
                    "claude-mythos-5-2",
                ]) =>
            {
                (25, 1250)
            }
            "anthropic"
                if is(&[
                    "claude-opus-5-5",
                    "claude-opus-5-6",
                    "claude-sonnet-5-5",
                    "claude-sonnet-5-6",
                ]) =>
            {
                (50, 1250)
            }
            "anthropic" if is(&["claude-"]) => (100, 1250),
            "openai" if is(&["gpt-6-1", "gpt-6-2", "gpt-6-3"]) => (50, 1250),
            "openai" if is(&["gpt-5-6", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"]) => (100, 1250),
            // OpenRouter's guide and its model list disagree on reads: 0.1 and
            // 0.2 times the input. The higher one never counts too little.
            "qwen"
                if is(&[
                    "qwen3-max",
                    "qwen-plus",
                    "qwen3-6-plus",
                    "qwen3-coder-plus",
                    "qwen3-coder-flash",
                ]) =>
            {
                (200, 1250)
            }
            _ => (1000, 1000),
        };
        Self { read, write }
    }
}

/// Adds a model call's tokens to the run's `usage`. A call that reported none
/// marks it `unreported`.
pub(super) async fn add(
    pool: &PgPool,
    run: Uuid,
    provider: &Provider,
    tokens: Option<Tokens>,
) -> Result<(), sqlx::Error> {
    let Some(tokens) = tokens else {
        return unreported(pool, run).await;
    };
    let counted = tokens.counted(CachePrices::of(&provider.host(), provider.model()));
    sqlx::query(&format!(
        "UPDATE ai_runs SET usage = COALESCE(usage, '{{}}') || jsonb_build_object( \
         'input_tokens', COALESCE((usage ->> 'input_tokens')::bigint, 0) + $2, \
         'cache_read_tokens', COALESCE((usage ->> 'cache_read_tokens')::bigint, 0) + $3, \
         'cache_write_tokens', COALESCE((usage ->> 'cache_write_tokens')::bigint, 0) + $4, \
         'output_tokens', COALESCE((usage ->> 'output_tokens')::bigint, 0) + $5, \
         'counted_tokens', {COUNTED_TOKENS} + $6) WHERE id = $1"
    ))
    .bind(run)
    .bind(tokens.input)
    .bind(tokens.cache_read)
    .bind(tokens.cache_write)
    .bind(tokens.output)
    .bind(counted)
    .execute(pool)
    .await?;
    Ok(())
}

/// Says that the run used a model whose tokens are not all known.
pub(super) async fn unreported(pool: &PgPool, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_runs SET usage = COALESCE(usage, '{}') || '{\"unreported\": true}' \
         WHERE id = $1",
    )
    .bind(run)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `(input, cache read, cache write, output)` of an answer with `usage`.
    fn read(usage: Value) -> Option<(i64, i64, i64, i64)> {
        Tokens::of(&json!({ "usage": usage }))
            .map(|t| (t.input, t.cache_read, t.cache_write, t.output))
    }

    #[test]
    fn cached_tokens_are_read_apart_from_the_other_input() {
        assert_eq!(
            read(json!({ "input_tokens": 9, "cache_read_input_tokens": 9000,
                "cache_creation_input_tokens": 400, "output_tokens": 20 })),
            Some((9, 9000, 400, 20))
        );
        assert_eq!(
            read(json!({ "prompt_tokens": 9409, "completion_tokens": 20,
                "prompt_tokens_details": { "cached_tokens": 9000, "cache_write_tokens": 400 } })),
            Some((9, 9000, 400, 20))
        );
        assert_eq!(
            read(json!({ "prompt_tokens": 12, "completion_tokens": 3 })),
            Some((12, 0, 0, 3))
        );
        assert_eq!(read(json!({ "total_cost": 1 })), None);
        assert_eq!(read(Value::Null), None);
    }

    #[test]
    fn cached_tokens_count_at_their_price_and_in_full_where_it_is_unknown() {
        let tokens = Tokens {
            input: 9,
            cache_read: 9000,
            cache_write: 400,
            output: 20,
        };
        for (host, model, counted) in [
            ("api.anthropic.com", "claude-haiku-4-5", 1429),
            ("api.anthropic.com", "claude-sonnet-5-6", 979),
            ("api.anthropic.com", "claude-fable-5-2", 754),
            ("openrouter.ai", "anthropic/claude-sonnet-5.6", 979),
            ("openrouter.ai", "openai/gpt-5.6", 1429),
            ("api.anthropic.com", "claude-mythos-5-1", 754),
            ("api.anthropic.com", "claude-fable-5-20260701", 1429),
            ("api.openai.com", "gpt-5.6", 1429),
            ("api.openai.com", "gpt-6-sol", 1429),
            ("api.openai.com", "gpt-6.1-terra", 979),
            ("openrouter.ai", "openai/gpt-6.2-sol", 979),
            ("api.openai.com", "gpt-6.3-astra-2026-12-01", 979),
            ("api.openai.com", "gpt-6-2026-10-01", 9429),
            ("api.openai.com", "gpt-6.4-sol", 9429),
            ("openrouter.ai", "~anthropic/claude-opus-latest", 1429),
            ("openrouter.ai", "qwen/qwen3.6-plus", 2329),
            ("openrouter.ai", "mistralai/mistral-large", 9429),
            ("api.openai.com", "gpt-4.1", 9429),
            ("models.home.lan", "claude-sonnet-5-6", 9429),
        ] {
            assert_eq!(
                tokens.counted(CachePrices::of(host, model)),
                counted,
                "{host} {model}"
            );
        }
    }
}
