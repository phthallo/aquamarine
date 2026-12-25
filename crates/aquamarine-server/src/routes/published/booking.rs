//! The booking block of a note published as a booking page: the free
//! times as radio buttons, one collapsible day each, then the visitor's
//! name, email and message. Times are written in the workspace's zone,
//! which the block names, and each carries its UTC instant, which the
//! visitor sends back. `assets/site/booking.js` rewrites them in the
//! visitor's zone and shows one day at a time; without it the days stay
//! collapsible.
use chrono::NaiveDateTime;

use crate::browser::esc;
use crate::public_form::{HONEYPOT_FIELD, booking};
use crate::routes::home::{NoticeKind, notice as notice_line};

/// What the visitor sent last, shown again with what was wrong with it.
#[derive(Default)]
pub(super) struct Entered {
    pub(super) start: String,
    pub(super) name: String,
    pub(super) email: String,
    pub(super) message: String,
    pub(super) errors: Vec<(&'static str, String)>,
}

impl Entered {
    fn error(&self, field: &str) -> Option<&str> {
        self.errors
            .iter()
            .find(|(f, _)| *f == field)
            .map(|(_, message)| message.as_str())
    }

    fn notes(&self, field: &str) -> Notes<'_> {
        Notes {
            error: self.error(field),
            given: None,
        }
    }
}

/// What the block says above the form instead of the times: a request was
/// sent, or the page takes none now.
pub(super) enum Notice {
    Sent(NaiveDateTime, NaiveDateTime),
    Closed,
}

/// The block: the form, or `notice` in its place.
pub(super) fn block(
    action: &str,
    csrf: &str,
    offer: &booking::Offer,
    minutes: i64,
    entered: &Entered,
    notice: Option<&Notice>,
) -> String {
    let heading = format!("Book {minutes} minutes");
    let zone = format!(
        "<p class=\"published-form-note booking-zone\">Times in {}</p>",
        esc(&offer.zone_name())
    );
    match notice {
        Some(Notice::Sent(start, end)) => {
            let (local_start, local_end) = (offer.local(*start), offer.local(*end));
            let sent = notice_line(
                NoticeKind::Done,
                &format!(
                    "<time class=\"booking-on\" datetime=\"{start_at}\">{day}</time>, \
                     <time datetime=\"{start_at}\">{from}</time> to <time datetime=\"{end_at}\">{to}</time>. \
                     The time is held for you until it's accepted or declined.",
                    start_at = start.format(booking::START_FORMAT),
                    end_at = end.format(booking::START_FORMAT),
                    day = esc(&offer.day(local_start.date())),
                    from = esc(&offer.clock(local_start)),
                    to = esc(&offer.clock(local_end)),
                ),
            );
            return format!(
                "<section class=\"published-form published-booking\" aria-labelledby=\"booking-title\">\
                 <h2 id=\"booking-title\">Request sent</h2>\
                 {sent}{zone}\
                 </section>"
            );
        }
        Some(Notice::Closed) => {
            return format!(
                "<section class=\"published-form\" aria-labelledby=\"booking-title\">\
                 <h2 id=\"booking-title\">{heading}</h2>\
                 <p role=\"status\">This page isn't taking requests right now. Try again later.</p>\
                 </section>"
            );
        }
        None => {}
    }
    if offer.days.is_empty() {
        return format!(
            "<section class=\"published-form\" aria-labelledby=\"booking-title\">\
             <h2 id=\"booking-title\">{heading}</h2>\
             <p role=\"status\">No times are free right now. Check back later.</p>{zone}</section>"
        );
    }
    // One closed day per row, the picked or first one open; the script
    // regroups them by the visitor's own days and shows one at a time.
    let picked = offer.days.iter().position(|day| {
        day.starts
            .iter()
            .any(|start| offer.instant(*start) == entered.start)
    });
    let mut times = String::new();
    for (n, day) in offer.days.iter().enumerate() {
        let open = if picked.unwrap_or(0) == n {
            " open"
        } else {
            ""
        };
        times.push_str(&format!(
            "<details class=\"booking-day\"{open}><summary>{}</summary><div class=\"booking-times\">",
            esc(&offer.day(day.date))
        ));
        for start in &day.starts {
            let value = offer.instant(*start);
            let checked = if value == entered.start {
                " checked"
            } else {
                ""
            };
            times.push_str(&format!(
                "<label class=\"booking-time\"><input type=\"radio\" name=\"start\" value=\"{value}\" required{checked}>\
                 <span><time datetime=\"{value}\">{}</time></span></label>",
                esc(&offer.clock(*start))
            ));
        }
        times.push_str("</div></details>");
    }
    let start_error = field_error(entered.error("start"), "booking-start-error");
    format!(
        "<section class=\"published-form published-booking\" aria-labelledby=\"booking-title\">\
         <h2 id=\"booking-title\">{heading}</h2>{zone}\
         <form action=\"{action}\" accept-charset=\"UTF-8\" method=\"post\" novalidate>{csrf}{HONEYPOT_FIELD}\
         <fieldset class=\"booking-days\"{start_described}><legend class=\"sr-only\">Time</legend>{times}{start_error}</fieldset>\
         {name}{email}{message}\
         <button type=\"submit\">Request time</button>\
         </form></section>",
        action = esc(action),
        start_described = described(entered.error("start"), "booking-start-error"),
        name = input(
            "booking-name",
            "name",
            "Name",
            "text",
            &entered.name,
            "autocomplete=\"name\" maxlength=\"80\" required",
            entered.notes("name")
        ),
        email = input(
            "booking-email",
            "email",
            "Email",
            "email",
            &entered.email,
            "autocomplete=\"email\" maxlength=\"254\" required",
            entered.notes("email")
        ),
        message = textarea(
            "booking-message",
            "message",
            "Message (optional)",
            &entered.message,
            booking::MESSAGE_LIMIT,
            entered.notes("message")
        ),
    )
}

fn described(error: Option<&str>, id: &str) -> String {
    if error.is_some() {
        format!(" aria-describedby=\"{id}\"")
    } else {
        String::new()
    }
}

pub(super) fn field_error(error: Option<&str>, id: &str) -> String {
    error.map_or_else(String::new, |message| {
        format!(
            "<p class=\"published-form-error\" id=\"{id}\">{}</p>",
            esc(message)
        )
    })
}

/// The lines under a field: what is wrong with it, and what the visitor sent
/// when its control can't show that.
#[derive(Clone, Copy)]
pub(super) struct Notes<'a> {
    pub(super) error: Option<&'a str>,
    pub(super) given: Option<&'a str>,
}

impl Notes<'_> {
    /// The attributes that tie the control `id` to its lines.
    pub(super) fn attrs(self, id: &str) -> String {
        let (error, given) = (format!("{id}-error"), format!("{id}-given"));
        match (self.error, self.given) {
            (None, None) => String::new(),
            (None, Some(_)) => described(self.given, &given),
            (Some(_), None) => format!(" aria-invalid=\"true\"{}", described(self.error, &error)),
            (Some(_), Some(_)) => format!(
                " aria-invalid=\"true\"{}",
                described(self.error, &format!("{error} {given}"))
            ),
        }
    }

    pub(super) fn html(self, id: &str) -> String {
        let given = self.given.map_or_else(String::new, |given| {
            format!(
                "<p class=\"published-form-given\" id=\"{id}-given\">You sent: {}</p>",
                esc(given)
            )
        });
        field_error(self.error, &format!("{id}-error")) + &given
    }
}

/// A labelled field with its notes under it.
pub(super) fn input(
    id: &str,
    name: &str,
    label: &str,
    kind: &str,
    value: &str,
    attrs: &str,
    notes: Notes,
) -> String {
    format!(
        "<div class=\"published-field\"><label for=\"{id}\">{label}</label>\
         <input id=\"{id}\" name=\"{name}\" type=\"{kind}\" value=\"{value}\" {attrs}{tied}>{notes}</div>",
        label = esc(label),
        value = esc(value),
        tied = notes.attrs(id),
        notes = notes.html(id),
    )
}

/// A labelled text area with its notes under it.
pub(super) fn textarea(
    id: &str,
    name: &str,
    label: &str,
    value: &str,
    max: usize,
    notes: Notes,
) -> String {
    format!(
        "<div class=\"published-field\"><label for=\"{id}\">{label}</label>\
         <textarea id=\"{id}\" name=\"{name}\" rows=\"3\" maxlength=\"{max}\"{tied}>{value}</textarea>{notes}</div>",
        label = esc(label),
        value = esc(value),
        tied = notes.attrs(id),
        notes = notes.html(id),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(days: Vec<booking::Day>) -> booking::Offer {
        booking::Offer {
            zone: chrono_tz::Australia::Sydney,
            twelve_hour: false,
            month_first: false,
            days,
        }
    }

    #[test]
    fn with_no_free_time_the_block_says_so_and_has_no_form() {
        let html = block(
            "/p/meet/book",
            "",
            &offer(vec![]),
            30,
            &Entered::default(),
            None,
        );
        assert!(html.contains("No times are free"));
        assert!(!html.contains("<form"));
    }

    #[test]
    fn without_the_script_times_read_in_the_workspace_zone_and_send_utc() {
        let at = |text| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        let days = vec![
            booking::Day {
                date: at("2026-12-21 00:00").date(),
                starts: vec![at("2026-12-21 10:30")],
            },
            booking::Day {
                date: at("2026-12-22 00:00").date(),
                starts: vec![at("2026-12-22 09:00")],
            },
        ];
        let entered = Entered {
            start: "2026-12-21T22:00Z".into(),
            ..Entered::default()
        };
        let html = block("/p/meet/book", "", &offer(days), 30, &entered, None);
        assert!(html.contains("Times in Australia/Sydney"));
        // Sydney is UTC+11 in December.
        assert!(html.contains(
            "value=\"2026-12-20T23:30Z\" required><span><time datetime=\"2026-12-20T23:30Z\">10:30</time>"
        ));
        // The day holding the picked time is the open one.
        assert!(html.contains("<details class=\"booking-day\"><summary>Mon 21 Dec"));
        assert!(html.contains("<details class=\"booking-day\" open><summary>Tue 22 Dec"));
        assert!(html.contains("value=\"2026-12-21T22:00Z\" required checked>"));

        let sent = Notice::Sent(at("2026-12-20 23:30"), at("2026-12-21 00:00"));
        let html = block(
            "/p/meet/book",
            "",
            &offer(vec![]),
            30,
            &Entered::default(),
            Some(&sent),
        );
        assert!(html.contains(
            "<time class=\"booking-on\" datetime=\"2026-12-20T23:30Z\">Mon 21 Dec</time>"
        ));
        assert!(
            html.contains(">10:30</time> to <time datetime=\"2026-12-21T00:00Z\">11:00</time>")
        );
    }

    #[test]
    fn the_sent_line_is_one_run_of_text() {
        let at = |text| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        let sent = Notice::Sent(at("2026-12-21 05:00"), at("2026-12-21 05:30"));
        let html = block(
            "/p/meet/book",
            "",
            &offer(vec![]),
            30,
            &Entered::default(),
            Some(&sent),
        );
        // The notice is a flex row: its times and the text between them sit
        // in one span, or each would be spaced from the next.
        let line = html
            .split("role=\"status\"><span>")
            .nth(1)
            .and_then(|rest| rest.split("</span></p>").next())
            .unwrap_or_else(|| panic!("no single span in {html}"));
        let mut text = String::new();
        let mut in_tag = false;
        for c in line.chars() {
            match c {
                '<' => in_tag = true,
                '>' => in_tag = false,
                c if !in_tag => text.push(c),
                _ => {}
            }
        }
        assert_eq!(
            text,
            "Mon 21 Dec, 16:00 to 16:30. The time is held for you until it's accepted or declined."
        );
    }
}
