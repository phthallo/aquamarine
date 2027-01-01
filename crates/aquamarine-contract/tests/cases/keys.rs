//! /identity_key and /collection_keys. Every key pair and wrapped value is
//! generated per run; the server checks only public keys and signatures.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use aquamarine_core::{IdentityKey, crypto, keys, messages};
use p256::SecretKey;
use p256::elliptic_curve::Generate;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("keys/identity-key-lifecycle", lifecycle),
    case("keys/identity-key-refusals", identity_refusals),
    case("keys/collection-keys", collection_keys),
    case("keys/collection-keys-refusals", collection_refusals),
    case("keys/encryption-pages", encryption_pages),
    case(
        "keys/encryption-pages-clears-ai-prompts",
        encryption_clears_prompts,
    ),
    case(
        "keys/encryption-clears-titles-in-ai-answers",
        encryption_clears_titles,
    ),
    case(
        "keys/encryption-clears-note-text-in-ai-changes-and-labels-a-removed-answer-once",
        encryption_clears_changes,
    ),
    case(
        "keys/encryption-removes-answers-that-read-records-with-a-shared-tool",
        encryption_removes_shared_reads,
    ),
    case(
        "keys/encryption-clears-event-titles-in-sent-reminders",
        encryption_clears_reminders,
    ),
    case(
        "keys/encryption-pages-keeps-named-versions",
        encryption_named_versions,
    ),
    case("keys/encryption-refusals", encryption_refusals),
    case(
        "keys/member-deleting-account-leaves-keys",
        member_deletes_account,
    ),
];

const EXTENSION: &str = "aquamarine";

pub(super) fn secret() -> SecretKey {
    SecretKey::generate()
}

pub(super) fn public() -> String {
    crypto::public_key_of(&secret())
}

/// A well-formed encrypted value under a throwaway key.
pub(super) fn blob() -> Result<String, String> {
    crypto::encrypt(crypto::random::<32>().as_ref(), b"contract", "contract")
        .map_err(|e| e.to_string())
}

/// A session with a registered public key.
pub(super) struct Device {
    pub(super) token: String,
    pub(super) id: Uuid,
    pub(super) public_key: String,
}

fn call(
    env: &Env,
    ws: &Workspace,
    token: &str,
    method: &str,
    path: &str,
    body: Value,
) -> Result<Resp, String> {
    let body = if body.is_null() {
        Body::None
    } else {
        Body::Json(&body)
    };
    env.call(method, path, Some(token), Some(&ws.account()), body)
}

fn session_id(env: &Env, token: &str) -> Result<Uuid, String> {
    env.insert(
        sqlx::query("SELECT id FROM sessions WHERE token = $1")
            .bind(aquamarine_contract::token_digest(token)),
    )
}

pub(super) fn device(env: &Env, ws: &Workspace, token: String) -> Result<Device, String> {
    let id = session_id(env, &token)?;
    let public_key = public();
    call(
        env,
        ws,
        &token,
        "PUT",
        "/collection_keys/device",
        json!({ "public_key": public_key }),
    )?
    .ok()?;
    Ok(Device {
        token,
        id,
        public_key,
    })
}

/// An account key and its private signing half.
pub(super) struct Account {
    pub(super) key: IdentityKey,
    pub(super) signing: SecretKey,
}

fn new_key(identity: Uuid, version: u32) -> Account {
    new_key_with(identity, version, &secret())
}

fn new_key_with(identity: Uuid, version: u32, encryption: &SecretKey) -> Account {
    let signing = secret();
    let key = keys::new_key(
        &identity.to_string(),
        version,
        encryption,
        &signing,
        public(),
    );
    Account { key, signing }
}

fn key_params(key: &IdentityKey) -> Value {
    json!({
        "encryption_public_key": key.encryption_public_key,
        "signing_public_key": key.signing_public_key,
        "recovery_public_key": key.recovery_public_key,
        "self_signature": key.self_signature,
        "recovery_check": key.recovery_check,
        "rotation_signature": key.rotation_signature,
    })
}

/// The account key wrapped to `device`, certified by the key; `full` adds
/// the signing half.
pub(super) fn grant(account: &Account, device: &Device, full: bool) -> Result<Value, String> {
    let key = &account.key;
    let message = messages::device(
        &key.identity_id,
        key.version,
        &device.id.to_string(),
        &device.public_key,
        full,
    );
    let mut grant = json!({
        "session_id": device.id.to_string(),
        "ephemeral_public_key": public(),
        "wrapped_key": blob()?,
        "certificate": crypto::sign(&account.signing, &message),
    });
    if full {
        grant["wrapped_signing_key"] = json!(blob()?);
    }
    Ok(grant)
}

fn recovery_grant() -> Result<Value, String> {
    Ok(
        json!({ "ephemeral_public_key": public(), "wrapped_key": blob()?, "wrapped_signing_key": blob()? }),
    )
}

/// A first account key sent from `device`, with its stored id once made.
pub(super) fn create_key(
    env: &Env,
    ws: &Workspace,
    device: &Device,
) -> Result<(Resp, Account), String> {
    create_key_with(env, ws, device, &secret())
}

/// `create_key` with the key's decrypting half given.
pub(super) fn create_key_with(
    env: &Env,
    ws: &Workspace,
    device: &Device,
    encryption: &SecretKey,
) -> Result<(Resp, Account), String> {
    let mut account = new_key_with(ws.identity_id, 1, encryption);
    account.key.recovery_check = Some(blob()?);
    let resp = call(
        env,
        ws,
        &device.token,
        "POST",
        "/identity_key",
        json!({
            "key": key_params(&account.key),
            "grant": grant(&account, device, true)?,
            "recovery_grant": recovery_grant()?,
        }),
    )?;
    account.key.id = resp.at("/id").as_str().unwrap_or_default().to_string();
    Ok((resp, account))
}

/// Lee, a member of `workspace`, with an account key of his own.
fn member_key(env: &Env, workspace: Uuid) -> Result<Account, String> {
    let (identity, user, _, _) = env.identity("lee", Some("Lee"))?;
    env.member(workspace, user.ok_or("no user")?, 0)?;
    let mut account = new_key(identity, 1);
    let key = &account.key;
    let id = env
        .insert(
            sqlx::query(
                "INSERT INTO identity_keys (identity_id, version, encryption_public_key, signing_public_key, \
                 recovery_public_key, self_signature, recovery_check, created_at, updated_at) \
                 VALUES ($1, 1, $2, $3, $4, $5, $6, now(), now()) RETURNING id",
            )
            .bind(identity)
            .bind(key.encryption_public_key.clone())
            .bind(key.signing_public_key.clone())
            .bind(key.recovery_public_key.clone())
            .bind(key.self_signature.clone())
            .bind(blob()?),
        )?;
    account.key.id = id.to_string();
    Ok(account)
}

/// A collection key wrapped to `holder` and signed by `signer`.
pub(super) fn key_grant(
    workspace: Uuid,
    holder: &IdentityKey,
    signer: &Account,
    collection: &str,
    version: u32,
) -> Result<Value, String> {
    extension_key_grant(workspace, holder, signer, (EXTENSION, collection), version)
}

fn extension_key_grant(
    workspace: Uuid,
    holder: &IdentityKey,
    signer: &Account,
    (extension, collection): (&str, &str),
    version: u32,
) -> Result<Value, String> {
    let ephemeral = public();
    let wrapped = blob()?;
    let message = messages::collection_grant(
        &workspace.to_string(),
        extension,
        collection,
        version,
        &holder.encryption_public_key,
        &ephemeral,
        &wrapped,
    );
    Ok(json!({
        "account_id": workspace.to_string(),
        "identity_key_id": holder.id,
        "extension_id": extension,
        "collection": collection,
        "key_version": version,
        "ephemeral_public_key": ephemeral,
        "wrapped_key": wrapped,
        "signature": crypto::sign(&signer.signing, &message),
    }))
}

/// Stores a grant as the extension's install would have.
pub(super) fn seed_key(env: &Env, grant: &Value, signer: &IdentityKey) -> Result<Uuid, String> {
    let text = |field: &str| grant[field].as_str().unwrap_or_default().to_string();
    let uuid = |text: String| Uuid::parse_str(&text).map_err(|e| e.to_string());
    env.insert(
        sqlx::query(
            "INSERT INTO collection_keys (identity_key_id, account_id, extension_id, collection, key_version, \
             ephemeral_public_key, wrapped_key, signer_id, signature, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), now()) RETURNING id",
        )
        .bind(uuid(text("identity_key_id"))?)
        .bind(uuid(text("account_id"))?)
        .bind(text("extension_id"))
        .bind(text("collection"))
        .bind(grant["key_version"].as_i64().unwrap_or_default() as i32)
        .bind(text("ephemeral_public_key"))
        .bind(text("wrapped_key"))
        .bind(uuid(signer.id.clone())?)
        .bind(text("signature")),
    )
}

/// The extension installed with `encrypted` collections and their key
/// versions.
pub(super) fn install(env: &Env, workspace: Uuid, encrypted: Value) -> Outcome {
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, declaration, \
             encrypted_collections, created_at, updated_at) VALUES ($1, $2, 'Aquamarine', '1.0.0', '{}', $3, now(), now())",
        )
        .bind(workspace)
        .bind(EXTENSION)
        .bind(encrypted),
    )?;
    Ok(())
}

fn verification(signer: &Account, subject: &IdentityKey) -> Value {
    json!({ "subject_id": subject.id, "signature": crypto::sign(&signer.signing, &messages::verification(subject)) })
}

fn lifecycle(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let desktop = device(env, &ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, &ws, &desktop)?;
    env.expect(&resp, "identity_key_create")?;
    resp.same("/version", json!(1))?;

    let phone = device(env, &ws, env.session(ws.identity_id, None, None)?)?;
    let resp = call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/identity_key/grants",
        json!({ "grants": [grant(&kim, &phone, false)?] }),
    )?;
    env.expect(&resp, "identity_key_grants")?;
    resp.same("/0/session_id", json!(phone.id.to_string()))?;

    let lee = member_key(env, ws.account_id)?;
    let resp = call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/identity_key/signatures",
        json!({ "signatures": [verification(&kim, &lee.key)] }),
    )?;
    env.expect(&resp, "identity_key_signatures")?;

    install(env, ws.account_id, json!({ "pages": 1 }))?;
    seed_key(
        env,
        &key_grant(ws.account_id, &kim.key, &kim, "pages", 1)?,
        &kim.key,
    )?;
    let show = call(
        env,
        &ws,
        &desktop.token,
        "GET",
        "/identity_key",
        Value::Null,
    )?;
    env.expect(&show, "identity_key_show")?;
    show.same("/grant/session_id", json!(desktop.id.to_string()))?;
    if show.pluck("/devices", "signing") != [json!(true), json!(false)] {
        return Err("devices: the desktop holds the signing half, the phone does not".into());
    }
    show.same("/members/0/signatures/0/subject_id", json!(lee.key.id))?;

    // The rotation sets a new recovery key, so it needs a recovery check.
    let mut next = new_key(ws.identity_id, 2);
    next.key.rotation_signature = Some(crypto::sign(&kim.signing, &messages::rotation(&next.key)));
    let mut body = json!({
        "key": key_params(&next.key),
        "grants": [grant(&next, &desktop, true)?],
        "recovery_grant": recovery_grant()?,
        "revoke_session_ids": [phone.id.to_string()],
        "signatures": [verification(&next, &lee.key)],
    });
    call(
        env,
        &ws,
        &desktop.token,
        "PUT",
        "/identity_key/rotate",
        body.clone(),
    )?
    .refused(
        422,
        "Recovery check is required when the recovery key changes",
    )?;
    body["key"]["recovery_check"] = json!(blob()?);
    call(
        env,
        &ws,
        &desktop.token,
        "PUT",
        "/identity_key/rotate",
        body.clone(),
    )?
    .refused(
        422,
        &format!("the new key must also hold {EXTENSION}'s pages"),
    )?;
    body["collection_keys"] = json!([key_grant(ws.account_id, &next.key, &next, "pages", 1)?]);
    let resp = call(
        env,
        &ws,
        &desktop.token,
        "PUT",
        "/identity_key/rotate",
        body,
    )?;
    env.expect(&resp, "identity_key_rotate")?;
    resp.same("/version", json!(2))?;
    let next_id = resp.at("/id").clone();
    call(
        env,
        &ws,
        &phone.token,
        "GET",
        "/collection_keys",
        Value::Null,
    )?
    .status(401)?;

    let show = call(
        env,
        &ws,
        &desktop.token,
        "GET",
        "/identity_key",
        Value::Null,
    )?;
    show.same("/grant/identity_key_id", next_id.clone())?;
    if show.pluck("/collection_keys", "identity_key_id") != [next_id.clone()] {
        return Err("the new key holds the pages key in place of the old one".into());
    }
    if show.pluck("/members/0/signatures", "signer_id") != [next_id] {
        return Err("the new key's signature on Lee's key replaces the old one".into());
    }

    call(
        env,
        &ws,
        &desktop.token,
        "DELETE",
        "/identity_key",
        Value::Null,
    )?
    .status(204)?;
    let show = call(
        env,
        &ws,
        &desktop.token,
        "GET",
        "/identity_key",
        Value::Null,
    )?;
    show.same("/grant", Value::Null)?;
    show.same("/collection_keys", json!([]))?;
    show.same("/members/0/signatures", json!([]))
}

fn identity_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    call(env, &ws, &ws.token, "GET", "/identity_key", Value::Null)?.refused(
        403,
        "only a signed-in device with a registered key can manage the account key",
    )?;
    let desktop = device(env, &ws, ws.token.clone())?;

    let mut forged = new_key(ws.identity_id, 1);
    forged.key.recovery_check = Some(blob()?);
    forged.key.self_signature = crypto::sign(&secret(), &messages::identity_key(&forged.key));
    call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/identity_key",
        json!({ "key": key_params(&forged.key), "grant": grant(&forged, &desktop, true)?, "recovery_grant": recovery_grant()? }),
    )?
    .refused(422, "Self signature does not verify")?;
    call(
        env,
        &ws,
        &desktop.token,
        "PUT",
        "/identity_key/rotate",
        json!({}),
    )?
    .refused(422, "there is no account key to replace")?;

    let (resp, kim) = create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    create_key(env, &ws, &desktop)?
        .0
        .refused(422, "an account key already exists; reset it first")?;

    let stranger = Device {
        token: String::new(),
        id: Uuid::new_v4(),
        public_key: public(),
    };
    call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/identity_key/grants",
        json!({ "grants": [grant(&kim, &stranger, false)?] }),
    )?
    .refused(422, &format!("unknown device {}", stranger.id))?;
    call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/identity_key/signatures",
        json!({ "signatures": [verification(&kim, &kim.key)] }),
    )?
    .refused(422, "Subject must be another person's key")?;

    let laptop = device(env, &ws, env.session(ws.identity_id, None, None)?)?;
    call(env, &ws, &laptop.token, "DELETE", "/identity_key", Value::Null)?.refused(
        422,
        "a device that holds the account key is still signed in; reset from it, or sign it out first",
    )
}

fn collection_keys(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = ws.token.clone();
    let public_key = public();
    let resp = call(
        env,
        &ws,
        &token,
        "PUT",
        "/collection_keys/device",
        json!({ "public_key": public_key }),
    )?;
    env.expect(&resp, "collection_keys_device")?;
    resp.same("/public_key", json!(public_key))?;
    call(
        env,
        &ws,
        &token,
        "PUT",
        "/collection_keys/device",
        json!({ "public_key": public_key }),
    )?
    .status(200)?;
    call(
        env,
        &ws,
        &token,
        "PUT",
        "/collection_keys/device",
        json!({ "public_key": public() }),
    )?
    .refused(409, "this session already has a public key")?;
    let desktop = Device {
        id: session_id(env, &token)?,
        token,
        public_key,
    };

    let (resp, kim) = create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    let lee = member_key(env, ws.account_id)?;
    install(env, ws.account_id, json!({ "pages": 1 }))?;
    seed_key(
        env,
        &key_grant(ws.account_id, &kim.key, &kim, "pages", 1)?,
        &kim.key,
    )?;

    let resp = call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/collection_keys",
        json!({ "grants": [key_grant(ws.account_id, &lee.key, &kim, "pages", 1)?] }),
    )?;
    env.expect(&resp, "collection_keys_create")?;
    resp.same("/0/identity_key_id", json!(lee.key.id))?;
    resp.same("/0/signer_id", json!(kim.key.id))?;

    // Lee passed Kim a key; her own key countersigns it.
    let from_lee = key_grant(ws.account_id, &kim.key, &lee, "notes", 1)?;
    let id = seed_key(env, &from_lee, &lee.key)?;
    let message = messages::collection_grant(
        &ws.account(),
        EXTENSION,
        "notes",
        1,
        &kim.key.encryption_public_key,
        from_lee["ephemeral_public_key"]
            .as_str()
            .unwrap_or_default(),
        from_lee["wrapped_key"].as_str().unwrap_or_default(),
    );
    let resp = call(
        env,
        &ws,
        &desktop.token,
        "POST",
        "/collection_keys/countersign",
        json!({ "signatures": [{ "id": id.to_string(), "signature": crypto::sign(&kim.signing, &message) }] }),
    )?;
    env.expect(&resp, "collection_keys_countersign")?;
    resp.same("/0/signer_id", json!(kim.key.id))?;

    let rekey = json!([{ "extension_id": EXTENSION, "collection": "pages" }]);
    env.exec(
        sqlx::query("UPDATE accounts SET collections_to_rekey = $2 WHERE id = $1")
            .bind(ws.account_id)
            .bind(rekey.clone()),
    )?;
    let index = call(
        env,
        &ws,
        &desktop.token,
        "GET",
        "/collection_keys",
        Value::Null,
    )?;
    env.expect(&index, "collection_keys_index")?;
    index.same("/identity_key_id", json!(kim.key.id))?;
    index.same("/collections_to_rekey", rekey)?;
    let mut collections = index.pluck("/keys", "collection");
    collections.sort_by_key(Value::to_string);
    if collections != [json!("notes"), json!("pages")] {
        return Err(format!(
            "keys: expected notes and pages, got {collections:?}"
        ));
    }
    let people = index.pluck("/people", "id");
    if !people.contains(&json!(lee.key.id)) || !people.contains(&json!(kim.key.id)) {
        return Err("people: both members' account keys are listed".into());
    }
    Ok(())
}

fn collection_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let desktop = device(env, &ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    let lee = member_key(env, ws.account_id)?;
    install(env, ws.account_id, json!({ "pages": 1 }))?;
    seed_key(
        env,
        &key_grant(ws.account_id, &kim.key, &kim, "pages", 1)?,
        &kim.key,
    )?;

    let pass = |token: &str, grant: Value| {
        call(
            env,
            &ws,
            token,
            "POST",
            "/collection_keys",
            json!({ "grants": [grant] }),
        )
    };
    pass(
        &desktop.token,
        key_grant(ws.account_id, &lee.key, &kim, "pages", 2)?,
    )?
    .refused(422, "key version must be 1, the collection's current key")?;
    pass(
        &desktop.token,
        key_grant(ws.account_id, &lee.key, &kim, "tasks", 1)?,
    )?
    .refused(
        422,
        &format!("{EXTENSION}'s tasks is not end-to-end encrypted"),
    )?;
    let laptop = device(env, &ws, env.session(ws.identity_id, None, None)?)?;
    pass(
        &laptop.token,
        key_grant(ws.account_id, &lee.key, &kim, "pages", 1)?,
    )?
    .refused(
        403,
        "only a desktop device that holds the whole account key can pass on keys",
    )?;
    call(
        env,
        &ws,
        &laptop.token,
        "POST",
        "/collection_keys/countersign",
        json!({ "signatures": [] }),
    )?
    .refused(
        403,
        "only a desktop device that holds the whole account key can countersign",
    )
}

const ENCRYPT_PAGES: &str = "/extensions/aquamarine/encryption/pages";

/// Each record read for the move, sealed under a throwaway key.
fn sealed(read: &Resp) -> Result<Vec<Value>, String> {
    read.body
        .as_array()
        .ok_or("records: expected a list")?
        .iter()
        .map(|r| Ok(json!({ "id": r["id"], "updated_at": r["updated_at"], "ciphertext": blob()? })))
        .collect()
}

/// The desktop that turned on encryption for the pages, and its owner's
/// account key.
pub(super) struct PagesKey {
    desktop: Device,
    kim: Account,
}

/// Moves the workspace's pages to key version 2 as the desktop that holds
/// version 1 does, each page sealed again.
pub(super) fn rekey_pages(env: &Env, ws: &Workspace, held: &PagesKey) -> Outcome {
    let records = sealed(&ws.get(&format!("{ENCRYPT_PAGES}/records"))?)?;
    let attached = sealed(&ws.get(&format!("{ENCRYPT_PAGES}/attached"))?)?;
    let grant = key_grant(ws.account_id, &held.kim.key, &held.kim, "pages", 2)?;
    call(
        env,
        ws,
        &held.desktop.token,
        "PUT",
        ENCRYPT_PAGES,
        json!({ "key_version": 2, "records": records, "attached": attached, "grants": [grant] }),
    )?
    .same("/encrypted_collections/pages", json!(2))
}

/// Moves an extension's collection from key version 1 to 2 as the desktop that
/// encrypted it does, with the records that a merge hides.
pub(super) fn rekey(
    env: &Env,
    ws: &Workspace,
    held: &PagesKey,
    (extension, collection): (&str, &str),
) -> Outcome {
    let path = format!("/extensions/{extension}/encryption/{collection}");
    let records = format!("/extensions/{extension}/records/{collection}?merged=1");
    let records = sealed(&ws.get(&records)?)?;
    let attached = sealed(&ws.get(&format!("{path}/attached"))?)?;
    let of = (extension, collection);
    let grant = extension_key_grant(ws.account_id, &held.kim.key, &held.kim, of, 2)?;
    let body =
        json!({ "key_version": 2, "records": records, "attached": attached, "grants": [grant] });
    call(env, ws, &held.desktop.token, "PUT", &path, body)?
        .same(&format!("/encrypted_collections/{collection}"), json!(2))
}

/// Gives the empty `collection` of `extension` its first key, as the desktop
/// that encrypted the pages does by itself, for its owner alone.
pub(super) fn first_key(
    env: &Env,
    ws: &Workspace,
    held: &PagesKey,
    extension: &str,
    collection: &str,
) -> Result<Resp, String> {
    let kim = &held.kim;
    let grant = extension_key_grant(ws.account_id, &kim.key, kim, (extension, collection), 1)?;
    call(
        env,
        ws,
        &held.desktop.token,
        "PUT",
        &format!("/extensions/{extension}/encryption/{collection}"),
        json!({ "key_version": 1, "records": [], "grants": [grant] }),
    )
}

/// What `DELETE /profile` is sent: the code mailed to `email`, asked for from
/// the address `ip`, as codes are limited by it.
fn profile_code(env: &Env, email: &str, ip: &str) -> Result<Value, String> {
    let asked = env.call_out(
        "POST",
        "/api/v1/session/code",
        &[
            ("Accept", "application/json"),
            ("Content-Type", "application/json"),
            ("X-Forwarded-For", ip),
        ],
        Some(json!({ "email_address": email }).to_string().as_bytes()),
    )?;
    asked.status(202)?;
    let mail = aquamarine_contract::mail::to(email)?;
    let code = mail.subject.rsplit(' ').next();
    Ok(json!({ "code": code, "pending": asked.at("/pending") }))
}

/// Turns on encryption for the workspace's pages as Kim's desktop does,
/// with Kim the only member.
pub(super) fn encrypt_pages(env: &Env, ws: &Workspace) -> Result<PagesKey, String> {
    encrypt_core(env, ws, "pages")
}

/// Turns on encryption for one of the app's own collections (pages or
/// calendar_events), with Kim the only member.
pub(super) fn encrypt_core(
    env: &Env,
    ws: &Workspace,
    collection: &str,
) -> Result<PagesKey, String> {
    encrypt(env, ws, EXTENSION, collection)
}

pub(super) fn encrypt(
    env: &Env,
    ws: &Workspace,
    extension: &str,
    collection: &str,
) -> Result<PagesKey, String> {
    let path = format!("/extensions/{extension}/encryption/{collection}");
    let desktop = device(env, ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, ws, &desktop)?;
    resp.status(201)?;
    let stored = if extension == EXTENSION {
        format!("{path}/records")
    } else {
        // As the app does: with the records that a merge hides.
        format!("/extensions/{extension}/records/{collection}?merged=1")
    };
    let records = sealed(&ws.get(&stored)?)?;
    let attached = sealed(&ws.get(&format!("{path}/attached"))?)?;
    let grant = extension_key_grant(ws.account_id, &kim.key, &kim, (extension, collection), 1)?;
    let put = |attached: &[Value]| {
        call(
            env,
            ws,
            &desktop.token,
            "PUT",
            &path,
            json!({ "key_version": 1, "records": records, "attached": attached, "grants": [grant] }),
        )
    };
    if !attached.is_empty() {
        put(&attached[1..])?.refused(
            409,
            "records changed since they were read; read them again and retry",
        )?;
    }
    put(&attached)?.same(&format!("/encrypted_collections/{collection}"), json!(1))?;
    let stored = ws.get(&format!("{path}/attached"))?;
    for (row, sent) in stored.body.as_array().into_iter().flatten().zip(&attached) {
        if row["ciphertext"] != sent["ciphertext"] || row.get("data").is_some() {
            return Err(format!("{}: not sealed as sent", row["id"]));
        }
    }
    Ok(PagesKey { desktop, kim })
}

/// Turns on encryption for an extension's collection without ink, where
/// `between` happens after the device read its records.
pub(super) fn encrypt_after(
    env: &Env,
    ws: &Workspace,
    (extension, collection): (&str, &str),
    between: impl FnOnce() -> Outcome,
) -> Result<Resp, String> {
    let desktop = device(env, ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, ws, &desktop)?;
    resp.status(201)?;
    let stored = format!("/extensions/{extension}/records/{collection}?merged=1");
    let records = sealed(&ws.get(&stored)?)?;
    let grant = extension_key_grant(ws.account_id, &kim.key, &kim, (extension, collection), 1)?;
    between()?;
    call(
        env,
        ws,
        &desktop.token,
        "PUT",
        &format!("/extensions/{extension}/encryption/{collection}"),
        json!({ "key_version": 1, "records": records, "attached": [], "grants": [grant] }),
    )
}

/// Moving pages to a new key keeps their named versions, sealed again, and
/// drops the others. A move that leaves one out, or stops at one that isn't
/// ciphertext, changes nothing.
fn encryption_named_versions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let desktop = device(env, &ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    let page = ws.create("/pages", json!({ "title": "Ideas", "body": "Grow beans" }))?;
    let versions = format!("/pages/{page}/versions");
    ws.patch(&format!("/pages/{page}"), json!({ "body": "Beans" }))?
        .ok()?;
    let draft = ws.create(&versions, json!({ "name": "First draft" }))?;
    let named = format!("{ENCRYPT_PAGES}/named_versions");
    ws.get(&format!("{named}?counts=1"))?
        .same("", json!({ "named": 1, "unnamed": 1, "files": 0 }))?;

    let read = || -> Result<Vec<Value>, String> {
        let mut rows = sealed(&ws.get(&named)?)?;
        for row in &mut rows {
            row["name_ciphertext"] = json!(blob()?);
        }
        Ok(rows)
    };
    let put = |key_version: u32, named: &[Value]| -> Result<Resp, String> {
        let records = sealed(&ws.get(&format!("{ENCRYPT_PAGES}/records"))?)?;
        let attached = sealed(&ws.get(&format!("{ENCRYPT_PAGES}/attached"))?)?;
        let grant = key_grant(ws.account_id, &kim.key, &kim, "pages", key_version)?;
        call(
            env,
            &ws,
            &desktop.token,
            "PUT",
            ENCRYPT_PAGES,
            json!({ "key_version": key_version, "records": records, "attached": attached,
                    "named_versions": named, "grants": [grant] }),
        )
    };
    let changed = "records changed since they were read; read them again and retry";

    let plain = ws.get(&named)?;
    plain.same("/0/data", json!({ "title": "Ideas", "body": "Beans" }))?;
    plain.same("/0/name", json!("First draft"))?;
    let before = ws.get(&versions)?.body;
    put(1, &[])?.refused(409, changed)?;
    let mut broken = read()?;
    broken[0]["name_ciphertext"] = json!("First draft");
    put(1, &broken)?.refused(422, "Ciphertext is not an encrypted value")?;
    ws.get(&versions)?.same("", before)?;
    ws.get(&format!("{versions}/{draft}"))?
        .same("/body", json!("Beans"))?;
    ws.get(&format!("/pages/{page}"))?
        .same("/body", json!("Beans"))?;

    let stale = read()?;
    ws.patch(
        &format!("{versions}/{draft}"),
        json!({ "name": "Second draft" }),
    )?
    .ok()?;
    put(1, &stale)?.refused(409, changed)?;

    for key_version in [1, 2] {
        let sent = read()?;
        put(key_version, &sent)?.same("/encrypted_collections/pages", json!(key_version))?;
        let list = ws.get(&versions)?;
        if list.pluck("", "id") != [json!(draft)] {
            return Err(format!("only the named version stays: {}", list.body));
        }
        list.same("/0/name", Value::Null)?;
        list.same("/0/ciphertext", sent[0]["name_ciphertext"].clone())?;
        list.same("/0/key_version", json!(key_version))?;
        let version = ws.get(&format!("{versions}/{draft}"))?;
        version.same("/ciphertext", sent[0]["ciphertext"].clone())?;
        version.same("/body", Value::Null)?;
    }

    // Names are sealed from here on.
    ws.post(&versions, json!({ "name": "Third draft" }))?
        .status(403)?;
    let id = Uuid::new_v4().to_string();
    let name = json!({ "id": id, "ciphertext": blob()?, "key_version": 2 });
    ws.post(&versions, name.clone())?.same("/id", json!(id))?;
    // A page made with no text is not sealed, so it has no key version to
    // open a sealed name with later.
    let blank = ws.create("/pages", json!({}))?;
    ws.post(&format!("/pages/{blank}/versions"), name)?
        .refused(422, "This note is blank")
}

/// Turning on encryption for pages: the device reads every page, sends each
/// one sealed, and the new key wrapped for every member.
fn encryption_pages(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let desktop = device(env, &ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    let lee = member_key(env, ws.account_id)?;
    ws.create("/pages", json!({ "title": "Ideas", "body": "Grow beans" }))?;
    ws.create("/pages", json!({ "title": "Journal" }))?;
    ws.create(
        "/calendar_events",
        json!({ "title": "Lunch with Lee", "starts_at": "2026-11-12T12:00:00Z",
                "ends_at": "2026-11-12T13:00:00Z", "location": "Cafe" }),
    )?;
    let events = ws.get("/extensions/aquamarine/encryption/calendar_events/records")?;
    env.expect(&events, "encryption_core_records_calendar_events")?;
    events.same("/0/data/location", json!("Cafe"))?;

    let read = ws.get(&format!("{ENCRYPT_PAGES}/records"))?;
    env.expect(&read, "encryption_core_records_pages")?;
    let records = sealed(&read)?;
    if records.len() < 2 {
        return Err(format!(
            "records: expected both pages, got {}",
            records.len()
        ));
    }
    let put = |body: Value| call(env, &ws, &desktop.token, "PUT", ENCRYPT_PAGES, body);
    let to_kim = key_grant(ws.account_id, &kim.key, &kim, "pages", 1)?;
    let to_lee = key_grant(ws.account_id, &lee.key, &kim, "pages", 1)?;
    put(json!({ "key_version": 1, "records": records, "grants": [to_kim] }))?
        .refused(422, "the new key must be wrapped for Lee too")?;
    let mut stale = records.clone();
    stale[0]["updated_at"] = json!("2020-01-01T00:00:00.000Z");
    let changed = "records changed since they were read; read them again and retry";
    put(json!({ "key_version": 1, "records": stale, "grants": [to_kim, to_lee] }))?
        .refused(409, changed)?;
    put(json!({ "key_version": 1, "records": records[1..], "grants": [to_kim, to_lee] }))?
        .refused(409, changed)?;

    let resp = put(json!({ "key_version": 1, "records": records, "grants": [to_kim, to_lee] }))?;
    env.expect_free(
        &resp,
        "encryption_update_pages",
        &["/encrypted_collections"],
    )?;
    resp.same("/encrypted_collections/pages", json!(1))?;

    let read = ws.get(&format!("{ENCRYPT_PAGES}/records"))?;
    for (record, sent) in read.body.as_array().into_iter().flatten().zip(&records) {
        if record["ciphertext"] != sent["ciphertext"] || record["key_version"] != json!(1) {
            return Err(format!("{}: not stored as sent", record["id"]));
        }
        if record.get("data").is_some() {
            return Err(format!("{}: plain fields are left", record["id"]));
        }
    }
    put(json!({ "key_version": 1, "records": [], "grants": [] }))?
        .refused(422, "key version must be 2")
}

/// Earlier AI runs held note text in their prompt, quoted selection and
/// transcript; once the notes are encrypted none is kept, and the run's
/// flags stay.
fn encryption_clears_prompts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for (prompt, context) in [
        (
            "Met Lee for lunch",
            json!({ "capture": true, "screen": "capture" }),
        ),
        (
            "What does this mean?",
            json!({ "light": true, "selection": "Grow beans", "page_id": Uuid::new_v4().to_string() }),
        ),
    ] {
        env.exec(
            sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, transcript, reply, status, created_at, updated_at) VALUES ($1, $2, $3, $1, $4, $5, $6, 'Done.', 'done', now(), now())")
                .bind(Uuid::new_v4())
                .bind(ws.user_id)
                .bind(ws.account_id)
                .bind(prompt)
                .bind(context)
                .bind(json!([{ "role": "user", "content": prompt }])),
        )?;
    }
    encrypt_pages(env, &ws)?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM ai_runs WHERE account_id = $1 AND (prompt <> '' OR context ? 'selection' OR transcript <> '[]'::jsonb)",
        )
        .bind(ws.account_id),
    )?;
    if left != 0 {
        return Err(format!("{left} runs still hold note text"));
    }
    let flags: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM ai_runs WHERE account_id = $1 AND (context ? 'capture' OR context ? 'light')",
        )
        .bind(ws.account_id),
    )?;
    if flags != 2 {
        return Err(format!(
            "expected both runs to keep their flags, {flags} did"
        ));
    }
    Ok(())
}

/// Stored answers keep the ids of the records they show, not the titles of
/// those encrypted since, nor text that may quote them. A task and a
/// Google event stay plain and keep theirs. An answer still being written
/// loses its titles, and the reasons beside them, when it ends.
fn encryption_clears_titles(env: &Env) -> Outcome {
    for (extension, collection, read) in [
        (EXTENSION, "pages", "notes_get"),
        (EXTENSION, "calendar_events", "events_list"),
        ("people", "people", "people_get"),
    ] {
        let ws = env.workspace()?;
        let person = super::extensions::person(&ws)?.replace("people/", "");
        let note = ws.create("/pages", json!({ "title": "Ideas", "body": "Grow beans" }))?;
        let task = ws.create("/tasks", json!({ "title": "Water beans" }))?;
        let day = json!({
            "title": "Dentist", "starts_at": "2026-12-28T10:00:00Z", "ends_at": "2026-12-28T11:00:00Z",
        });
        let event = ws.create("/calendar_events", day)?;
        let google = env.insert(
            sqlx::query("INSERT INTO calendar_events (account_id, title, source, starts_at, ends_at, created_at, updated_at) VALUES ($1, 'Swim', 'google', now(), now(), now(), now()) RETURNING id")
                .bind(ws.account_id),
        )?;
        let google = google.to_string();
        // With `words`, as the model wrote the list.
        let shown = |encrypted: &str, words: bool| {
            let title = |id: &str, title: &str| {
                if id == encrypted {
                    Value::Null
                } else {
                    json!(title)
                }
            };
            let item = |kind: &str, id: &str, name: &str| {
                let mut item = json!({ "kind": kind, "id": id, "title": title(id, name) });
                if words {
                    item["reason"] = json!("Lee asked about it");
                }
                item
            };
            let (heading, empty) = if words {
                (json!("Before the dentist"), json!("No beans"))
            } else {
                (json!(""), Value::Null)
            };
            json!([
                { "type": "records", "title": heading, "empty": empty, "items": [
                    item("note", &note, "Ideas"),
                    item("task", &task, "Water beans"),
                    item("event", &event, "Dentist"),
                    item("event", &google, "Swim"),
                    item("person", &person, "Lee"),
                ] },
                { "type": "sources", "notes": [{ "id": note, "title": title(&note, "Ideas") }], "web": false, "urls": [] },
            ])
        };
        let encrypted = match collection {
            "pages" => &note,
            "calendar_events" => &event,
            _ => &person,
        };
        let plain = shown("", true);
        let mut quoting = plain.clone();
        for block in [
            json!({ "type": "actions", "items": [{ "label": "Open it", "prompt": "Open Ideas" }] }),
            json!({ "type": "journal", "links": [{ "words": "dentist", "record": format!("aquamarine/event-{event}") }] }),
            json!({ "type": "filing", "anchor": null, "kind": "append", "destination_id": note, "title": "Beans", "confidence": 0.9, "reason": "It is about Ideas" }),
        ] {
            quoting.as_array_mut().ok_or("no blocks")?.push(block);
        }
        let mut drawing = json!({ "type": "drawing", "parts": [{
            "kind": "diagram", "title": "Ideas", "notes": [{ "id": note }],
            "items": [{ "name": "Ideas" }], "arrows": [], "text": "Ideas\nIdeas\nFrom your notes.",
        }] });
        quoting
            .as_array_mut()
            .ok_or("no blocks")?
            .push(drawing.clone());
        let sheet = json!({
            "type": "sheet", "v": 1, "title": "Ideas", "waits": "9999-12-31",
            "list": { "title": "Bring", "items": [{ "id": "p1", "text": "Beans", "who": "Lee" }] },
        });
        quoting
            .as_array_mut()
            .ok_or("no blocks")?
            .push(sheet.clone());
        // One that doesn't name the record it was made from.
        let mut written = plain.clone();
        written.as_array_mut().ok_or("no blocks")?.push(sheet);
        drawing["parts"][0]["notes"] = json!([]);
        written.as_array_mut().ok_or("no blocks")?.push(drawing);
        let run = |status: &str, tool: &str, blocks: &Value| -> Result<Uuid, String> {
            env.insert(
                sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, transcript, blocks, reply, status, created_at, updated_at) VALUES ($1, $2, $3, $1, 'What is on?', '{}', $4, $5, 'Done.', $6, now(), now()) RETURNING id")
                    .bind(Uuid::new_v4())
                    .bind(ws.user_id)
                    .bind(ws.account_id)
                    .bind(json!([{ "role": "assistant", "content": [{ "type": "tool_use", "name": tool }] }]))
                    .bind(blocks)
                    .bind(status.to_string()),
            )
        };
        let other = run("done", "tasks_list", &quoting)?;
        let reader = run("done", read, &quoting)?;
        let going = run("running", "tasks_list", &plain)?;
        let late = run("running", "tasks_list", &plain)?;
        encrypt(env, &ws, extension, collection)?;
        // Its last save, with what it read before.
        env.exec(
            sqlx::query("UPDATE ai_runs SET transcript = $2, reply = 'Grow beans.' WHERE id = $1")
                .bind(late)
                .bind(json!([{ "role": "assistant", "content": [{ "type": "tool_use", "name": read }] }])),
        )?;
        ws.post(&format!("/ai/runs/{late}/cancel"), json!({}))?
            .ok()?;
        let reply: String =
            env.scalar(sqlx::query_scalar("SELECT reply FROM ai_runs WHERE id = $1").bind(late))?;
        if !reply.starts_with("Removed: this answer read ") {
            return Err(format!(
                "{collection}: an answer that ended after it kept {reply}"
            ));
        }
        // What the agent, which read the records before, writes after it.
        env.exec(
            sqlx::query("UPDATE ai_runs SET blocks = $2 WHERE id = $1")
                .bind(going)
                .bind(&written),
        )?;
        ws.post(&format!("/ai/runs/{going}/cancel"), json!({}))?
            .ok()?;
        for (name, id, want) in [
            (
                "an answer from other records",
                other,
                shown(encrypted, false),
            ),
            ("an answer that read them", reader, json!([])),
            (
                "an answer that read them and ended after it",
                late,
                json!([]),
            ),
            (
                "an answer still being written",
                going,
                shown(encrypted, false),
            ),
        ] {
            let kept: Value = env
                .scalar(sqlx::query_scalar("SELECT blocks FROM ai_runs WHERE id = $1").bind(id))?;
            if kept != want {
                return Err(format!("{collection}: {name} kept {kept}, not {want}"));
            }
        }
    }
    Ok(())
}

/// Changes to notes keep none of the notes' text once notes are encrypted,
/// and one that waits keeps the folder it moves a note to or the consent to
/// take a page down. An answer that read notes says
/// that it was removed, and nothing about where it came from.
fn encryption_clears_changes(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let folder = ws.create("/pages", json!({ "title": "Garden", "kind": "folder" }))?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Beans", "body": "Grow beans\n\nWater beans" }),
    )?;
    let other = ws.create(
        "/pages",
        json!({ "title": "More beans", "body": "Dry beans" }),
    )?;
    let moves = json!({ "id": note, "parent_id": folder });
    for (tool, args) in [
        ("notes_move", moves.clone()),
        (
            "notes_replace_line",
            json!({ "id": note, "line": "Grow beans", "text": "Sow beans" }),
        ),
        (
            "notes_insert_after",
            json!({ "id": note, "after": "Sow beans", "text": "Pick beans" }),
        ),
        ("notes_merge", json!({ "id": note, "from": other })),
        ("notes_archive", json!({ "id": note })),
    ] {
        let id = super::ai::proposed(&ws, run, tool, args)?;
        ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
            .same("/status", json!("applied"))
            .map_err(|e| format!("{tool}: {e}"))?;
    }
    let waiting = super::ai::proposed(&ws, run, "notes_move", moves.clone())?;
    let consent = json!({ "id": note, "confirm_takedown": true });
    let takedown = super::ai::proposed(&ws, run, "notes_unpublish", consent.clone())?;
    let meeting = super::ai::proposed(
        &ws,
        run,
        "meetings_tasks",
        json!({ "page_id": note, "tasks": [{ "title": "Buy beans" }] }),
    )?;
    let failed = super::ai::proposed(&ws, run, "notes_move", moves.clone())?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET status = 'failed', error = 'The note “Old beans” was deleted.', wait_reason = 'Written without a full name: “beans”' WHERE id = $1")
            .bind(failed),
    )?;
    let answer = env.insert(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, transcript, reply, status, created_at, updated_at) VALUES ($1, $2, $3, $1, 'When do I sow?', '{\"search_first\": true}', $4, 'Sow beans in May.', 'done', now(), now()) RETURNING id")
            .bind(Uuid::new_v4())
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(json!([{ "role": "assistant", "content": [{ "type": "tool_use", "name": "notes_get" }] }])),
    )?;
    encrypt_core(env, &ws, "pages")?;
    let kept: Value = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]') FROM ai_actions a \
             WHERE account_id = $1 AND to_jsonb(a)::text ILIKE '%beans%'",
        )
        .bind(ws.account_id),
    )?;
    if kept != json!([]) {
        return Err(format!("changes kept the notes' text: {kept}"));
    }
    for (id, want) in [
        (waiting, moves),
        (takedown, consent),
        (meeting, json!({ "page_id": note })),
    ] {
        let left: Value = env.scalar(
            sqlx::query_scalar("SELECT arguments FROM ai_actions WHERE id = $1").bind(id),
        )?;
        if left != want {
            return Err(format!("a change that waits kept {left}, not {want}"));
        }
    }
    ws.get(&format!("/ai/runs/{answer}"))?.same(
        "/blocks",
        json!([{ "type": "text", "text": "Removed: this answer read Aquamarine records that are now end-to-end encrypted." }]),
    )
}

/// A tool that reads several kinds of record counts only with a record of
/// the collection that is encrypted.
fn encryption_removes_shared_reads(env: &Env) -> Outcome {
    let task = json!({ "kind": "task", "id": "1", "changes": [] });
    let events = json!({ "tasks": [], "events": [{ "id": "1", "title": "Dentist" }] });
    for (collection, tool, read, other) in [
        (
            "pages",
            "records_history",
            json!({ "kind": "page", "id": "1", "changes": [] }),
            &task,
        ),
        (
            "calendar_events",
            "records_history",
            json!({ "kind": "event", "id": "1", "changes": [] }),
            &task,
        ),
        (
            "calendar_events",
            "search",
            events,
            &json!({ "tasks": [{ "id": "1" }], "events": [] }),
        ),
    ] {
        let ws = env.workspace()?;
        let run = |result: &Value| -> Result<Uuid, String> {
            env.insert(
                sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, transcript, reply, status, created_at, updated_at) VALUES ($1, $2, $3, $1, 'What changed?', '{}', $4, 'Done.', 'done', now(), now()) RETURNING id")
                    .bind(Uuid::new_v4())
                    .bind(ws.user_id)
                    .bind(ws.account_id)
                    .bind(json!([
                        { "role": "assistant", "content": [{ "type": "tool_use", "id": "c", "name": tool }] },
                        { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "c", "content": result.to_string() }] },
                    ])),
            )
        };
        let (reader, other) = (run(&read)?, run(other)?);
        encrypt_core(env, &ws, collection)?;
        for (id, removed) in [(reader, true), (other, false)] {
            let reply: String =
                env.scalar(sqlx::query_scalar("SELECT reply FROM ai_runs WHERE id = $1").bind(id))?;
            if reply.starts_with("Removed: ") != removed {
                return Err(format!("{collection}, {tool}: the reply is {reply}"));
            }
        }
    }
    Ok(())
}

/// Reminders already sent lose the titles of the workspace's own events, and
/// so does a digest that lists them. A Google event stays plain.
fn encryption_clears_reminders(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": "2026-12-28T10:00:00Z", "ends_at": "2026-12-28T11:00:00Z" }),
    )?;
    let google = env.insert(
        sqlx::query("INSERT INTO calendar_events (account_id, title, source, starts_at, ends_at, created_at, updated_at) VALUES ($1, 'Swim', 'google', now(), now(), now(), now()) RETURNING id")
            .bind(ws.account_id),
    )?;
    let sent = |kind: &str, title: &str, body: &str, data: Value| {
        env.insert(
            sqlx::query("INSERT INTO notifications (account_id, user_id, kind, title, body, data, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, now(), now()) RETURNING id")
                .bind(ws.account_id)
                .bind(ws.user_id)
                .bind(kind.to_string())
                .bind(title.to_string())
                .bind(body.to_string())
                .bind(data),
        )
    };
    let of = |id: &str| json!({ "event_id": id });
    let own = sent("event_reminder", "Dentist", "10:00", of(&event))?;
    let gone = sent(
        "event_reminder",
        "Dentist",
        "10:00",
        of(&Uuid::new_v4().to_string()),
    )?;
    let swim = sent("event_reminder", "Swim", "11:00", of(&google.to_string()))?;
    let digest = sent(
        "digest",
        "Digest, 2 notifications",
        "Dentist, Swim",
        json!({}),
    )?;
    encrypt_core(env, &ws, "calendar_events")?;
    for (id, want) in [
        (own, json!(["Event", "10:00"])),
        (gone, json!(["Event", "10:00"])),
        (swim, json!(["Swim", "11:00"])),
        (digest, json!(["Digest, 2 notifications", null])),
    ] {
        let kept: Value = env.scalar(
            sqlx::query_scalar(
                "SELECT jsonb_build_array(title, body) FROM notifications WHERE id = $1",
            )
            .bind(id),
        )?;
        if kept != want {
            return Err(format!("a notification says {kept}, not {want}"));
        }
    }
    Ok(())
}

fn encryption_refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/extensions/aquamarine/encryption/tasks/records")?
        .refused(404, "not found")?;
    let desktop = device(env, &ws, ws.token.clone())?;
    let (resp, kim) = create_key(env, &ws, &desktop)?;
    resp.status(201)?;
    let put = |token: &str, path: &str, body: Value| call(env, &ws, token, "PUT", path, body);
    put(
        &desktop.token,
        "/extensions/recipes/encryption/recipes",
        json!({}),
    )?
    .refused(404, "not found")?;

    let laptop = device(env, &ws, env.session(ws.identity_id, None, None)?)?;
    put(&laptop.token, ENCRYPT_PAGES, json!({ "key_version": 1 }))?.refused(
        422,
        "only a desktop device that holds the whole account key can change a collection's encryption",
    )?;
    put(&desktop.token, ENCRYPT_PAGES, json!({ "key_version": 2 }))?
        .refused(422, "key version must be 1")?;
    put(
        &desktop.token,
        ENCRYPT_PAGES,
        json!({ "key_version": 1, "revoke_session_ids": [desktop.id.to_string()] }),
    )?
    .refused(422, "the session making this change cannot revoke itself")?;

    let (_, lee, _, _) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    put(
        &desktop.token,
        ENCRYPT_PAGES,
        json!({ "key_version": 1, "records": [], "grants": [key_grant(ws.account_id, &kim.key, &kim, "pages", 1)?] }),
    )?
    .refused(
        422,
        "Lee must set up an account key before this workspace can encrypt",
    )
}

/// An account key for `identity`, stored as the device would have sent it.
fn stored_key(env: &Env, identity: Uuid) -> Result<Account, String> {
    let mut account = new_key(identity, 1);
    let key = &account.key;
    let id = env.insert(
        sqlx::query(
            "INSERT INTO identity_keys (identity_id, version, encryption_public_key, signing_public_key, \
             recovery_public_key, self_signature, recovery_check, created_at, updated_at) \
             VALUES ($1, 1, $2, $3, $4, $5, $6, now(), now()) RETURNING id",
        )
        .bind(identity)
        .bind(key.encryption_public_key.clone())
        .bind(key.signing_public_key.clone())
        .bind(key.recovery_public_key.clone())
        .bind(key.self_signature.clone())
        .bind(blob()?),
    )?;
    account.key.id = id.to_string();
    Ok(account)
}

/// A member who wrapped a collection key to the owner, which the owner's
/// device has not countersigned, cannot leave, be removed or delete their
/// account without `confirm_unopened_keys`. Confirmed, they delete their
/// account. The owner keeps the row (its signer gone, as when a member is
/// removed and the owner's device no longer trusts their key), and the
/// collection is listed for re-keying, which gives the owner a key their
/// own device signs.
fn member_deletes_account(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (lee_identity, lee, lee_email, lee_token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let kim = stored_key(env, ws.identity_id)?;
    let lee = stored_key(env, lee_identity)?;
    install(env, ws.account_id, json!({ "pages": 1 }))?;
    let to_kim = seed_key(
        env,
        &key_grant(ws.account_id, &kim.key, &lee, "pages", 1)?,
        &lee.key,
    )?;
    seed_key(
        env,
        &key_grant(ws.account_id, &lee.key, &lee, "pages", 1)?,
        &lee.key,
    )?;

    // Kim's device has not countersigned the key Lee signed for it, so Lee
    // leaving, being removed or deleting the account asks first.
    let unopened = "1 encrypted collection has a key the other members' devices haven't \
                    opened yet. They open it the next time they use the app.";
    let asks_first = |resp: Resp| -> Outcome {
        resp.refused(409, unopened)?;
        resp.same("/code", json!("unopened_keys"))?;
        resp.same("/count", json!(1))
    };
    asks_first(env.call(
        "DELETE",
        "/settings/membership",
        Some(&lee_token),
        Some(&ws.account()),
        Body::None,
    )?)?;
    let membership: Uuid = env.scalar(
        sqlx::query_scalar(
            "SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id \
             WHERE m.account_id = $1 AND u.identity_id = $2",
        )
        .bind(ws.account_id)
        .bind(lee_identity),
    )?;
    asks_first(ws.delete(&format!("/settings/members/{membership}"))?)?;

    let sent = profile_code(env, &lee_email, "203.0.113.210")?;
    asks_first(env.call(
        "DELETE",
        "/profile",
        Some(&lee_token),
        None,
        Body::Json(&sent),
    )?)?;
    // The refusal keeps the code, which the confirmed delete then uses.
    env.call(
        "DELETE",
        "/profile",
        Some(&lee_token),
        None,
        Body::Json(&json!({ "code": sent["code"], "pending": sent["pending"], "confirm_unopened_keys": true })),
    )?
    .status(204)?;

    let signer: Option<Uuid> = env.scalar(
        sqlx::query_scalar("SELECT signer_id FROM collection_keys WHERE id = $1").bind(to_kim),
    )?;
    if signer.is_some() {
        return Err("the owner's key row still names the deleted member's key".into());
    }
    let rekey: Value = env.scalar(
        sqlx::query_scalar("SELECT collections_to_rekey FROM accounts WHERE id = $1")
            .bind(ws.account_id),
    )?;
    let listed = rekey
        .as_array()
        .is_some_and(|l| l.contains(&json!({ "extension_id": EXTENSION, "collection": "pages" })));
    if !listed {
        return Err(format!("pages is not listed for re-keying: {rekey}"));
    }
    Ok(())
}
