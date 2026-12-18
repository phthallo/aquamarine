//! /attachments: files added to notes, kept in the file store.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("attachments/upload-and-download", upload_and_download),
    case("attachments/scoped-to-the-workspace", scoped),
    case("attachments/size-limit", size_limit),
    case("attachments/workspace-limit", workspace_limit),
    case("attachments/versions-keep-earlier-bytes", versions),
];

/// `PUT /attachments/:id?version=` with `bytes` as a new version.
pub(super) fn new_version(
    ws: &Workspace,
    id: &str,
    version: &str,
    content_type: &str,
    bytes: &[u8],
) -> Result<Resp, String> {
    ws.call(
        "PUT",
        &format!("/attachments/{id}?version={version}"),
        Body::Raw(content_type, bytes),
    )
}

/// A new version keeps the id and name and the earlier bytes as a version,
/// which comes back byte for byte and can be restored, and restoring the
/// version that made undoes it. A retry gets the same version, the
/// current bytes are checked again on each use, versions count against
/// the quota and go with the file.
fn versions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = Uuid::new_v4().to_string();
    upload(&ws, &id, "sketch.png", "image/png", PNG)?.status(201)?;
    let first = ws.get(&format!("/attachments/{id}"))?;
    let tag = header(&first, "etag")?.to_string();
    expect_header(&first, "cache-control", "private, no-cache")?;
    let unchanged = env.call_out(
        "GET",
        &format!("/api/v1/attachments/{id}"),
        &[
            ("Authorization", &format!("Bearer {}", ws.token)),
            ("X-Aquamarine-Account", &ws.account()),
            ("If-None-Match", &tag),
        ],
        None,
    )?;
    unchanged.status(304)?;

    let wip: &[u8] = b"\x89PNG\r\n\x1a\nsecond pass";
    let version = Uuid::new_v4().to_string();
    let made = new_version(&ws, &id, &version, "image/png", wip)?;
    made.status(200)?;
    made.same("/id", json!(id))?;
    made.same("/name", json!("sketch.png"))?;
    made.same("/size", json!(wip.len()))?;
    if made.at("/replaced_at").is_null() {
        return Err("replaced_at: expected a time".into());
    }
    // A retry after a lost answer makes no second version.
    new_version(&ws, &id, &version, "image/png", wip)?.status(200)?;
    new_version(&ws, &id, "nope", "image/png", wip)?.status(400)?;
    new_version(&ws, &Uuid::new_v4().to_string(), &version, "image/png", wip)?
        .refused(404, "not found")?;

    let now = ws.get(&format!("/attachments/{id}"))?;
    if now.bytes != wip {
        return Err("download after a new version: got the earlier bytes".into());
    }
    if header(&now, "etag")? == tag {
        return Err("a new version kept the earlier ETag".into());
    }
    let list = ws.get(&format!("/attachments/{id}/versions"))?;
    list.status(200)?;
    if list.pluck("/versions", "id") != [json!(version)] {
        return Err(format!("versions: {:?}", list.pluck("/versions", "id")));
    }
    list.same("/versions/0/size", json!(PNG.len()))?;
    let earlier = ws.get(&format!("/attachments/{id}/versions/{version}"))?;
    earlier.status(200)?;
    if earlier.bytes != PNG {
        return Err("an earlier version: the bytes differ".into());
    }
    expect_header(
        &earlier,
        "cache-control",
        "private, max-age=31536000, immutable",
    )?;
    expect_header(&earlier, "x-content-type-options", "nosniff")?;

    // Restoring brings the earlier bytes back and keeps the newer ones as a
    // version of their own, which restores them in turn.
    let undo = Uuid::new_v4().to_string();
    let restored = ws.call(
        "POST",
        &format!("/attachments/{id}/versions/{version}/restore?version={undo}"),
        Body::None,
    )?;
    restored.status(200)?;
    restored.same("/size", json!(PNG.len()))?;
    if ws.get(&format!("/attachments/{id}"))?.bytes != PNG {
        return Err("restore: the current bytes are not the earlier ones".into());
    }
    let list = ws.get(&format!("/attachments/{id}/versions"))?;
    if list.pluck("/versions", "id") != [json!(undo), json!(version)] {
        return Err(format!(
            "after restore: {:?}",
            list.pluck("/versions", "id")
        ));
    }
    ws.call(
        "POST",
        &format!(
            "/attachments/{id}/versions/{undo}/restore?version={}",
            Uuid::new_v4()
        ),
        Body::None,
    )?
    .status(200)?;
    if ws.get(&format!("/attachments/{id}"))?.bytes != wip {
        return Err("undoing the restore: the newer bytes did not come back".into());
    }

    // Each change reaches other devices as an update of the attachment.
    let feed = ws.get("/changes?since=0")?;
    let updates = feed
        .at("/changes")
        .as_array()
        .map(|c| {
            c.iter()
                .filter(|c| c["record_id"] == json!(id) && c["action"] == "updated")
                .count()
        })
        .unwrap_or_default();
    if updates != 3 {
        return Err(format!("updates in the change feed: {updates}"));
    }

    // Two distinct earlier byte sets are kept, each stored once.
    let held: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(DISTINCT sha256) FROM attachment_versions WHERE attachment_id = $1",
        )
        .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    if held != 2 {
        return Err(format!("distinct earlier bytes kept: {held}"));
    }

    ws.delete(&format!("/attachments/{id}"))?.status(204)?;
    ws.get(&format!("/attachments/{id}/versions/{version}"))?
        .refused(404, "not found")?;
    let left: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM attachment_versions WHERE attachment_id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    if left != 0 {
        return Err(format!("versions left after delete: {left}"));
    }
    Ok(())
}

pub(super) const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot really an image";

pub(super) fn upload(
    ws: &Workspace,
    id: &str,
    name: &str,
    content_type: &str,
    bytes: &[u8],
) -> Result<Resp, String> {
    let name = name.replace(' ', "%20");
    ws.call(
        "POST",
        &format!("/attachments?id={id}&name={name}"),
        Body::Raw(content_type, bytes),
    )
}

fn header<'r>(resp: &'r Resp, name: &str) -> Result<&'r str, String> {
    resp.header(name)
        .ok_or_else(|| format!("{} {}: no {name} header", resp.method, resp.path))
}

fn expect_header(resp: &Resp, name: &str, expected: &str) -> Outcome {
    let got = header(resp, name)?;
    if got != expected {
        return Err(format!("{name}: expected {expected:?}, got {got:?}"));
    }
    Ok(())
}

/// A file goes in and comes back byte for byte; a second file with the same
/// name gets the next number, the same bytes are stored once, and only
/// raster images are shown inline.
fn upload_and_download(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = Uuid::new_v4().to_string();
    let made = upload(&ws, &id, "photo.png", "image/png", PNG)?;
    made.status(201)?;
    made.same("/name", json!("photo.png"))?;
    made.same("/content_type", json!("image/png"))?;
    made.same("/size", json!(PNG.len()))?;
    made.same("/sealed", json!(false))?;

    // A retry after a lost answer gets the same attachment.
    let again = upload(&ws, &id, "photo.png", "image/png", PNG)?;
    again.status(200)?;
    again.same("/name", json!("photo.png"))?;

    let second = Uuid::new_v4().to_string();
    let clash = upload(&ws, &second, "Photo.png", "image/png", PNG)?;
    clash.status(201)?;
    clash.same("/name", json!("Photo 1.png"))?;
    clash.same("/sha256", made.at("/sha256").clone())?;

    let list = ws.get("/attachments")?;
    list.status(200)?;
    let names = list.pluck("/attachments", "name");
    if names != [json!("photo.png"), json!("Photo 1.png")] {
        return Err(format!("list: {names:?}"));
    }

    let file = ws.get(&format!("/attachments/{id}"))?;
    file.status(200)?;
    if file.bytes != PNG {
        return Err("download: the bytes differ".into());
    }
    expect_header(&file, "content-type", "image/png")?;
    expect_header(&file, "x-content-type-options", "nosniff")?;
    if !header(&file, "content-disposition")?.starts_with("inline;") {
        return Err("an image is shown inline".into());
    }

    let page = Uuid::new_v4().to_string();
    upload(
        &ws,
        &page,
        "page.html",
        "text/html",
        b"<script>alert(1)</script>",
    )?
    .status(201)?;
    let html = ws.get(&format!("/attachments/{page}"))?;
    expect_header(&html, "content-type", "text/plain; charset=utf-8")?;
    if !header(&html, "content-disposition")?.starts_with("attachment;") {
        return Err("HTML is a download".into());
    }
    let svg = Uuid::new_v4().to_string();
    upload(&ws, &svg, "icon.svg", "image/svg+xml", b"<svg/>")?.status(201)?;
    let svg = ws.get(&format!("/attachments/{svg}"))?;
    if !header(&svg, "content-disposition")?.starts_with("attachment;") {
        return Err("SVG is a download".into());
    }

    // Deleting one copy keeps the bytes the other still names.
    ws.delete(&format!("/attachments/{id}"))?.status(204)?;
    ws.get(&format!("/attachments/{id}"))?
        .refused(404, "not found")?;
    let kept = ws.get(&format!("/attachments/{second}"))?;
    kept.status(200)?;
    if kept.bytes != PNG {
        return Err("the second copy lost its bytes".into());
    }
    ws.delete(&format!("/attachments/{second}"))?.status(204)?;
    ws.delete(&format!("/attachments/{second}"))?
        .refused(404, "not found")?;

    // Other devices learn of both through the change feed.
    let feed = ws.get("/changes?since=0")?;
    let changes: Vec<(Value, Value)> = feed
        .at("/changes")
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| c["type"] == "Attachment" && c["record_id"] == json!(second))
        .map(|c| (c["action"].clone(), c["record"]["name"].clone()))
        .collect();
    let expected = vec![
        (json!("created"), Value::Null),
        (json!("deleted"), Value::Null),
    ];
    if changes != expected {
        return Err(format!("changes for the second file: {changes:?}"));
    }
    Ok(())
}

/// Another workspace cannot see or delete a file; a token needs
/// read:notes to read and write:notes to upload.
fn scoped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let id = Uuid::new_v4().to_string();
    upload(&ws, &id, "plan.pdf", "application/pdf", b"%PDF-1.7")?.status(201)?;
    let path = format!("/attachments/{id}");
    other.get(&path)?.refused(404, "not found")?;
    other.delete(&path)?.refused(404, "not found")?;
    let list = other.get("/attachments")?;
    list.same("/attachments", json!([]))?;
    // The id is taken across workspaces.
    upload(&other, &id, "plan.pdf", "application/pdf", b"%PDF-1.7")?
        .refused(409, "an attachment with that id already exists")?;

    let account = ws.account();
    let reader = ws.scoped(&["read:notes"])?;
    env.call("GET", &path, Some(&reader), Some(&account), Body::None)?
        .status(200)?;
    env.call(
        "POST",
        &format!("/attachments?id={}&name=a.txt", Uuid::new_v4()),
        Some(&reader),
        Some(&account),
        Body::Raw("text/plain", b"a"),
    )?
    .status(403)?;
    let tasks = ws.scoped(&["read:tasks"])?;
    env.call("GET", &path, Some(&tasks), Some(&account), Body::None)?
        .status(403)?;

    ws.call(
        "POST",
        "/attachments?name=a.txt",
        Body::Raw("text/plain", b"a"),
    )?
    .status(400)?;
    upload(&ws, &Uuid::new_v4().to_string(), " ", "text/plain", b"a")?
        .refused(422, "Name can't be blank")?;
    // A plain workspace takes no ciphertext.
    ws.call(
        "POST",
        &format!(
            "/attachments?id={}&ciphertext=v1.AAAA.AAAA&key_version=1",
            Uuid::new_v4()
        ),
        Body::Raw("application/octet-stream", b"a"),
    )?
    .refused(422, "Ciphertext is only for end-to-end encrypted pages")?;
    ws.get("/attachments/not-an-id")?.refused(404, "not found")
}

/// A file over 25 MB is refused and nothing is kept. The server answers
/// before reading the body, so the client may see the connection close
/// instead of the 413.
fn size_limit(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let big = vec![0u8; 25 * 1024 * 1024 + 1];
    if let Ok(resp) = upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "big.bin",
        "application/octet-stream",
        &big,
    ) {
        resp.refused(413, "Files can be at most 25 MB")?;
    }
    ws.get("/attachments")?.same("/attachments", json!([]))?;
    let exact = &big[..25 * 1024 * 1024];
    upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "exact.bin",
        "application/octet-stream",
        exact,
    )?
    .status(201)
}

/// A workspace's attachments and extension files together hold at most
/// 5 GB. Rows seeded in SQL stand for the bytes no case can upload.
fn workspace_limit(env: &Env) -> Outcome {
    const LIMIT: i64 = 5 * 1024 * 1024 * 1024;
    let ws = env.workspace()?;
    let account = Uuid::parse_str(&ws.account()).map_err(|e| e.to_string())?;
    ws.get("/settings/members")?
        .same("/files", json!({ "used": 0, "limit": LIMIT }))?;
    upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "a.txt",
        "text/plain",
        b"abc",
    )?
    .status(201)?;
    // An extension file made while there is room, sent again at the limit.
    super::extensions::install(&ws, "recipes")?;
    let held = Uuid::new_v4().to_string();
    ws.post(FILES, json!({ "id": held, "ciphertext": FILE }))?
        .status(201)?;
    let seed = Uuid::new_v4();
    env.exec(
        sqlx::query(
            "INSERT INTO attachments (id, account_id, name, content_type, size, sha256, sealed, \
             created_by, created_at) VALUES ($1, $2, 'seed.bin', 'application/octet-stream', $3, \
             'seeded', false, $4, now())",
        )
        .bind(seed)
        .bind(account)
        .bind(LIMIT - 1003 - FILE.len() as i64)
        .bind(ws.user_id),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO extension_files (account_id, extension_id, ciphertext, byte_size, \
             created_at, updated_at) VALUES ($1, 'seeded', 'seeded', 1000, now(), now())",
        )
        .bind(account),
    )?;
    ws.get("/settings/members")?
        .same("/files", json!({ "used": LIMIT, "limit": LIMIT }))?;
    // Bytes the workspace holds already take no room.
    upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "again.txt",
        "text/plain",
        b"abc",
    )?
    .status(201)?;
    let refused = upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "b.txt",
        "text/plain",
        b"x",
    )?;
    refused.status(413)?;
    refused.same(
        "",
        json!({
            "error": "This workspace's files would pass its 5 GB limit. Delete some files to make room.",
            "used": LIMIT,
            "limit": LIMIT,
        }),
    )?;
    ws.get("/attachments")?
        .same("/attachments/3", Value::Null)?;

    // Extension files count too, and a retry of one already made answers
    // as that file, not as the limit.
    ws.post(
        FILES,
        json!({ "id": Uuid::new_v4().to_string(), "ciphertext": FILE }),
    )?
    .status(413)?;
    ws.post(FILES, json!({ "id": held, "ciphertext": FILE }))?
        .refused(409, "a file with that id already exists")?;

    // A copy that replaces a plain attachment counts without it; the plain
    // one stays until the device deletes it.
    let copy = |replaces: &str, bytes: &'static [u8]| {
        ws.call(
            "POST",
            &format!(
                "/attachments?id={}&name=copy.bin&replaces={replaces}",
                Uuid::new_v4()
            ),
            Body::Raw("application/octet-stream", bytes),
        )
    };
    copy(&Uuid::new_v4().to_string(), b"copy")?.refused(
        422,
        "Replaces must name a plain attachment in this workspace",
    )?;
    copy(&seed.to_string(), b"copy")?.status(201)?;
    ws.get("/attachments")?
        .same("/attachments/4", Value::Null)?;

    // Copies that name the same plain attachment share the room it frees:
    // with 4 bytes left once it is gone, a second 4-byte copy fits and a
    // third is refused, so the workspace holds at most the limit plus that
    // attachment until the device deletes it.
    let used = ws
        .get("/settings/members")?
        .at("/files/used")
        .as_i64()
        .ok_or("no used bytes")?;
    let others = used - (LIMIT - 1003 - FILE.len() as i64);
    env.exec(
        sqlx::query(
            "INSERT INTO attachments (id, account_id, name, content_type, size, sha256, sealed, \
             created_by, created_at) VALUES ($1, $2, 'filler.bin', 'application/octet-stream', $3, \
             'filler', false, $4, now())",
        )
        .bind(Uuid::new_v4())
        .bind(account)
        .bind(LIMIT - 4 - others)
        .bind(ws.user_id),
    )?;
    copy(&seed.to_string(), b"cop2")?.status(201)?;
    copy(&seed.to_string(), b"cop3")?.status(413)?;
    let held = ws
        .get("/settings/members")?
        .at("/files/used")
        .as_i64()
        .ok_or("no used bytes")?;
    let seed_size = LIMIT - 1003 - FILE.len() as i64;
    if held != LIMIT + seed_size {
        return Err(format!(
            "copies of one attachment hold {held} bytes, not the limit plus it"
        ));
    }
    Ok(())
}

const FILES: &str = "/extensions/recipes/files";
const FILE: &str = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
