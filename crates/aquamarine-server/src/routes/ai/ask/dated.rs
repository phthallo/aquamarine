//! The events and tasks that a question names by a day or a state rather
//! than by their words: "What is on Friday?", "What is overdue?".
use std::collections::{HashMap, HashSet};

use aquamarine_core::dates::Asked;
use aquamarine_core::note_search::Query;
use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime};
use chrono_tz::Tz;
use sqlx::PgConnection;
use uuid::Uuid;

use super::{EventRow, found};
use crate::recurrence::Span;
use crate::routes::calendar;
use crate::routes::tasks::Ws;
use crate::time;

#[derive(Default)]
pub(super) struct Dated {
    /// Each with its kind. Those that also match the question's other words
    /// come first, then events by time, open tasks by due day and finished
    /// ones by when they were, in turns.
    pub(super) records: Vec<(Uuid, &'static str)>,
    /// How many match the other words.
    pub(super) matching: usize,
    /// Whether the question has other words.
    pub(super) about: bool,
}

/// The days asked about, in `home`, the workspace's zone.
pub(super) fn spans(asked: &Asked, home: Tz) -> Vec<Span> {
    let midnight = |day: NaiveDate| time::local(home, day.and_time(NaiveTime::MIN));
    let span = |(first, last): &(NaiveDate, NaiveDate)| Span {
        from: midnight(*first),
        to: midnight(*last + Days::new(1)),
        zone: home,
        home,
    };
    asked.days.iter().map(span).collect()
}

pub(super) async fn dated(
    conn: &mut PgConnection,
    ws: &Ws,
    asked: &Asked,
    spans: &[Span],
    (reads_events, reads_tasks): (bool, bool),
) -> Result<Dated, sqlx::Error> {
    let events = if reads_events && asked.events {
        on(conn, ws, spans).await?
    } else {
        Vec::new()
    };
    let tasks = if reads_tasks && asked.tasks {
        open_tasks(conn, ws, asked).await?
    } else {
        Vec::new()
    };
    let finished = if reads_tasks && asked.tasks && asked.finished {
        finished_tasks(conn, ws, spans).await?
    } else {
        Vec::new()
    };
    let turns = |records: &[(Uuid, String, String)], kind| {
        let ids = records.iter().enumerate();
        ids.map(|(turn, (id, ..))| (turn, *id, kind))
            .collect::<Vec<_>>()
    };
    let mut records = turns(&events, "event");
    records.extend(turns(&tasks, "task"));
    records.extend(turns(&finished, "task"));
    records.sort_by_key(|(turn, ..)| *turn);

    let query = Query::question(&asked.about, None);
    let about = !query.is_empty();
    let named = found::matching(
        query,
        events.into_iter().chain(tasks).chain(finished).collect(),
    )
    .await?;
    let places: HashMap<&Uuid, usize> = named.iter().zip(0..).collect();
    let place = |id: &Uuid| places.get(id).copied().unwrap_or(usize::MAX);
    records.sort_by_cached_key(|(_, id, _)| place(id));
    Ok(Dated {
        records: records
            .into_iter()
            .map(|(_, id, kind)| (id, kind))
            .collect(),
        matching: named.len(),
        about,
    })
}

/// The events with a date in `spans`, the earliest first. A changed date of
/// a repeating event counts as the event's unless its title or place is its
/// own, as in `found::with_records`; a sealed event is not read.
async fn on(
    conn: &mut PgConnection,
    ws: &Ws,
    spans: &[Span],
) -> Result<Vec<(Uuid, String, String)>, sqlx::Error> {
    let Some(from) = spans.iter().map(|span| span.reach().0).min() else {
        return Ok(Vec::new());
    };
    let to = spans.iter().map(|span| span.reach().1).max();
    let shown = calendar::shown(conn, ws.account_id, "e.id").await?;
    let rows: Vec<EventRow> = sqlx::query_as(&format!(
        "SELECT e.id, s.id AS series_id, e.title, e.location, NULL AS description, e.starts_at, \
         e.ends_at, e.all_day, e.recurrence, e.excluded_dates, e.timezone, e.updated_at, \
         false AS outside \
         FROM calendar_events e LEFT JOIN calendar_events s ON s.id = e.series_id \
           AND s.title = e.title AND coalesce(s.location, '') = coalesce(e.location, '') \
         WHERE e.account_id = $1 AND (e.ciphertext IS NULL OR e.ciphertext = '') \
         AND e.starts_at < $3 AND (e.ends_at > $2 OR e.recurrence IS NOT NULL) {shown}"
    ))
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let mut dates: Vec<(NaiveDateTime, EventRow)> = rows
        .into_iter()
        .filter_map(|row| {
            let dates = spans.iter().flat_map(|span| row.on(&[], span));
            let first = dates.map(|(times, _)| times.0).min()?;
            Some((first, row))
        })
        .collect();
    dates.sort_by_key(|(first, _)| *first);
    let mut seen = HashSet::new();
    Ok(dates
        .into_iter()
        .map(|(_, row)| {
            let id = row.series_id.unwrap_or(row.id);
            (id, row.title, row.location.unwrap_or_default())
        })
        .filter(|(id, ..)| seen.insert(*id))
        .collect())
}

/// The open tasks that are due on the days asked about, overdue, or all of
/// them, by due day.
async fn open_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    asked: &Asked,
) -> Result<Vec<(Uuid, String, String)>, sqlx::Error> {
    let (from, to): (Vec<NaiveDate>, Vec<NaiveDate>) = asked.days.iter().copied().unzip();
    sqlx::query_as(
        "SELECT id, title::text, notes FROM tasks \
         WHERE account_id = $1 AND status NOT IN ('done', 'wont_do') \
         AND ($2 OR ($3 AND due_on < $4) OR EXISTS (SELECT 1 \
           FROM unnest($5::date[], $6::date[]) AS d (first, last) WHERE due_on BETWEEN first AND last)) \
         ORDER BY due_on NULLS LAST, position, created_at",
    )
    .bind(ws.account_id)
    .bind(asked.open)
    .bind(asked.overdue)
    .bind(time::today(ws.home))
    .bind(from)
    .bind(to)
    .fetch_all(conn)
    .await
}

/// The tasks finished on the days asked about, the first finished first.
async fn finished_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    spans: &[Span],
) -> Result<Vec<(Uuid, String, String)>, sqlx::Error> {
    let (from, to): (Vec<NaiveDateTime>, Vec<NaiveDateTime>) =
        spans.iter().map(|span| (span.from, span.to)).unzip();
    sqlx::query_as(
        "SELECT id, title::text, notes FROM tasks WHERE account_id = $1 AND status = 'done' \
         AND EXISTS (SELECT 1 FROM unnest($2::timestamp[], $3::timestamp[]) AS d (first, last) \
           WHERE completed_at >= first AND completed_at < last) \
         ORDER BY completed_at, id",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(conn)
    .await
}
