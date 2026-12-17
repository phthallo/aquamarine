//! `GET /accounts`, the workspace picker a browser lands on after signing
//! in, and the forms on it that answer an invitation. The app's own
//! switcher (clients/app/src/screens/workspace_list.tsx) shows the same
//! hints and finds workspaces the same way.
use axum::extract::{Path, State};
use axum::response::Response;
use sqlx::PgConnection;
use uuid::Uuid;

use super::web_app::LAST_WORKSPACE;
use super::{OWNER, accounts, sign_in};
use crate::browser::{Browser, esc, html, redirect};
use crate::params::Params;
use crate::{ApiError, AppState, auth};

/// Past this many workspaces the picker offers a filter, as the app's
/// switcher does.
const FILTER_PAST: usize = 6;

const PLUS: &str = r#"<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>"#;

const NO_INVITATION: &str = "That invitation is no longer open.";

/// A workspace on the picker.
#[derive(Debug, Clone)]
struct Pick {
    id: Uuid,
    name: String,
    set_up: bool,
    /// Someone else's: the person is not its owner.
    shared: bool,
    /// The owner's name, for a shared workspace that has an owner.
    owner: Option<String>,
}

async fn picks(conn: &mut PgConnection, user: Uuid) -> Result<Vec<Pick>, sqlx::Error> {
    let rows: Vec<(Uuid, String, bool, bool, Option<String>)> = sqlx::query_as(
        "SELECT a.id, a.name, a.onboarded_at IS NOT NULL, m.role <> $2, \
         CASE WHEN m.role <> $2 THEN \
           (SELECT u.name FROM memberships o JOIN users u ON u.id = o.user_id \
            WHERE o.account_id = a.id AND o.role = $2 ORDER BY o.created_at, o.id LIMIT 1) \
         END \
         FROM accounts a JOIN memberships m ON m.account_id = a.id WHERE m.user_id = $1",
    )
    .bind(user)
    .bind(OWNER)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, set_up, shared, owner)| Pick {
            id,
            name,
            set_up,
            shared,
            owner,
        })
        .collect())
}

/// The picker's groups, each in name order with the last opened workspace
/// first; the group holding it comes first. Empty groups are left out.
fn groups(picks: &[Pick], last: Option<Uuid>) -> Vec<(&'static str, Vec<&Pick>)> {
    let mut sorted: Vec<&Pick> = picks.iter().collect();
    sorted.sort_by_cached_key(|p| (Some(p.id) != last, p.name.to_lowercase(), p.id));
    let (shared, yours): (Vec<_>, Vec<_>) = sorted.into_iter().partition(|p| p.shared);
    let mut groups = vec![("Yours", yours), ("Shared with you", shared)];
    if groups[1].1.first().is_some_and(|p| Some(p.id) == last) {
        groups.swap(0, 1);
    }
    groups.retain(|(_, picks)| !picks.is_empty());
    groups
}

fn hint(pick: &Pick, last: bool) -> String {
    let mut parts = Vec::new();
    if last {
        parts.push("Last opened".to_string());
    }
    if let Some(owner) = &pick.owner {
        parts.push(format!("Shared by {owner}"));
    }
    if !pick.set_up {
        parts.push("Not set up".to_string());
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(r#"<span class="hint">{}</span>"#, esc(&parts.join(", ")))
    }
}

fn tile(pick: &Pick, last: Option<Uuid>) -> String {
    let is_last = Some(pick.id) == last;
    // The name is clamped to two lines; the title and the link's text keep
    // all of it.
    format!(
        r#"<li data-ws-name="{name}"><a class="ws-tile{class}" href="/{id}/start" title="{name}"><span class="name">{name}</span>{hint}</a></li>"#,
        name = esc(&pick.name),
        class = if is_last { " last" } else { "" },
        id = pick.id,
        hint = hint(pick, is_last),
    )
}

fn invitation(id: Uuid, name: &str, csrf: &str) -> String {
    let name = esc(name);
    format!(
        r#"<li class="ws-invite"><span class="name">{name}</span><span class="actions"><form action="/accounts/invitations/{id}/accept" method="post">{csrf}<button type="submit" class="btn">Join<span class="sr-only"> {name}</span></button></form><form action="/accounts/invitations/{id}/decline" method="post">{csrf}<button type="submit" class="btn-quiet">Decline<span class="sr-only"> {name}</span></button></form></span></li>"#
    )
}

/// The page's body and the card's width: three columns of tiles when a
/// group has three or more, else two.
fn body(
    email: &str,
    picks: &[Pick],
    last: Option<Uuid>,
    invitations: &[(Uuid, String)],
    csrf: &str,
) -> (String, &'static str) {
    let mut out = format!(
        r#"<h1>Workspaces</h1>
<div class="ws-who"><span class="email">{}</span><form action="/session/sign_out" method="post">{csrf}<button type="submit" class="btn-quiet">Sign out</button></form></div>"#,
        esc(email)
    );
    if picks.len() > FILTER_PAST {
        out.push_str(
            r#"
<div class="ws-filter" data-ws-filter hidden><label class="sr-only" for="ws-filter">Find a workspace</label><input type="search" id="ws-filter" placeholder="Find a workspace" autocomplete="off"></div>
<p class="hint ws-none" data-ws-none hidden>No workspace matches</p>"#,
        );
    }
    let groups = groups(picks, last);
    for (label, picks) in &groups {
        let tiles: String = picks.iter().map(|p| tile(p, last)).collect();
        out.push_str(&format!(
            r#"
<section class="ws-group" data-ws-group><h2>{label}</h2><ul class="ws-tiles">{tiles}</ul></section>"#
        ));
    }
    if picks.is_empty() {
        out.push_str(
            r#"
<p class="empty"><strong>No workspaces</strong></p>"#,
        );
    }
    if !invitations.is_empty() {
        let rows: String = invitations
            .iter()
            .map(|(id, name)| invitation(*id, name, csrf))
            .collect();
        out.push_str(&format!(
            r#"
<section class="ws-group"><h2>Invitations</h2><ul class="ws-invites">{rows}</ul></section>"#
        ));
    }
    if picks.is_empty() {
        out.push_str(&format!(
            r#"
<div class="form-actions"><a class="btn-primary" href="/accounts/new">{PLUS}New workspace</a></div>"#
        ));
    } else {
        out.push_str(&format!(
            r#"
<div class="ws-foot"><a class="btn" href="/accounts/new">{PLUS}New workspace</a></div>"#
        ));
    }
    let widest = groups.iter().map(|(_, p)| p.len()).max().unwrap_or(0);
    let width = match widest {
        0 => "440px",
        1 | 2 => "520px",
        _ => "720px",
    };
    (out, width)
}

/// `GET /accounts`: one workspace opens, unless an invitation is waiting;
/// otherwise the picker.
pub(super) async fn index(mut b: Browser, State(state): State<AppState>) -> Response {
    let r = async {
        let identity = match sign_in::identity(&mut b) {
            Ok(identity) => identity,
            Err(asked) => return Ok(*asked),
        };
        let (email, user) = auth::identity_user(&state.pool, identity).await?;
        let Some(user) = user else {
            return Ok(redirect("/profile/new"));
        };
        let mut conn = state.pool.acquire().await?;
        let picks = picks(&mut conn, user.id).await?;
        let invitations = accounts::pending_invitations(&mut conn, &email, user.id).await?;
        if let [only] = picks.as_slice()
            && invitations.is_empty()
        {
            return Ok(redirect(&format!("/{}/start", only.id)));
        }
        let last = b
            .get(LAST_WORKSPACE)
            .and_then(|id| Uuid::parse_str(id).ok());
        let csrf = b.csrf_field();
        let (body, width) = body(&email, &picks, last, &invitations, &csrf);
        Ok(html(b.page("Workspaces", Some(width), &body)))
    }
    .await;
    b.finish(r)
}

/// What both invitation forms need: a CSRF-checked post from a full
/// session whose identity has a profile. `Err` is the answer to give.
async fn invitation_form(
    b: &mut Browser,
    state: &AppState,
    params: Result<Params, ApiError>,
    id: &str,
) -> Result<Result<(String, Uuid, Option<Uuid>), Response>, ApiError> {
    let params = params?;
    if let Some(refused) = b.csrf_refusal(Some(&params)) {
        return Ok(Err(refused));
    }
    let Some(identity) = b
        .signed_in
        .as_ref()
        .filter(|s| s.unrestricted())
        .map(|s| s.identity_id)
    else {
        return Ok(Err(b.request_authentication()));
    };
    let (email, user) = auth::identity_user(&state.pool, identity).await?;
    let Some(user) = user else {
        return Ok(Err(redirect("/profile/new")));
    };
    Ok(Ok((email, user.id, Uuid::parse_str(id).ok())))
}

/// `POST /accounts/invitations/:id/accept`: joins the workspace and opens it.
pub(super) async fn accept(
    mut b: Browser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let (email, user, id) = match invitation_form(&mut b, &state, params, &id).await? {
            Ok(form) => form,
            Err(answer) => return Ok(answer),
        };
        let mut tx = state.pool.begin().await?;
        let joined = match id {
            Some(id) => accounts::accept_invited(&mut tx, id, &email, user).await?,
            None => None,
        };
        let Some(account) = joined else {
            drop(tx);
            b.flash("alert", NO_INVITATION);
            return Ok(redirect("/accounts"));
        };
        tx.commit().await?;
        Ok(redirect(&format!("/{account}/app")))
    }
    .await;
    b.finish(r)
}

/// `POST /accounts/invitations/:id/decline`.
pub(super) async fn decline(
    mut b: Browser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let (email, _, id) = match invitation_form(&mut b, &state, params, &id).await? {
            Ok(form) => form,
            Err(answer) => return Ok(answer),
        };
        let declined = match id {
            Some(id) => {
                accounts::decline_invited(&mut *state.pool.acquire().await?, id, &email).await?
            }
            None => false,
        };
        if declined {
            b.flash("notice", "Invitation declined.");
        } else {
            b.flash("alert", NO_INVITATION);
        }
        Ok(redirect("/accounts"))
    }
    .await;
    b.finish(r)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pick(n: u128, name: &str, shared: bool, owner: Option<&str>, set_up: bool) -> Pick {
        Pick {
            id: Uuid::from_u128(n),
            name: name.into(),
            set_up,
            shared,
            owner: owner.map(Into::into),
        }
    }

    fn names(groups: &[(&'static str, Vec<&Pick>)]) -> Vec<(String, Vec<String>)> {
        groups
            .iter()
            .map(|(label, picks)| {
                (
                    label.to_string(),
                    picks.iter().map(|p| p.name.clone()).collect(),
                )
            })
            .collect()
    }

    fn strings(groups: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
        groups
            .iter()
            .map(|(l, n)| (l.to_string(), n.iter().map(|s| s.to_string()).collect()))
            .collect()
    }

    #[test]
    fn groups_put_the_last_opened_workspace_and_its_group_first_and_the_rest_by_name() {
        let picks = [
            pick(1, "writing", false, None, true),
            pick(2, "Book club", true, Some("Tunde"), true),
            pick(3, "Allotment", false, None, true),
            pick(4, "Zines", true, None, true),
            pick(5, "Mira's workspace", false, None, true),
        ];
        assert_eq!(
            names(&groups(&picks, None)),
            strings(&[
                ("Yours", &["Allotment", "Mira's workspace", "writing"]),
                ("Shared with you", &["Book club", "Zines"]),
            ])
        );
        assert_eq!(
            names(&groups(&picks, Some(Uuid::from_u128(1)))),
            strings(&[
                ("Yours", &["writing", "Allotment", "Mira's workspace"]),
                ("Shared with you", &["Book club", "Zines"]),
            ])
        );
        assert_eq!(
            names(&groups(&picks, Some(Uuid::from_u128(4)))),
            strings(&[
                ("Shared with you", &["Zines", "Book club"]),
                ("Yours", &["Allotment", "Mira's workspace", "writing"]),
            ])
        );
        let own = [pick(1, "Home", false, None, true)];
        assert_eq!(
            names(&groups(&own, Some(Uuid::from_u128(9)))),
            strings(&[("Yours", &["Home"])])
        );
    }

    #[test]
    fn the_picker_shows_hints_the_full_name_and_a_filter_only_past_six() {
        let long = "Northwind Industries: Engineering On-call Runbooks & Incident Reviews";
        let picks = vec![
            pick(1, long, true, Some("Priya <Raman>"), true),
            pick(2, "Q", false, None, false),
        ];
        let (page, width) = body("a@b.example", &picks, Some(Uuid::from_u128(2)), &[], "");
        assert_eq!(width, "520px");
        assert!(page.contains(
            r#"title="Northwind Industries: Engineering On-call Runbooks &amp; Incident Reviews""#
        ));
        assert!(page.contains(r#"<span class="hint">Shared by Priya &lt;Raman&gt;</span>"#));
        assert!(page.contains(">Last opened, Not set up<"));
        assert!(!page.contains("data-ws-filter"));
        assert!(!page.contains("btn-primary"));

        let many: Vec<Pick> = (0..7)
            .map(|n| pick(n, &format!("Space {n}"), false, None, true))
            .collect();
        let (page, width) = body("a@b.example", &many, None, &[], "");
        assert_eq!(width, "720px");
        assert!(page.contains("data-ws-filter"));
        assert!(!page.contains("Shared with you"));
    }

    #[test]
    fn with_no_workspaces_new_workspace_is_the_filled_button_under_any_invitations() {
        let invited = [(Uuid::from_u128(7), "Book club".to_string())];
        let (page, width) = body("a@b.example", &[], None, &invited, "<csrf>");
        assert_eq!(width, "440px");
        let empty = page.find("No workspaces").expect("the empty line");
        let join = page
            .find(r#"action="/accounts/invitations/00000000-0000-0000-0000-000000000007/accept""#)
            .expect("the Join form");
        let new = page
            .find(r#"<a class="btn-primary" href="/accounts/new">"#)
            .expect("the filled New workspace");
        assert!(empty < join && join < new);
        assert!(!page.contains("<h2>Yours</h2>"));
    }
}
