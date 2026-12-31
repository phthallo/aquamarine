//! What Undo of a delete needs of an extension record that others were merged
//! into: the records that the merges hid, with their tags and handwriting, and
//! the merges themselves. It is kept in `deleted_merges` for a day, and only
//! the record made again under its own id in the same workspace gets it back.
//! No list, search, count, feed, export or tool reads that table. A move of the
//! collection to a new key seals it with the records
//! (`extension_encryptions.rs`). Projects need none of it: the app sends their
//! delete only when its Undo is over.
use std::sync::LazyLock;

use regex::Regex;
use serde_json::json;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{edited_since, group, kept_undo};
use crate::changes::{Changes, EXTENSION_RECORD};
use crate::routes::extension_records::{self as records, Records};
use crate::{ApiError, at_rest, time};

/// How long a deleted group is kept: as long as an AI change can be undone,
/// the longest Undo of a delete that there is.
pub(crate) const KEPT: chrono::TimeDelta = crate::routes::ai::actions::UNDO_KEPT;

/// A file that `files.put` in `clients/app/src/extensions/host.ts` stored, as a
/// record names it: its id and its key.
static FILE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#[A-Za-z0-9_-]{43}",
    )
    .expect("a valid pattern")
});

fn files_in(text: &str) -> impl Iterator<Item = Uuid> {
    FILE.captures_iter(text)
        .filter_map(|found| Uuid::parse_str(&found[1]).ok())
}

/// The files that only the records of `group` and their merges name, or none
/// when one of those records is sealed and the request has no key for it.
async fn files_of(
    conn: &mut PgConnection,
    records: &Records,
    group: &[Uuid],
) -> Result<Option<Vec<Uuid>>, ApiError> {
    let mut files = Vec::new();
    for id in group {
        let record = records::find(conn, records, Some(&id.to_string())).await?;
        if !record.readable(records) {
            return Ok(None);
        }
        files.extend(files_in(&record.payload(records)?.to_string()));
    }
    let undo: Vec<String> = sqlx::query_scalar(
        "SELECT data FROM record_merges WHERE account_id = $1 AND record_type = $2 \
         AND into_id = ANY($3) AND undone_at IS NULL AND data IS NOT NULL",
    )
    .bind(records.account_id)
    .bind(EXTENSION_RECORD)
    .bind(group)
    .fetch_all(&mut *conn)
    .await?;
    for data in &undo {
        files.extend(files_in(
            &kept_undo(&records.at_rest, Some(data))?.to_string(),
        ));
    }
    files.sort();
    files.dedup();
    if !files.is_empty() {
        for text in records::others(conn, records, group).await? {
            let used: Vec<Uuid> = files_in(&text).collect();
            files.retain(|file| !used.contains(file));
        }
    }
    Ok(Some(files))
}

/// Keeps what Undo needs of `group`, whose records are locked and about to be
/// deleted with `id`, the one that the others were merged into. `sent` names
/// the group's files when only the device can read which those are.
pub(super) async fn keep(
    conn: &mut PgConnection,
    records: &Records,
    id: Uuid,
    group: &[Uuid],
    sent: &[Uuid],
) -> Result<(), ApiError> {
    let account = records.account_id;
    let files = files_of(conn, records, group).await?;
    remember_edits(conn, records, group).await?;
    let now = time::now();
    sqlx::query(
        "INSERT INTO deleted_merges (account_id, kept_id, kind, id, extension_id, collection, \
         stored, data, ciphertext, key_version, files, created_at) \
         SELECT account_id, $2, CASE WHEN id = $2 THEN 'kept' ELSE 'record' END, id, \
         extension_id, collection, to_jsonb(r) - '{data,ciphertext,key_version}'::text[], \
         CASE WHEN id <> $2 THEN data END, CASE WHEN id <> $2 THEN ciphertext END, \
         CASE WHEN id <> $2 THEN key_version END, \
         CASE WHEN id = $2 THEN $4::uuid[] ELSE '{}' END, $5 \
         FROM extension_records r WHERE account_id = $1 AND id = ANY($3)",
    )
    .bind(account)
    .bind(id)
    .bind(group)
    .bind(files.as_deref().unwrap_or(sent))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    for (kind, columns, from) in [
        (
            "merge",
            "r.id, to_jsonb(r) - '{data,ciphertext,key_version}'::text[], data, ciphertext, \
             key_version",
            "record_merges r WHERE account_id = $1 AND record_type = $8 \
             AND (from_id = ANY($3) OR into_id = ANY($3))",
        ),
        (
            "pair",
            "gen_random_uuid(), to_jsonb(r), NULL, NULL, NULL",
            "record_pairs r WHERE account_id = $1 AND record_type = $8 \
             AND (low_id = ANY($3) OR high_id = ANY($3))",
        ),
        (
            "tagging",
            "r.id, to_jsonb(r), NULL, NULL, NULL",
            "taggings r WHERE account_id = $1 AND taggable_type = $8 \
             AND taggable_id = ANY($3) AND taggable_id <> $2",
        ),
    ] {
        sqlx::query(&format!(
            "INSERT INTO deleted_merges (account_id, kept_id, kind, extension_id, collection, \
             created_at, id, stored, data, ciphertext, key_version) \
             SELECT $1, $2, $4, $5, $6, $7, {columns} FROM {from}"
        ))
        .bind(account)
        .bind(id)
        .bind(group)
        .bind(kind)
        .bind(&records.install.extension_id)
        .bind(&records.collection)
        .bind(now)
        .bind(EXTENSION_RECORD)
        .execute(&mut *conn)
        .await?;
    }
    let ink = sqlx::query(
        "SELECT id, data::text AS data, ciphertext, key_version, \
         to_jsonb(i) - '{data,ciphertext,key_version}'::text[] AS stored \
         FROM ink i WHERE account_id = $1 AND target_kind = 'record' AND target_id = ANY($2)",
    )
    .bind(account)
    .bind(group)
    .fetch_all(&mut *conn)
    .await?;
    for row in &ink {
        let data: Option<String> = row.try_get("data")?;
        sqlx::query(
            "INSERT INTO deleted_merges (account_id, kept_id, kind, extension_id, collection, \
             created_at, id, stored, data, ciphertext, key_version) \
             VALUES ($1, $2, 'ink', $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(account)
        .bind(id)
        .bind(&records.install.extension_id)
        .bind(&records.collection)
        .bind(now)
        .bind(row.try_get::<Uuid, _>("id")?)
        .bind(row.try_get::<serde_json::Value, _>("stored")?)
        .bind(data.map(|data| records.at_rest.encrypt(&data)))
        .bind(row.try_get::<Option<String>, _>("ciphertext")?)
        .bind(row.try_get::<Option<i32>, _>("key_version")?)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Undo of a merge takes the mark for outside text off only when the kept
/// record wasn't edited since. The change log can't tell that of a record that
/// was deleted and made again, so an edit until now keeps the mark for good.
async fn remember_edits(
    conn: &mut PgConnection,
    records: &Records,
    group: &[Uuid],
) -> Result<(), ApiError> {
    let merges: Vec<(Uuid, Uuid, Uuid, String)> = sqlx::query_as(
        "SELECT id, from_id, into_id, data FROM record_merges WHERE account_id = $1 \
         AND record_type = $2 AND from_id = ANY($3) AND undone_at IS NULL AND data IS NOT NULL",
    )
    .bind(records.account_id)
    .bind(EXTENSION_RECORD)
    .bind(group)
    .fetch_all(&mut *conn)
    .await?;
    for (id, from, into, data) in merges {
        let mut undo = kept_undo(&records.at_rest, Some(&data))?;
        if undo["untrusted"] == true || !edited_since(conn, records.account_id, from, into).await? {
            continue;
        }
        undo["untrusted"] = json!(true);
        sqlx::query("UPDATE record_merges SET data = $2 WHERE id = $1")
            .bind(id)
            .bind(records.at_rest.encrypt(&undo.to_string()))
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Gives the record `id`, which was just made, all that was merged into it when
/// it was deleted, hidden as before, and answers how many records that is. What
/// was given back is no longer kept.
pub(crate) async fn bring_back(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    id: Uuid,
) -> Result<usize, ApiError> {
    let account = records.account_id;
    let kept: Option<bool> = sqlx::query_scalar(
        "SELECT (stored ->> 'untrusted')::boolean FROM deleted_merges WHERE account_id = $1 \
         AND kept_id = $2 AND kind = 'kept' AND extension_id = $3 AND collection = $4 FOR UPDATE",
    )
    .bind(account)
    .bind(id)
    .bind(&records.install.extension_id)
    .bind(&records.collection)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(untrusted) = kept else {
        return Ok(0);
    };
    if untrusted {
        records::mark_untrusted(conn, id).await?;
    }
    // In the order that each needs the ones before. An id that was taken
    // meanwhile stays with the record that has it, and its merge is left out.
    let theirs = "FROM deleted_merges d, jsonb_populate_record(NULL::";
    let of = "d.stored) r WHERE d.account_id = $1 AND d.kept_id = $2 AND d.kind =";
    let back: Vec<Uuid> = sqlx::query_scalar(&format!(
        "INSERT INTO extension_records (id, account_id, extension_id, collection, data, \
         ciphertext, key_version, untrusted, created_at, updated_at) \
         SELECT r.id, r.account_id, r.extension_id, r.collection, d.data, d.ciphertext, \
         d.key_version, r.untrusted, r.created_at, r.updated_at \
         {theirs}extension_records, {of} 'record' AND d.key_version IS NOT DISTINCT FROM $3 \
         ORDER BY r.id ON CONFLICT DO NOTHING RETURNING id"
    ))
    .bind(account)
    .bind(id)
    .bind(records.current_version())
    .fetch_all(&mut *conn)
    .await?;
    let there = |column: &str| {
        format!(
            "EXISTS (SELECT 1 FROM extension_records e WHERE e.account_id = $1 AND e.id = {column})"
        )
    };
    sqlx::query(&format!(
        "INSERT INTO record_merges (id, account_id, record_type, from_id, into_id, data, \
         ciphertext, key_version, task_ids, left_fields, created_at, undone_at) \
         SELECT r.id, r.account_id, r.record_type, r.from_id, r.into_id, d.data, d.ciphertext, \
         d.key_version, r.task_ids, r.left_fields, r.created_at, r.undone_at \
         {theirs}record_merges, {of} 'merge' AND {} AND {} \
         AND (r.undone_at IS NOT NULL OR r.from_id = ANY($3)) ON CONFLICT DO NOTHING",
        there("r.from_id"),
        there("r.into_id")
    ))
    .bind(account)
    .bind(id)
    .bind(&back)
    .execute(&mut *conn)
    .await?;
    for sql in [
        format!(
            "INSERT INTO record_pairs (account_id, record_type, low_id, high_id, created_at) \
             SELECT r.account_id, r.record_type, r.low_id, r.high_id, r.created_at \
             {theirs}record_pairs, {of} 'pair' AND {} AND {} ON CONFLICT DO NOTHING",
            there("r.low_id"),
            there("r.high_id")
        ),
        format!(
            "INSERT INTO taggings (id, account_id, tag_id, taggable_type, taggable_id, \
             created_at, updated_at) SELECT r.id, r.account_id, r.tag_id, r.taggable_type, \
             r.taggable_id, r.created_at, r.updated_at {theirs}taggings, {of} 'tagging' AND {} \
             AND EXISTS (SELECT 1 FROM tags t WHERE t.id = r.tag_id) ON CONFLICT DO NOTHING",
            there("r.taggable_id")
        ),
    ] {
        sqlx::query(&sql)
            .bind(account)
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    put_ink_back(conn, records, id).await?;
    sqlx::query("DELETE FROM deleted_merges WHERE account_id = $1 AND kept_id = $2")
        .bind(account)
        .bind(id)
        .execute(&mut *conn)
        .await?;
    let mut hidden = group(conn, account, EXTENSION_RECORD, id).await?;
    hidden.retain(|record| *record != id);
    // As a merge logs it, so that devices read the merges again.
    for record in &hidden {
        changes.updated(EXTENSION_RECORD, *record);
        changes.changed_fields(EXTENSION_RECORD, *record, &["merged_into"]);
    }
    for record in back.iter().filter(|record| !hidden.contains(record)) {
        changes.updated(EXTENSION_RECORD, *record);
    }
    Ok(hidden.len())
}

async fn put_ink_back(
    conn: &mut PgConnection,
    records: &Records,
    id: Uuid,
) -> Result<(), ApiError> {
    let ink: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id, data FROM deleted_merges WHERE account_id = $1 AND kept_id = $2 \
         AND kind = 'ink' AND key_version IS NOT DISTINCT FROM $3",
    )
    .bind(records.account_id)
    .bind(id)
    .bind(records.current_version())
    .fetch_all(&mut *conn)
    .await?;
    for (ink, data) in ink {
        let data = data.map(|data| records.at_rest.decrypt(&data));
        let data = data.transpose().map_err(|_| ApiError::internal())?;
        sqlx::query(
            "INSERT INTO ink (id, account_id, user_id, target_kind, target_id, field, data, \
             ciphertext, key_version, created_at, updated_at) \
             SELECT r.id, r.account_id, (SELECT u.id FROM users u WHERE u.id = r.user_id), \
             r.target_kind, r.target_id, r.field, $4::jsonb, d.ciphertext, d.key_version, \
             r.created_at, r.updated_at \
             FROM deleted_merges d, jsonb_populate_record(NULL::ink, d.stored) r \
             WHERE d.account_id = $1 AND d.kept_id = $2 AND d.kind = 'ink' AND d.id = $3 \
             AND EXISTS (SELECT 1 FROM extension_records e WHERE e.account_id = $1 \
             AND e.id = r.target_id) \
             ON CONFLICT DO NOTHING",
        )
        .bind(records.account_id)
        .bind(id)
        .bind(ink)
        .bind(data)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Whether Undo of a delete may still need the file.
pub(crate) async fn needs_file(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    file: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM deleted_merges WHERE account_id = $1 \
         AND extension_id = $2 AND $3 = ANY(files))",
    )
    .bind(account)
    .bind(extension_id)
    .bind(file)
    .fetch_one(conn)
    .await
}

/// Deletes for good what was kept before `$1`, with the files of it that no
/// later delete kept too.
pub(crate) const CLEAN_UP: &str = "WITH gone AS (DELETE FROM deleted_merges WHERE created_at < $1 \
    RETURNING account_id, extension_id, files) \
    DELETE FROM extension_files f USING gone WHERE f.account_id = gone.account_id \
    AND f.extension_id = gone.extension_id AND f.id = ANY(gone.files) \
    AND NOT EXISTS (SELECT 1 FROM deleted_merges d WHERE d.account_id = f.account_id \
    AND d.created_at >= $1 AND f.id = ANY(d.files))";

/// What a device seals for the row `kind` when the collection gets a new key:
/// a record as it is, and anything else as `{"data": ...}`.
pub(crate) fn to_seal(
    at_rest: &at_rest::Key,
    kind: &str,
    data: Option<&str>,
) -> Result<serde_json::Value, ApiError> {
    if kind == "merge" {
        let undo = kept_undo(at_rest, data)?;
        return Ok(json!({ "data": { "fields": undo["fields"], "take": undo["take"] } }));
    }
    let clear = at_rest
        .decrypt(data.unwrap_or_default())
        .map_err(|_| ApiError::internal())?;
    let data: serde_json::Value = serde_json::from_str(&clear).map_err(|_| ApiError::internal())?;
    Ok(if kind == "record" {
        data
    } else {
        json!({ "data": data })
    })
}
