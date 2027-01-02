//! `/calendar` and `/calendar_events` (`Api::V1::CalendarController`,
//! `Api::V1::CalendarEventsController` and the `CalendarEvent` model).
//! Writes log changes, which also queue the push to Google Calendar
//! (`crate::integrations::google::events`).
//!
//! A sealed event (`Sealed`, see `super::sealed`) is opened for an aqm_
//! token that carries the calendar events key, which also seals what it
//! writes; any other request sees blanks and the ciphertext, and may send a
//! ciphertext a device sealed in place of the text fields.
use std::collections::HashMap;

use aquamarine_core::recurrence::Freq;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Datelike, Days, NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::extensions::routable;
use super::pages::{base_updated_at, changed_since, locked};
use super::records::{EVENT_COLUMNS as COLUMNS, follow_event};
use super::tasks::{self, Ws};
use super::{client_ids, deleted_items, identity, sealed};
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::changes::Changes;
use crate::integrations::google;
use crate::key_ring::{KeySource, Keys};
use crate::params::{self, Params, Patch};
use crate::recurrence::Span;
use crate::reminders::{self, Choice};
use crate::{ApiError, AppState, preferences, recurrence, tags, time, zones};

mod google_settings;

pub struct CalendarController;

impl Controller for CalendarController {
    const PATH: &'static str = "calendar";
    const READ: Rule = Rule::All(&["read:tasks", "read:calendar"]);
    const WRITE: Rule = Rule::Refused;
}

pub struct CalendarEventsController;

impl Controller for CalendarEventsController {
    const PATH: &'static str = "calendar_events";
    const READ: Rule = Rule::All(&["read:calendar"]);
    const WRITE: Rule = Rule::All(&["write:calendar"]);
    const KEY_TOKENS: bool = true;
    const STORAGE: Storage = Storage::SealedWhen("calendar_events");
}

type EventCtx = Ctx<CalendarEventsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/calendar", get(calendar))
        .route("/calendar_events", get(index).post(create))
        .route(
            "/calendar_events/{id}",
            get(show).patch(update).put(update).delete(destroy),
        )
        .route("/calendar_events/{id}/restore", post(restore))
        .merge(google_settings::router())
}

const LIMIT: i64 = 200;

text_column! {
    /// Where an event comes from. Events from a feed are written only by the
    /// feed's fetch, never through `save`.
    Source {
        Aquamarine = "aquamarine",
        Google = "google",
        Feed = "feed",
    }
}

const SOURCE_INVALID: &str = "Source is not included in the list";

/// The most occurrences of one event that can be skipped.
const EXCLUDED_LIMIT: usize = 500;

/// What a write to an event from a calendar feed is refused with.
pub(crate) const FEED_READ_ONLY: &str = "Read-only: from a calendar feed";

/// A calendar event row. Columns a request may leave unstorable are
/// options, so validation (or the database) can refuse them.
#[derive(Clone, PartialEq, FromRow)]
struct Event {
    id: Uuid,
    task_id: Option<Uuid>,
    title: Option<String>,
    starts_at: Option<NaiveDateTime>,
    ends_at: Option<NaiveDateTime>,
    all_day: Option<bool>,
    location: Option<String>,
    meeting_url: Option<String>,
    description: Option<String>,
    source: Source,
    updated_at: NaiveDateTime,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    extension_id: Option<String>,
    record_id: Option<String>,
    /// The rule a repeating event follows (see `crate::recurrence`).
    recurrence: Option<String>,
    /// The occurrences skipped: their dates on the event's clock, joined
    /// with commas.
    excluded_dates: String,
    /// On an event that replaces one occurrence of a repeating event: that
    /// event, and the date it replaces.
    series_id: Option<Uuid>,
    original_date: Option<NaiveDate>,
    /// On one occurrence of a repeating event, whose times are that
    /// occurrence's: the times the event itself has.
    #[sqlx(skip)]
    series_times: Option<(NaiveDateTime, NaiveDateTime)>,
    /// The refs joined with commas, as the column holds them.
    record_refs: String,
    /// The IANA zone the event's times were entered in; null on events
    /// imported from another calendar.
    timezone: Option<String>,
    /// The calendar feed an occurrence with source `feed` came from.
    feed_id: Option<Uuid>,
    /// The start of the occurrence that a member finished.
    done_start: Option<NaiveDateTime>,
    /// The journal entry that Capture made the event from.
    page_id: Option<Uuid>,
    source_anchor: Option<String>,
    /// The sealed fields' columns of an event the request opened, whose
    /// fields then hold the opened text.
    #[sqlx(skip)]
    stored: Option<Text>,
}

/// Whether the occurrence that starts at `starts` is the finished one. The app
/// sends `done_start` to the millisecond.
pub(crate) fn done(done_start: Option<NaiveDateTime>, starts: Option<NaiveDateTime>) -> bool {
    let millis = |at: NaiveDateTime| at.and_utc().timestamp_millis();
    done_start.is_some() && done_start.map(millis) == starts.map(millis)
}

/// The fields `Sealed` keeps in the ciphertext.
#[derive(Clone, PartialEq)]
struct Text {
    title: Option<String>,
    location: Option<String>,
    meeting_url: Option<String>,
    description: Option<String>,
    record_refs: String,
}

impl Text {
    /// What the columns of a sealed event hold.
    fn blank() -> Self {
        Self {
            title: Some(String::new()),
            location: Some(String::new()),
            meeting_url: Some(String::new()),
            description: Some(String::new()),
            record_refs: String::new(),
        }
    }
}

impl Event {
    /// A new event made through the API: the column defaults.
    fn new() -> Self {
        Self {
            id: Uuid::new_v4(),
            task_id: None,
            title: None,
            starts_at: None,
            ends_at: None,
            all_day: Some(false),
            location: None,
            meeting_url: None,
            description: None,
            source: Source::Aquamarine,
            updated_at: NaiveDateTime::MIN,
            ciphertext: None,
            key_version: None,
            extension_id: None,
            record_id: None,
            recurrence: None,
            excluded_dates: String::new(),
            series_id: None,
            original_date: None,
            series_times: None,
            record_refs: String::new(),
            timezone: None,
            feed_id: None,
            done_start: None,
            page_id: None,
            source_anchor: None,
            stored: None,
        }
    }

    /// Whether this occurrence was finished.
    fn done(&self) -> bool {
        done(self.done_start, self.starts_at)
    }

    /// Refuses a write to an event from a calendar feed: the next fetch
    /// would put it back.
    fn writable(&self) -> Result<(), ApiError> {
        if self.source == Source::Feed {
            return Err(ApiError::forbidden(FEED_READ_ONLY));
        }
        Ok(())
    }

    fn on(&self, span: &Span) -> bool {
        self.starts_at.zip(self.ends_at).is_some_and(|times| {
            span.holds(times, self.all_day == Some(true), self.timezone.as_deref())
        })
    }

    fn sealed(&self) -> bool {
        self.ciphertext
            .as_deref()
            .is_some_and(|c| !params::blank(c))
    }

    fn readable(&self) -> bool {
        !self.sealed() || self.stored.is_some()
    }

    /// `sealable?`: events from Google stay plain.
    fn sealable(&self) -> bool {
        self.source == Source::Aquamarine
    }

    fn text(&self) -> Text {
        Text {
            title: self.title.clone(),
            location: self.location.clone(),
            meeting_url: self.meeting_url.clone(),
            description: self.description.clone(),
            record_refs: self.record_refs.clone(),
        }
    }

    fn set_text(&mut self, text: Text) {
        self.title = text.title;
        self.location = text.location;
        self.meeting_url = text.meeting_url;
        self.description = text.description;
        self.record_refs = text.record_refs;
    }

    /// `open_sealed`: a field the ciphertext does not hold keeps its column.
    fn open(&mut self, keys: Option<&Keys>) {
        let Some(fields) =
            sealed::open(keys, self.id, self.key_version, self.ciphertext.as_deref())
        else {
            return;
        };
        self.stored = Some(self.text());
        for (name, field) in [
            ("title", &mut self.title),
            ("location", &mut self.location),
            ("meeting_url", &mut self.meeting_url),
            ("description", &mut self.description),
        ] {
            if let Some(value) = sealed::field(&fields, name) {
                *field = Some(value);
            }
        }
        if let Some(refs) = sealed::field(&fields, "record_refs") {
            self.record_refs = refs;
        }
    }

    /// The row as its columns hold it.
    fn columns(&self) -> Event {
        let mut row = self.clone();
        if let Some(text) = row.stored.take() {
            row.set_text(text);
        }
        row
    }

    /// `ref_list`: Ruby's `split(",")`, which drops trailing empty parts.
    fn ref_list(&self) -> Vec<String> {
        let mut refs: Vec<String> = self.record_refs.split(',').map(str::to_string).collect();
        while refs.last().is_some_and(String::is_empty) {
            refs.pop();
        }
        refs
    }

    /// `feed`: the name and colour of the feed the event came from.
    fn json(&self, zone: Tz, tags: Vec<String>, feed: Option<&Value>) -> Value {
        let at = |t: Option<NaiveDateTime>| t.map(|t| time::json(t, zone));
        let mut out = json!({
            "id": self.id.to_string(),
            "title": self.title,
            "starts_at": at(self.starts_at),
            "ends_at": at(self.ends_at),
            "all_day": self.all_day,
            "location": self.location,
            "meeting_url": self.meeting_url,
            "description": self.description,
            "source": self.source.as_str(),
            "task_id": self.task_id.map(|id| id.to_string()),
            "extension_id": self.extension_id,
            "record_id": self.record_id,
            "recurrence": self.recurrence,
            "excluded_dates": recurrence::excluded(&self.excluded_dates)
                .iter()
                .map(NaiveDate::to_string)
                .collect::<Vec<_>>(),
            "series_id": self.series_id.map(|id| id.to_string()),
            "original_date": self.original_date.map(|date| date.to_string()),
            "timezone": self.timezone,
            "updated_at": time::json(self.updated_at, zone),
            "tags": tags,
            "record_refs": self.ref_list(),
        });
        // A repeating event's own times, which an occurrence's differ from;
        // null on an event that does not repeat.
        let (starts, ends) = match (self.recurrence.is_some(), self.series_times) {
            (false, _) => (None, None),
            (true, Some((starts, ends))) => (Some(starts), Some(ends)),
            (true, None) => (self.starts_at, self.ends_at),
        };
        out["series_starts_at"] = json!(at(starts));
        out["series_ends_at"] = json!(at(ends));
        // Only on a finished event, as below.
        if self.done_start.is_some() {
            out["done_start"] = json!(at(self.done_start));
        }
        if let Some(page) = self.page_id {
            out["page_id"] = json!(page.to_string());
            out["source_anchor"] = json!(self.source_anchor);
        }
        // Only on a feed's events: the API fixtures fix every other event's keys.
        if let Some(feed) = feed {
            out["feed"] = feed.clone();
            out["read_only"] = json!(true);
        }
        // A sealed field the request cannot open is null, never blank.
        if !self.readable() {
            let presence = |s: Option<&str>| s.filter(|s| !params::blank(s)).map(str::to_string);
            out["title"] = json!(presence(self.title.as_deref()));
            out["location"] = json!(presence(self.location.as_deref()));
            out["meeting_url"] = json!(presence(self.meeting_url.as_deref()));
            out["description"] = json!(presence(self.description.as_deref()));
            out["record_refs"] = json!(presence(Some(&self.record_refs)));
            out["ciphertext"] = json!(self.ciphertext);
            out["key_version"] = json!(self.key_version);
        }
        out
    }

    /// `CalendarEvent`'s validations, in order.
    fn validate(&self) -> Result<(), ApiError> {
        let mut errors = Vec::new();
        if !self.sealed() {
            let title = self.title.as_deref().unwrap_or("");
            if params::blank(title) {
                errors.push("Title can't be blank".to_string());
            }
            if title.chars().count() > 300 {
                errors.push("Title is too long (maximum is 300 characters)".to_string());
            }
        }
        if self.source == Source::Feed {
            errors.push(SOURCE_INVALID.to_string());
        }
        if self
            .recurrence
            .as_deref()
            .is_some_and(|r| recurrence::Rule::parse(r).is_none())
        {
            errors.push("Recurrence is not included in the list".to_string());
        }
        let skipped: Vec<&str> = self
            .excluded_dates
            .split(',')
            .filter(|date| !date.is_empty())
            .collect();
        if skipped.len() > EXCLUDED_LIMIT
            || skipped.len() != recurrence::excluded(&self.excluded_dates).len()
        {
            errors.push(format!(
                "Excluded dates must be at most {EXCLUDED_LIMIT} YYYY-MM-DD dates"
            ));
        }
        if self.series_id.is_some() != self.original_date.is_some() {
            errors.push("Series and original date must be given together".to_string());
        }
        if self.series_id.is_some() && self.recurrence.is_some() {
            errors.push("Recurrence must be blank on a changed occurrence".to_string());
        }
        if self
            .timezone
            .as_deref()
            .is_some_and(|z| z.parse::<Tz>().is_err())
        {
            errors.push("Timezone is not a known timezone".to_string());
        }
        if self.extension_id.as_deref().is_some_and(|e| !routable(e)) {
            errors.push("Extension is invalid".to_string());
        }
        if self
            .record_id
            .as_deref()
            .is_some_and(|r| !tasks::valid_record_id(r))
        {
            errors.push("Record is invalid".to_string());
        }
        // A value that did not parse was assigned as none.
        if self.starts_at.is_none() {
            errors.push("Starts at is missing or not a time".to_string());
        }
        if self.ends_at.is_none() {
            errors.push("Ends at is missing or not a time".to_string());
        }
        if self.all_day.is_none() {
            errors.push("All day must be true or false".to_string());
        }
        if let (Some(starts), Some(ends)) = (self.starts_at, self.ends_at)
            && ends <= starts
        {
            errors.push("Ends at must be after the start".to_string());
        }
        let refs = self.ref_list();
        if !self.sealed()
            && (refs.len() > tasks::REF_LIMIT || refs.iter().any(|r| !tasks::valid_ref(r)))
        {
            errors.push(format!(
                "Record refs must be at most {} \"<extension>/<record id>\" links",
                tasks::REF_LIMIT
            ));
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// Whether a field `Sealed` keeps in the ciphertext changed.
    fn sealed_field_changed(&self, before: Option<&Event>) -> bool {
        match before {
            Some(b) => {
                b.title != self.title
                    || b.location != self.location
                    || b.meeting_url != self.meeting_url
                    || b.description != self.description
                    || b.record_refs != self.record_refs
            }
            None => {
                self.title.is_some()
                    || self.location.is_some()
                    || self.meeting_url.is_some()
                    || self.description.is_some()
                    || !self.record_refs.is_empty()
            }
        }
    }

    /// `event_params` assigned to the event; answers the tag names when
    /// the request set them.
    fn assign(&mut self, params: &Params, zone: Tz) -> Result<Option<String>, ApiError> {
        let p: EventPatch = params.parse()?;
        p.title.set(&mut self.title);
        if let Some(timezone) = p.timezone.sent() {
            self.timezone = params::filled(timezone).map(|z| zones::iana(&z).to_string());
        }
        if self.timezone.is_none() {
            self.timezone = Some(zone.name().to_string());
        }
        // Times without an offset are on the event's wall clock.
        let zone = self
            .timezone
            .as_deref()
            .and_then(|z| z.parse().ok())
            .unwrap_or(zone);
        // A time that does not parse is assigned as none, which validation refuses.
        let at =
            |sent: Option<String>| params::filled(sent).and_then(|t| time::parse_time(&t, zone));
        if let Some(starts) = p.starts_at.sent() {
            self.starts_at = at(starts);
        }
        if let Some(ends) = p.ends_at.sent() {
            self.ends_at = at(ends);
        }
        p.all_day.set(&mut self.all_day);
        p.location.set(&mut self.location);
        p.meeting_url.set(&mut self.meeting_url);
        p.description.set(&mut self.description);
        if let Some(recurrence) = p.recurrence.sent() {
            self.recurrence = params::filled(recurrence);
        }
        if let Some(skipped) = p.excluded_dates.sent() {
            let mut dates: Vec<String> = match skipped {
                Some(Dates::List(dates)) => dates,
                Some(Dates::Joined(dates)) => dates.split(',').map(str::to_string).collect(),
                None => Vec::new(),
            };
            dates = dates
                .iter()
                .map(|date| params::strip(date).to_string())
                .filter(|date| !date.is_empty())
                .collect();
            dates.sort();
            dates.dedup();
            self.excluded_dates = dates.join(",");
        }
        if let Some(id) = p.series_id.sent() {
            self.series_id = id.and_then(|id| Uuid::parse_str(&id).ok());
        }
        if let Some(date) = p.original_date.sent() {
            self.original_date = date.and_then(|date| time::parse_date(&date));
        }
        if let Some(start) = p.done_start.sent() {
            self.done_start = at(start);
        }
        if let Some(sent) = p.record_refs {
            self.record_refs = tasks::clean_refs(&sent).join(",");
        }
        // `tags` wins over `tag_names`.
        Ok(match p.tags {
            Some(names) => Some(names.join(",")),
            None => p.tag_names.sent().map(Option::unwrap_or_default),
        })
    }
}

/// What an event write may set.
#[derive(Deserialize, Default)]
#[serde(default)]
struct EventPatch {
    title: Patch<String>,
    timezone: Patch<String>,
    starts_at: Patch<String>,
    ends_at: Patch<String>,
    all_day: Patch<bool>,
    location: Patch<String>,
    meeting_url: Patch<String>,
    description: Patch<String>,
    recurrence: Patch<String>,
    excluded_dates: Patch<Dates>,
    series_id: Patch<String>,
    original_date: Patch<String>,
    done_start: Patch<String>,
    record_refs: Option<Vec<String>>,
    tags: Option<Vec<String>>,
    tag_names: Patch<String>,
}

/// The extension record a REST write links an event to; `extension_id`
/// is read only when the event is made.
#[derive(Deserialize, Default)]
#[serde(default)]
struct LinkParams {
    extension_id: Option<String>,
    record_id: Patch<String>,
}

impl Event {
    /// Puts the links that the writer left as they read them back as `before`
    /// has them stored (`Merges::unfollow`).
    async fn keep_links(
        &mut self,
        conn: &mut PgConnection,
        account: Uuid,
        before: &Event,
    ) -> Result<(), sqlx::Error> {
        if self.record_refs == before.record_refs && self.record_id == before.record_id {
            return Ok(());
        }
        let merges = identity::standing(conn, account).await?;
        let mut refs = self.ref_list();
        identity::unfollow_refs(&merges, &before.ref_list(), &mut refs);
        self.record_refs = refs.join(",");
        if let (Some(now), Some(was)) = (&self.record_id, &before.record_id)
            && now == merges.kept(was)
        {
            self.record_id.clone_from(&before.record_id);
        }
        Ok(())
    }
}

/// Skipped dates as a list, or joined with commas.
#[derive(Deserialize)]
#[serde(untagged)]
enum Dates {
    List(Vec<String>),
    Joined(String),
}

/// The collection calendar events are sealed under.
const SEALED: &str = "calendar_events";
const SEALED_FIELDS: &[&str] = &[
    "title",
    "location",
    "meeting_url",
    "description",
    "record_refs",
];

/// The names of the fields `after` changes from `before`. Of an event
/// whose text is sealed, a change to that text is named `encrypted_text`
/// alone.
fn changed_fields(before: &Event, after: &Event) -> Vec<&'static str> {
    let sealed = before.ciphertext.is_some() || after.ciphertext.is_some();
    [
        ("title", before.title != after.title),
        ("starts_at", before.starts_at != after.starts_at),
        ("ends_at", before.ends_at != after.ends_at),
        ("all_day", before.all_day != after.all_day),
        ("location", before.location != after.location),
        ("meeting_url", before.meeting_url != after.meeting_url),
        ("description", before.description != after.description),
        ("record_refs", before.record_refs != after.record_refs),
        ("recurrence", before.recurrence != after.recurrence),
        (
            "excluded_dates",
            before.excluded_dates != after.excluded_dates,
        ),
        ("timezone", before.timezone != after.timezone),
        ("done_start", before.done_start != after.done_start),
        ("encrypted_text", before.ciphertext != after.ciphertext),
    ]
    .into_iter()
    .filter(|(name, changed)| *changed && !(sealed && SEALED_FIELDS.contains(name)))
    .map(|(name, _)| name)
    .collect()
}

/// `save!` with `Taggable` and `Sealed` callbacks; `before` is `None` for a
/// new event, and `client_sealed` when a device sent the text sealed.
/// Logs the change and answers the saved event, opened with `keys`.
#[allow(clippy::too_many_arguments)]
async fn save(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    keys: Option<&Keys>,
    before: Option<&Event>,
    event: Event,
    client_sealed: bool,
    tag_names: Option<String>,
) -> Result<Event, ApiError> {
    // Tags are made when assigned, before the save runs its checks.
    let tag_ids = match &tag_names {
        Some(names) => {
            Some(tags::find_or_create(conn, changes, account, &tags::split(names)).await?)
        }
        None => None,
    };
    let current = sealed::current_version(conn, account, SEALED).await?;
    let sealing = event.sealable() && current.is_some();
    let sealed_field_changed = event.sealed_field_changed(before);
    // `require_key_for_sealed_change`; `seal_fields` then seals the text
    // under the current key.
    let mut seal_under = None;
    if !client_sealed && sealed_field_changed && (event.sealed() || sealing) {
        let version = current.and_then(|v| i32::try_from(v).ok());
        if !keys.is_some_and(|keys| keys.holds(version)) {
            return Err(locked(&sealed::locked_message(SEALED)));
        }
        seal_under = version.filter(|_| sealing);
    }
    if let (Some(before), Some(ids)) = (before, &tag_ids) {
        if tags::repeats(ids) {
            return Err(params::invalid(&["Tag has already been taken".to_string()]));
        }
        if tags::replace(conn, changes, account, "CalendarEvent", before.id, ids).await? {
            changes.updated("CalendarEvent", before.id);
        }
    }
    if client_sealed {
        let problem = if event.sealable() {
            sealed::ciphertext_problem(
                SEALED,
                current,
                event.ciphertext.as_deref().unwrap_or_default(),
                event.key_version.unwrap_or_default(),
            )?
        } else {
            sealed::ciphertext_problem(SEALED, None, "", 0)?
        };
        if let Some(problem) = problem {
            return Err(params::invalid(&[problem]));
        }
    }
    event.validate()?;
    if before.is_none() && tag_ids.as_deref().is_some_and(tags::repeats) {
        return Err(params::invalid(&["Taggings is invalid".to_string()]));
    }
    // What the columns get: the text sealed, or an event this request
    // opened keeps its stored columns.
    let mut row = event.columns();
    if let Some(version) = seal_under {
        let refs = event.record_refs.as_str();
        let empty = String::new();
        let text = [
            ("title", event.title.as_ref().unwrap_or(&empty).as_str()),
            (
                "location",
                event.location.as_ref().unwrap_or(&empty).as_str(),
            ),
            (
                "meeting_url",
                event.meeting_url.as_ref().unwrap_or(&empty).as_str(),
            ),
            (
                "description",
                event.description.as_ref().unwrap_or(&empty).as_str(),
            ),
            ("record_refs", refs),
        ];
        row.ciphertext = Some(sealed::seal(keys, SEALED, event.id, version, &text)?);
        row.key_version = Some(version);
        row.set_text(Text::blank());
    }
    let before_columns = before.map(Event::columns);
    let key_changed = match &before_columns {
        Some(before) => {
            before.ciphertext != row.ciphertext || before.key_version != row.key_version
        }
        None => row.ciphertext.is_some() || row.key_version.is_some(),
    };
    if row.sealable() && (key_changed || sealed_field_changed) {
        let blank = |s: &Option<String>| s.as_deref().is_none_or(str::is_empty);
        let plain = blank(&row.title)
            && blank(&row.location)
            && blank(&row.meeting_url)
            && blank(&row.description)
            && row.record_refs.is_empty();
        sealed::match_current_key(
            conn,
            account,
            SEALED,
            row.ciphertext.as_deref(),
            row.key_version,
            plain,
        )
        .await?;
    }
    let mut saved = write(
        conn,
        changes,
        account,
        before_columns.as_ref(),
        row,
        tag_ids,
    )
    .await?;
    saved.open(keys);
    Ok(saved)
}

/// The insert or update `save!` runs, as the columns hold the event.
async fn write(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    before: Option<&Event>,
    event: Event,
    tag_ids: Option<Vec<Uuid>>,
) -> Result<Event, ApiError> {
    // Columns that cannot hold null.
    let (Some(title), Some(starts_at), Some(ends_at), Some(all_day)) =
        (&event.title, event.starts_at, event.ends_at, event.all_day)
    else {
        return Err(ApiError::internal());
    };
    let now = time::now();
    let saved = match before {
        None => {
            let row = sqlx::query(&format!(
                "INSERT INTO calendar_events (id, account_id, task_id, title, starts_at, ends_at, \
                 all_day, location, meeting_url, source, extension_id, record_id, recurrence, \
                 record_refs, ciphertext, key_version, created_at, updated_at, timezone, \
                 description, excluded_dates, series_id, original_date, done_start) \
                 VALUES ($15, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $16, $17, \
                 $14, $14, $18, $19, $20, $21, $22, $23) RETURNING {COLUMNS}"
            ))
            .bind(account)
            .bind(event.task_id)
            .bind(title)
            .bind(starts_at)
            .bind(ends_at)
            .bind(all_day)
            .bind(&event.location)
            .bind(&event.meeting_url)
            .bind(event.source.as_str())
            .bind(&event.extension_id)
            .bind(&event.record_id)
            .bind(&event.recurrence)
            .bind(&event.record_refs)
            .bind(now)
            .bind(event.id)
            .bind(&event.ciphertext)
            .bind(event.key_version)
            .bind(&event.timezone)
            .bind(&event.description)
            .bind(&event.excluded_dates)
            .bind(event.series_id)
            .bind(event.original_date)
            .bind(event.done_start)
            .fetch_one(&mut *conn)
            .await?;
            let saved = Event::from_row(&row)?;
            tags::replace(
                conn,
                changes,
                account,
                "CalendarEvent",
                saved.id,
                tag_ids.as_deref().unwrap_or_default(),
            )
            .await?;
            // An event that replaces one occurrence starts with what each
            // member chose for the repeating event.
            if let Some(series) = saved.series_id {
                reminders::take_over(conn, account, &[series], saved.id).await?;
            }
            changes.created("CalendarEvent", saved.id);
            saved
        }
        Some(before) => {
            // An update is logged even when nothing changed.
            if event == *before {
                changes.resaved("CalendarEvent", event.id);
                return Ok(event);
            }
            changes.updated("CalendarEvent", event.id);
            changes.changed_fields("CalendarEvent", event.id, &changed_fields(before, &event));
            let row = sqlx::query(&format!(
                "UPDATE calendar_events SET title = $2, starts_at = $3, ends_at = $4, all_day = $5, \
                 location = $6, meeting_url = $7, recurrence = $8, record_id = $9, record_refs = $10, \
                 updated_at = $11, ciphertext = $12, key_version = $13, timezone = $14, \
                 description = $15, excluded_dates = $16, series_id = $17, original_date = $18, \
                 done_start = $19 \
                 WHERE id = $1 RETURNING {COLUMNS}"
            ))
            .bind(event.id)
            .bind(title)
            .bind(starts_at)
            .bind(ends_at)
            .bind(all_day)
            .bind(&event.location)
            .bind(&event.meeting_url)
            .bind(&event.recurrence)
            .bind(&event.record_id)
            .bind(&event.record_refs)
            .bind(now)
            .bind(&event.ciphertext)
            .bind(event.key_version)
            .bind(&event.timezone)
            .bind(&event.description)
            .bind(&event.excluded_dates)
            .bind(event.series_id)
            .bind(event.original_date)
            .bind(event.done_start)
            .fetch_one(&mut *conn)
            .await?;
            Event::from_row(&row)?
        }
    };
    Ok(saved)
}

async fn serialize_all(
    conn: &mut PgConnection,
    account: Uuid,
    events: &[Event],
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let ids: Vec<Uuid> = events.iter().map(|e| e.id).collect();
    let names = tags::names(conn, "CalendarEvent", &ids).await?;
    let mut feed_ids: Vec<Uuid> = events.iter().filter_map(|e| e.feed_id).collect();
    feed_ids.sort_unstable();
    feed_ids.dedup();
    let feeds = crate::integrations::feeds::labels(conn, &feed_ids).await?;
    let merges = identity::standing(conn, account).await?;
    Ok(events
        .iter()
        .map(|e| {
            let mut event = e.json(
                zone,
                names.get(&e.id).cloned().unwrap_or_default(),
                e.feed_id.and_then(|id| feeds.get(&id)),
            );
            follow_event(&merges, &mut event);
            event
        })
        .collect())
}

/// The events as the REST API answers them: with `google_sync` while the
/// workspace sends its events to Google Calendar, and `reminder` where `user`
/// chose one.
async fn answer_all(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    events: &[Event],
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let ids: Vec<Uuid> = events.iter().map(|e| e.id).collect();
    let states = google::events::states(conn, &ids).await?;
    let mut out = serialize_all(conn, account, events, zone).await?;
    for (value, id) in out.iter_mut().zip(&ids) {
        if let Some(state) = states.get(id) {
            value["google_sync"] = json!(state);
        }
    }
    reminders::show_choices(conn, user, &mut out).await?;
    Ok(out)
}

async fn answer(
    conn: &mut PgConnection,
    ids: (Uuid, Uuid),
    event: &Event,
    zone: Tz,
) -> Result<Value, sqlx::Error> {
    Ok(answer_all(conn, ids, std::slice::from_ref(event), zone)
        .await?
        .remove(0))
}

async fn serialize(
    conn: &mut PgConnection,
    account: Uuid,
    event: &Event,
    zone: Tz,
) -> Result<Value, sqlx::Error> {
    Ok(
        serialize_all(conn, account, std::slice::from_ref(event), zone)
            .await?
            .remove(0),
    )
}

fn events(rows: &[PgRow]) -> Result<Vec<Event>, sqlx::Error> {
    rows.iter().map(Event::from_row).collect()
}

/// The event as a webhook sends it, in UTC; `None` once it is gone.
pub(crate) async fn webhook_record(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    let Some(row) = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let event = serialize(conn, account, &Event::from_row(&row)?, Tz::UTC).await?;
    Ok(Some(event.to_string()))
}

/// The extension an extension's own token makes and changes events as.
fn token_extension(ctx: &EventCtx) -> Option<String> {
    ctx.session.token_extension_id().map(str::to_string)
}

/// `writable_events.find(id)`: an extension's token reaches only its own.
async fn find(conn: &mut PgConnection, ctx: &EventCtx, id: &str) -> Result<Event, ApiError> {
    find_in(conn, ctx.account.id, id, token_extension(ctx), "").await
}

/// [`find`], locking the event until the transaction ends: a write saves
/// the whole row, and Google's changes may be read in at the same time.
async fn find_for_update(
    conn: &mut PgConnection,
    ctx: &EventCtx,
    id: &str,
) -> Result<Event, ApiError> {
    find_in(conn, ctx.account.id, id, token_extension(ctx), "FOR UPDATE").await
}

/// The event `id` of `account`, and of `extension` when given.
async fn find_in(
    conn: &mut PgConnection,
    account: Uuid,
    id: &str,
    extension: Option<String>,
    lock: &'static str,
) -> Result<Event, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND id = $2 \
         AND ($3::text IS NULL OR extension_id = $3) {lock}"
    ))
    .bind(account)
    .bind(id)
    .bind(extension)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Event::from_row(&row)?)
}

/// `Api::V1::ExtensionRecordsController::UUID`: the hyphenated form only.
fn uuid_text(text: &str) -> Option<Uuid> {
    let well_formed = text.len() == 36
        && text.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    well_formed.then(|| Uuid::parse_str(text).ok()).flatten()
}

/// The calendar events keys the request's aqm_ token carries.
async fn ring(conn: &mut PgConnection, ctx: &EventCtx) -> Result<Option<Keys>, ApiError> {
    sealed::keys(conn, KeySource::Token(&ctx.session), ctx.account.id, SEALED).await
}

/// `assign_sealed`: a ciphertext a device sealed replaces the text fields.
/// Answers whether the request sent one.
fn assign_sealed(event: &mut Event, params: &Params) -> Result<bool, ApiError> {
    let Some((ciphertext, version)) = sealed::client_ciphertext(params, SEALED_FIELDS)? else {
        return Ok(false);
    };
    event.ciphertext = Some(ciphertext);
    event.key_version = Some(version);
    event.stored = None;
    event.set_text(Text::blank());
    Ok(true)
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct IndexParams {
    extension_id: Option<String>,
    record_id: Option<String>,
    id: Option<String>,
    series_id: Option<String>,
    reference: Option<String>,
    tag: Option<String>,
}

/// `GET /calendar_events`: an extension's events (its token's, or the
/// `extension_id` asked for), the events that replace single occurrences of
/// the repeating event `series_id`, the plain events linking `reference`,
/// or the events carrying `tag`; newest first.
async fn index(
    ctx: EventCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Vec<Value>>, ApiError> {
    let account = ctx.account.id;
    let p: IndexParams = params.parse()?;
    let mut conn = state.pool.acquire().await?;
    let extension = token_extension(&ctx).or_else(|| params::filled(p.extension_id));
    let merges = identity::standing(&mut conn, account).await?;
    let shown = shown(&mut conn, account, "id").await?;
    let own = extension.is_some();
    let found = if let Some(extension) = extension {
        // Those of one record are all listed, so that its extension can change
        // or delete each: the record's own first.
        let of = params::filled(p.record_id).map(|id| merges.group(&id));
        let shown = if of.is_some() { "" } else { &shown };
        sqlx::query(&format!(
            "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND extension_id = $2 \
             AND ($3::text[] IS NULL OR record_id = ANY($3)) AND ($4::uuid IS NULL OR id = $4) \
             {shown} ORDER BY record_id IS DISTINCT FROM ($3::text[])[1], starts_at DESC \
             LIMIT {LIMIT}"
        ))
        .bind(account)
        .bind(extension)
        .bind(of)
        .bind(uuid_text(p.id.as_deref().unwrap_or_default()))
        .fetch_all(&mut *conn)
        .await?
    } else if let Some(series) = params::filled(p.series_id) {
        sqlx::query(&format!(
            "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND series_id = $2 \
             ORDER BY starts_at DESC LIMIT {LIMIT}"
        ))
        .bind(account)
        .bind(uuid_text(&series))
        .fetch_all(&mut *conn)
        .await?
    } else if let Some(reference) = params::filled(p.reference) {
        sqlx::query(&format!(
            "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 \
             AND (ciphertext IS NULL OR ciphertext = '') \
             AND string_to_array(record_refs, ',') && $2::text[] {shown} \
             ORDER BY starts_at DESC LIMIT {LIMIT}"
        ))
        .bind(account)
        .bind(merges.links(&reference))
        .fetch_all(&mut *conn)
        .await?
    } else {
        let Some(tag) = params::filled(p.tag) else {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "tag or extension_id is required",
            ));
        };
        let tag: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM tags WHERE account_id = $1 AND name = $2")
                .bind(account)
                .bind(tags::normalize(&tag))
                .fetch_optional(&mut *conn)
                .await?;
        let Some(tag) = tag else {
            return Ok(Json(Vec::new()));
        };
        sqlx::query(&format!(
            "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND id IN \
             (SELECT taggable_id FROM taggings WHERE tag_id = $2 AND taggable_type = 'CalendarEvent') \
             {shown} \
             ORDER BY starts_at DESC LIMIT {LIMIT}"
        ))
        .bind(account)
        .bind(tag)
        .fetch_all(&mut *conn)
        .await?
    };
    let mut found = events(&found)?;
    let keys = ring(&mut conn, &ctx).await?;
    found.iter_mut().for_each(|e| e.open(keys.as_ref()));
    let mut answer = answer_all(&mut conn, (account, ctx.user.id), &found, ctx.zone).await?;
    // As an extension's records say it (`Record::add_stored`).
    if own {
        for (json, event) in answer.iter_mut().zip(&found) {
            if json["record_id"].as_str() != event.record_id.as_deref() {
                json["stored"] = json!({ "record_id": event.record_id });
            }
        }
    }
    Ok(Json(answer))
}

async fn show(
    ctx: EventCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let keys = ring(&mut conn, &ctx).await?;
    let mut event = find(&mut conn, &ctx, &id).await?;
    event.open(keys.as_ref());
    Ok(Json(
        answer(&mut conn, (ctx.account.id, ctx.user.id), &event, ctx.zone).await?,
    ))
}

/// `POST /calendar_events`: an event from Aquamarine, made as the token's
/// extension when an extension's token sends it. A device may pick the
/// event's `id`, and must when it sends a ciphertext; a repeat of a create
/// answers the event it made with 200.
async fn create(
    ctx: EventCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let account = ctx.account.id;
    let id = client_ids::requested(&params)?;
    if id.is_none() && params.present("ciphertext") {
        return Err(params::bad_request());
    }
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    if let Some(id) = id
        && client_ids::made(&mut tx, "calendar_events", account, id).await?
    {
        let mut event = find(&mut tx, &ctx, &id.to_string()).await?;
        event.open(keys.as_ref());
        return Ok((
            StatusCode::OK,
            Json(answer(&mut tx, (ctx.account.id, ctx.user.id), &event, ctx.zone).await?),
        ));
    }
    let reminder = Choice::sent(&params)?;
    let mut event = Event::new();
    if let Some(id) = id {
        event.id = id;
    }
    let tag_names = event.assign(&params, ctx.zone)?;
    let link: LinkParams = params.parse()?;
    event.extension_id = token_extension(&ctx).or_else(|| params::filled(link.extension_id));
    event.record_id = params::filled(link.record_id.sent().flatten());
    let client_sealed = assign_sealed(&mut event, &params)?;
    let mut changes = Changes::new(account);
    let event = save(
        &mut tx,
        &mut changes,
        account,
        keys.as_ref(),
        None,
        event,
        client_sealed,
        tag_names,
    )
    .await?;
    client_ids::keep_outside_from(&mut tx, "calendar_events", account, event.id, &params).await?;
    let from = client_ids::made_from(&params);
    reminders::take_over(&mut tx, account, &from, event.id).await?;
    Choice::keep(reminder, &mut tx, (account, ctx.user.id), event.id).await?;
    let events = changes.save(&mut tx).await?;
    let body = answer(&mut tx, (ctx.account.id, ctx.user.id), &event, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(body)))
}

/// `PATCH` and `PUT /calendar_events/:id`. With `base_updated_at`, an event
/// saved since then is refused with 409 and the event as it is now.
async fn update(
    ctx: EventCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let account = ctx.account.id;
    let base = base_updated_at(&params, ctx.zone)?;
    let reminder = Choice::sent(&params)?;
    let mut tx = state.pool.begin().await?;
    let keys = ring(&mut tx, &ctx).await?;
    let mut before = find_for_update(&mut tx, &ctx, &id).await?;
    before.writable()?;
    before.open(keys.as_ref());
    if base.is_some_and(|base| changed_since(before.updated_at, base)) {
        let current = answer(&mut tx, (ctx.account.id, ctx.user.id), &before, ctx.zone).await?;
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({
                "error": "This event changed since base_updated_at.",
                "event": current,
            }),
        ));
    }
    let mut event = before.clone();
    let tag_names = event.assign(&params, ctx.zone)?;
    let link: LinkParams = params.parse()?;
    if let Some(record) = link.record_id.sent() {
        event.record_id = params::filled(record);
    }
    event.keep_links(&mut tx, account, &before).await?;
    let client_sealed = assign_sealed(&mut event, &params)?;
    let mut changes = Changes::new(account);
    let event = save(
        &mut tx,
        &mut changes,
        account,
        keys.as_ref(),
        Some(&before),
        event,
        client_sealed,
        tag_names,
    )
    .await?;
    Choice::keep(reminder, &mut tx, (account, ctx.user.id), event.id).await?;
    let events = changes.save(&mut tx).await?;
    let body = answer(&mut tx, (ctx.account.id, ctx.user.id), &event, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

async fn destroy(
    ctx: EventCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let event = find_for_update(&mut tx, &ctx, &id).await?;
    event.writable()?;
    let mut changes = Changes::new(ctx.account.id);
    deleted_items::keep(&mut tx, &mut changes, deleted_items::EVENT, event.id).await?;
    delete(&mut tx, &mut changes, ctx.account.id, event.id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /calendar_events/:id/restore`: brings a deleted event back, with the
/// events that replaced single occurrences of it, for who may delete it.
async fn restore(
    ctx: EventCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(ctx.account.id);
    let extension = token_extension(&ctx);
    let extension = extension.as_deref();
    let left_out =
        deleted_items::restore(&mut tx, &mut changes, deleted_items::EVENT, &id, extension).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(left_out.answer())
}

/// `account.calendar_events.create!(event_params)`, with the source and
/// task a restored event keeps; `keys` seal its text in an end-to-end
/// encrypted calendar.
pub(crate) async fn create_event(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    zone: Tz,
    params: &Params,
    kept: Option<(String, Option<Uuid>)>,
    keys: Option<&Keys>,
) -> Result<Value, ApiError> {
    let mut event = Event::new();
    let tag_names = event.assign(params, zone)?;
    if let Some((source, task_id)) = kept {
        event.source =
            Source::parse(&source).ok_or_else(|| params::invalid(&[SOURCE_INVALID.to_string()]))?;
        event.task_id = task_id;
    }
    let event = save(conn, changes, account, keys, None, event, false, tag_names).await?;
    Ok(serialize(conn, account, &event, zone).await?)
}

/// Event `id` as [`create_event`] answered it.
pub(crate) async fn created_event(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    id: Uuid,
) -> Result<Value, ApiError> {
    let event = find_in(conn, account, &id.to_string(), None, "").await?;
    Ok(serialize(conn, account, &event, zone).await?)
}

/// `McpWorkspace#create_sealed_event`: an event whose text the app sealed
/// under `id`; `params` holds no sealed field.
pub(crate) async fn create_sealed_event(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    zone: Tz,
    params: &Params,
    (id, ciphertext, key_version): (Uuid, String, i32),
) -> Result<Value, ApiError> {
    let mut event = Event::new();
    let tag_names = event.assign(params, zone)?;
    event.id = id;
    let sealed = Params(Map::from_iter([
        ("ciphertext".to_string(), Value::String(ciphertext)),
        ("key_version".to_string(), Value::from(key_version)),
    ]));
    assign_sealed(&mut event, &sealed)?;
    let event = save(conn, changes, account, None, None, event, true, tag_names).await?;
    Ok(serialize(conn, account, &event, zone).await?)
}

/// `account.calendar_events.find(id).update!(event_params)`, opening a
/// sealed event with `keys` as the REST controller does.
pub(crate) async fn update_event(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    zone: Tz,
    id: &str,
    params: &Params,
    keys: Option<&Keys>,
) -> Result<Value, ApiError> {
    let mut before = find_in(conn, account, id, None, "FOR UPDATE").await?;
    before.writable()?;
    before.open(keys);
    let mut event = before.clone();
    let tag_names = event.assign(params, zone)?;
    event.keep_links(conn, account, &before).await?;
    let event = save(
        conn,
        changes,
        account,
        keys,
        Some(&before),
        event,
        false,
        tag_names,
    )
    .await?;
    Ok(serialize(conn, account, &event, zone).await?)
}

/// Before the workspace's time zone changes from `was`: its all-day events with
/// no zone of their own were saved as days there, and would be parts of two days
/// in another zone. A feed's get the new one when it is read again.
pub(crate) async fn keep_days(
    conn: &mut PgConnection,
    account: Uuid,
    was: Tz,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE calendar_events SET timezone = $2 \
         WHERE account_id = $1 AND all_day AND timezone IS NULL",
    )
    .bind(account)
    .bind(was.name())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The end of an event that moves to `starts` and keeps its length. An
/// all-day event keeps its number of days, which a clock change can make
/// longer or shorter.
pub(crate) fn moved_end(
    (from, to): (NaiveDateTime, NaiveDateTime),
    starts: NaiveDateTime,
    all_day: bool,
    zone: Tz,
) -> NaiveDateTime {
    if !all_day {
        return starts + (to - from);
    }
    recurrence::all_day_end((from, to), time::date_in(starts, zone), zone)
}

/// Gives a change of only the start of event `id` the end that keeps the
/// event's length.
pub(crate) async fn keep_length(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    id: &str,
    params: &mut Params,
) -> Result<(), ApiError> {
    let before = find_in(conn, account, id, None, "FOR UPDATE").await?;
    let mut after = before.clone();
    after.assign(params, zone)?;
    let (Some(from), Some(to), Some(starts)) = (before.starts_at, before.ends_at, after.starts_at)
    else {
        return Ok(());
    };
    let zone = recurrence::zone(after.timezone.as_deref(), zone);
    let ends = moved_end((from, to), starts, after.all_day == Some(true), zone);
    params
        .0
        .insert("ends_at".into(), json!(time::json(ends, Tz::UTC)));
    Ok(())
}

/// `account.calendar_events.find(id).destroy!`: answers the event as it
/// was, opened with `keys`.
pub(crate) async fn destroy_event(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    zone: Tz,
    id: &str,
    keys: Option<&Keys>,
) -> Result<Value, ApiError> {
    let mut event = find_in(conn, account, id, None, "FOR UPDATE").await?;
    event.writable()?;
    event.open(keys);
    let body = serialize(conn, account, &event, zone).await?;
    delete(conn, changes, account, event.id).await?;
    Ok(body)
}

/// Makes the events that replace single occurrences of the repeating event
/// `id` events of their own, so deleting it leaves them.
pub(crate) async fn keep_changed(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    id: &str,
) -> Result<(), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let kept: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE calendar_events SET series_id = NULL, original_date = NULL, \
         updated_at = now() AT TIME ZONE 'utc' \
         WHERE account_id = $1 AND series_id = $2 RETURNING id",
    )
    .bind(account)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for id in kept {
        changes.updated("CalendarEvent", id);
    }
    Ok(())
}

/// Makes the event `id` replace the occurrence of `series` on `date` again;
/// false when the event is gone.
pub(crate) async fn replace_occurrence(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    id: Uuid,
    series: Uuid,
    date: NaiveDate,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE calendar_events SET series_id = $3, original_date = $4, \
         updated_at = now() AT TIME ZONE 'utc' \
         WHERE account_id = $1 AND id = $2",
    )
    .bind(account)
    .bind(id)
    .bind(series)
    .bind(date)
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() > 0 {
        changes.updated("CalendarEvent", id);
    }
    Ok(done.rows_affected() > 0)
}

/// Deletes an event and, with a repeating one, the events that replace
/// single occurrences of it.
async fn delete(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let mut ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM calendar_events WHERE account_id = $1 AND series_id = $2",
    )
    .bind(account)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    ids.push(id);
    for id in ids {
        tags::remove_all(conn, "CalendarEvent", id).await?;
        erase(conn, changes, id).await?;
    }
    Ok(())
}

/// Deletes the one event `id`, whose tags are gone.
pub(super) async fn erase(
    conn: &mut PgConnection,
    changes: &mut Changes,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let title: Option<Option<String>> = sqlx::query_scalar(
        "DELETE FROM calendar_events WHERE id = $1 \
         RETURNING CASE WHEN ciphertext IS NULL THEN title END",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    changes.deleted("CalendarEvent", id);
    changes.was_called("CalendarEvent", id, title.flatten());
    Ok(())
}

/// SQL for a list of events, whose id is `column`, that leaves out what would
/// show twice: an all-day yearly event, such as a birthday, that an extension
/// made for a record that a merge hides, when it made one with the same rule
/// for the kept record. When it made none for that one, those of one hidden record
/// show. Empty without merges.
pub(crate) async fn shown(
    conn: &mut PgConnection,
    account: Uuid,
    column: &str,
) -> Result<String, sqlx::Error> {
    let merges = identity::standing(conn, account).await?;
    if merges.is_empty() {
        return Ok(String::new());
    }
    let mut made: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, record_id, recurrence FROM calendar_events WHERE account_id = $1 AND all_day \
         AND recurrence IS NOT NULL AND extension_id IS NOT NULL AND record_id = ANY($2)",
    )
    .bind(account)
    .bind(merges.ids().into_iter().collect::<Vec<_>>())
    .fetch_all(conn)
    .await?;
    made.retain(|(.., rule)| {
        recurrence::Rule::parse(rule).is_some_and(|rule| rule.freq == Freq::Yearly)
    });
    let mut first: HashMap<(&str, &str), (bool, &str)> = HashMap::new();
    for (_, record, rule) in &made {
        let kept = merges.kept(record);
        let place = (record != kept, record.as_str());
        let first = first.entry((kept, rule)).or_insert(place);
        *first = place.min(*first);
    }
    let twice: Vec<String> = made
        .iter()
        .filter(|(_, record, rule)| first[&(merges.kept(record), rule.as_str())].1 != record)
        .map(|(id, ..)| id.to_string())
        .collect();
    if twice.is_empty() {
        return Ok(String::new());
    }
    Ok(format!(
        "AND {column} <> ALL('{{{}}}'::uuid[])",
        twice.join(",")
    ))
}

/// [`occurring_in`] `from..to` as the API answers it, at most `limit` events,
/// opened with `keys`. Its times and days are in `zone`; an event without a
/// zone is in `home`.
pub(crate) async fn occurring_json(
    conn: &mut PgConnection,
    account: Uuid,
    (from, to): (NaiveDateTime, NaiveDateTime),
    (zone, home): (Tz, Tz),
    limit: usize,
    keys: Option<&Keys>,
) -> Result<Vec<Value>, sqlx::Error> {
    let span = Span {
        from,
        to,
        zone,
        home,
    };
    let mut found = occurring_in(conn, account, span, home).await?;
    found.truncate(limit);
    found.iter_mut().for_each(|e| e.open(keys));
    serialize_all(conn, account, &found, zone).await
}

/// The record refs of the one timed event on at `at` that isn't a task's
/// block. `None` with no such event or several; a sealed one isn't counted.
pub(crate) async fn meeting_refs(
    conn: &mut PgConnection,
    account: Uuid,
    at: NaiveDateTime,
    zone: Tz,
) -> Result<Option<String>, sqlx::Error> {
    let mut on = occurring(conn, account, at, at + TimeDelta::microseconds(1), zone).await?;
    on.retain(|e| e.all_day != Some(true) && e.task_id.is_none() && !e.sealed());
    Ok(match &on[..] {
        [event] => Some(event.record_refs.clone()),
        _ => None,
    })
}

/// An event occurrence that starts in a window, as reminders read it.
pub(crate) struct Starting {
    pub(crate) id: Uuid,
    pub(crate) task_id: Option<Uuid>,
    /// The title column: blank on a sealed event.
    pub(crate) title: Option<String>,
    pub(crate) sealed: bool,
    pub(crate) starts_at: NaiveDateTime,
    pub(crate) ends_at: NaiveDateTime,
    pub(crate) all_day: bool,
    pub(crate) repeats: bool,
    pub(crate) done: bool,
}

/// The occurrences of [`occurring`] that start in `from..=to`, unopened.
pub(crate) async fn starting(
    conn: &mut PgConnection,
    account: Uuid,
    (from, to): (NaiveDateTime, NaiveDateTime),
    zone: Tz,
) -> Result<Vec<Starting>, sqlx::Error> {
    Ok(
        occurring(conn, account, from, to + TimeDelta::seconds(1), zone)
            .await?
            .into_iter()
            .filter_map(|e| {
                let starts_at = e.starts_at.filter(|s| (from..=to).contains(s))?;
                Some(Starting {
                    done: e.done(),
                    id: e.id,
                    task_id: e.task_id,
                    sealed: e.sealed(),
                    title: e.title,
                    starts_at,
                    ends_at: e.ends_at.unwrap_or(starts_at),
                    all_day: e.all_day.unwrap_or(false),
                    repeats: e.recurrence.is_some(),
                })
            })
            .collect(),
    )
}

/// The ids of timed events, not tasks' blocks, with an occurrence that ends
/// after `from` and at or before `to`: what an `event_end` workflow start
/// fires for.
pub(crate) async fn ending(
    conn: &mut PgConnection,
    account: Uuid,
    (from, to): (NaiveDateTime, NaiveDateTime),
    zone: Tz,
) -> Result<Vec<Uuid>, sqlx::Error> {
    Ok(
        occurring(conn, account, from, to + TimeDelta::seconds(1), zone)
            .await?
            .into_iter()
            .filter(|e| {
                !e.all_day.unwrap_or(false)
                    && e.task_id.is_none()
                    && e.ends_at.is_some_and(|end| from < end && end <= to)
            })
            .map(|e| e.id)
            .collect(),
    )
}

/// [`occurring_in`] `from..to` on the workspace's own clock.
async fn occurring(
    conn: &mut PgConnection,
    account: Uuid,
    from: NaiveDateTime,
    to: NaiveDateTime,
    zone: Tz,
) -> Result<Vec<Event>, sqlx::Error> {
    let span = Span {
        from,
        to,
        zone,
        home: zone,
    };
    occurring_in(conn, account, span, zone).await
}

/// `CalendarEvent.occurring`: the events `span` holds, a repeating one once
/// for each occurrence in it, in start order. An occurrence keeps the
/// event's id with its own times. A timed event without a zone repeats in
/// `zone`.
async fn occurring_in(
    conn: &mut PgConnection,
    account: Uuid,
    span: Span,
    zone: Tz,
) -> Result<Vec<Event>, sqlx::Error> {
    let (from, to) = span.reach();
    let once = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND recurrence IS NULL \
         AND starts_at < $3 AND ends_at > $2 ORDER BY starts_at"
    ))
    .bind(account)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let shown = shown(conn, account, "id").await?;
    let repeating = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM calendar_events WHERE account_id = $1 AND recurrence IS NOT NULL \
         AND starts_at < $2 {shown}"
    ))
    .bind(account)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = events(&once)?;
    out.retain(|e| e.on(&span));
    for event in events(&repeating)? {
        let (Some(starts), Some(ends)) = (event.starts_at, event.ends_at) else {
            continue;
        };
        let all_day = event.all_day == Some(true);
        let fallback = if all_day { span.home } else { zone };
        let own = recurrence::zone(event.timezone.as_deref(), fallback);
        for (start, finish) in recurrence::occurrences(
            event.recurrence.as_deref(),
            &event.excluded_dates,
            (starts, ends),
            all_day,
            (from, to),
            own,
        ) {
            let mut copy = event.clone();
            copy.starts_at = Some(start);
            copy.ends_at = Some(finish);
            copy.series_times = Some((starts, ends));
            if copy.on(&span) {
                out.push(copy);
            }
        }
    }
    out.sort_by_key(|e| (e.starts_at, e.id));
    Ok(out)
}

/// `Week#start`: the week's first day as the workspace sets it.
fn week_start(preferences: &Value, date: NaiveDate) -> NaiveDate {
    let back = if preferences::get(preferences, "week_start") == "sunday" {
        date.weekday().num_days_from_sunday()
    } else {
        date.weekday().num_days_from_monday()
    };
    date - Days::new(back.into())
}

/// `Week#hours`: the work day with an hour either side, within the day.
fn hours(preferences: &Value) -> Vec<i64> {
    let hour = |key| preferences::integer(&preferences::get(preferences, key));
    let from = (hour("work_start") - 1).max(0);
    let to = (hour("work_end") + 1).min(23);
    (from..=to).collect()
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RangeParams {
    zone: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

/// `GET /calendar`: events and tasks per day from `from` to `to`, at most
/// 31 days; without dates, the current week. Days and times are in `zone`
/// when given, else the workspace's zone; an all-day event is on its own days.
async fn calendar(
    ctx: Ctx<CalendarController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let p: RangeParams = params.parse()?;
    let date = |sent: Option<String>| {
        params::filled(sent)
            .map(|d| {
                time::parse_date(&d).ok_or_else(|| {
                    ApiError::new(StatusCode::BAD_REQUEST, "dates must be YYYY-MM-DD")
                })
            })
            .transpose()
    };
    let zone = match params::filled(p.zone) {
        Some(zone) => zones::iana(&zone)
            .parse::<Tz>()
            .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "unknown timezone"))?,
        None => ctx.zone,
    };
    let today = time::today(zone);
    let from = date(p.from)?.unwrap_or_else(|| week_start(&ctx.account.preferences, today));
    let to = date(p.to)?.unwrap_or(from + Days::new(6));
    let to = to.clamp(from, from + Days::new(tasks::MAX_DAYS - 1));
    let ws = Ws::new(&ctx.account, zone);
    let mut conn = state.pool.acquire().await?;
    // The whole range is read once and split by day here: a query per day
    // made a month cost about 200 queries.
    let (range_start, _) = tasks::day_range(from, zone);
    let (_, range_end) = tasks::day_range(to, zone);
    let span = |(from, to)| Span {
        from,
        to,
        zone,
        home: ws.home,
    };
    let range = span((range_start, range_end));
    let range_events = occurring_in(&mut conn, ws.account_id, range, zone).await?;
    let event_json =
        answer_all(&mut conn, (ws.account_id, ctx.user.id), &range_events, zone).await?;
    let scheduled = sqlx::query(&format!(
        "SELECT {} FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND (scheduled_at BETWEEN $2 AND $3 {})",
        tasks::COLUMNS,
        tasks::times::OR_OTHER_IN_RANGE
    ))
    .bind(ws.account_id)
    .bind(range_start)
    .bind(range_end)
    .fetch_all(&mut *conn)
    .await?;
    let due = sqlx::query(&format!(
        "SELECT {} FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND status NOT IN ('done', 'wont_do') AND due_on BETWEEN $2 AND $3 \
         ORDER BY position, created_at",
        tasks::COLUMNS
    ))
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let scheduled = tasks::times::in_range(tasks::rows(&scheduled)?, &ws, (range_start, range_end));
    let due = tasks::rows(&due)?;
    let scheduled_json = tasks::serialize(&mut conn, &ws, &scheduled).await?;
    let due_json = tasks::serialize(&mut conn, &ws, &due).await?;
    let mut days = Vec::new();
    let mut date = from;
    while date <= to {
        let (start, end) = tasks::day_range(date, zone);
        let day_events: Vec<&Value> = range_events
            .iter()
            .zip(&event_json)
            .filter(|(e, _)| e.on(&span((start, end))))
            .map(|(_, json)| json)
            .collect();
        let day_scheduled: Vec<_> = scheduled
            .iter()
            .zip(&scheduled_json)
            .filter(|(t, _)| {
                t.f.scheduled_at
                    .is_some_and(|at| (start..=end).contains(&at))
            })
            .map(|(_, json)| json)
            .collect();
        let day_due: Vec<_> = due
            .iter()
            .zip(&due_json)
            .filter(|(t, _)| {
                // One with a time on its due day is among `scheduled`.
                t.f.due_on == Some(date)
                    && !scheduled.iter().any(|s| {
                        s.id == t.id
                            && s.f
                                .scheduled_at
                                .is_some_and(|at| (start..=end).contains(&at))
                    })
            })
            .map(|(_, json)| json)
            .collect();
        days.push(json!({
            "date": date.to_string(),
            "events": day_events,
            "scheduled": day_scheduled,
            "due": day_due,
        }));
        date = date + Days::new(1);
    }
    Ok(Json(json!({
        "from": from.to_string(),
        "to": to.to_string(),
        "today": today.to_string(),
        "hours": hours(&ctx.account.preferences),
        "days": days,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weeks_start_on_the_workspace_day_and_hours_pad_the_work_day() {
        let thursday = NaiveDate::from_ymd_opt(2026, 11, 12).unwrap();
        assert_eq!(
            week_start(&json!({}), thursday),
            NaiveDate::from_ymd_opt(2026, 11, 9).unwrap()
        );
        assert_eq!(
            week_start(&json!({ "week_start": "sunday" }), thursday),
            NaiveDate::from_ymd_opt(2026, 11, 8).unwrap()
        );
        assert_eq!(hours(&json!({})), (8..=18).collect::<Vec<_>>());
        assert_eq!(
            hours(&json!({ "work_start": "00:30", "work_end": "23:00" })),
            (0..=23).collect::<Vec<_>>()
        );
    }
}
