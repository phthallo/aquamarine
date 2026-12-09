// The strings an identity key signs and the associated data its wrapped
// values bind. Must match clients/app/src/account_keys.ts,
// clients/app/src/collection_crypto.ts and
// clients/app/src-tauri/src/keys/messages.rs byte for byte.
use crate::IdentityKey;

pub fn identity_key(key: &IdentityKey) -> String {
    format!(
        "identity-key|{}|{}|{}|{}|{}",
        key.identity_id,
        key.version,
        key.encryption_public_key,
        key.signing_public_key,
        key.recovery_public_key
    )
}

pub fn rotation(key: &IdentityKey) -> String {
    format!("rotate|{}", identity_key(key))
}

pub fn device(
    identity_id: &str,
    version: u32,
    session_id: &str,
    public_key: &str,
    signing: bool,
) -> String {
    let access = if signing { "full" } else { "decrypt" };
    format!("device|{identity_id}|{version}|{session_id}|{public_key}|{access}")
}

pub fn verification(key: &IdentityKey) -> String {
    format!(
        "verify|{}|{}|{}|{}",
        key.identity_id, key.version, key.encryption_public_key, key.signing_public_key
    )
}

pub fn collection_grant(
    account_id: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
    public_key: &str,
    ephemeral: &str,
    wrapped: &str,
) -> String {
    format!(
        "collection-key|{account_id}|{extension_id}|{collection}|{version}|{public_key}|{ephemeral}|{wrapped}"
    )
}

/// What a part of the account key wrapped to a device is bound to. `part`
/// is "encryption" or "signing".
pub fn identity_grant_aad(public_key: &str, identity_id: &str, version: u32, part: &str) -> String {
    format!("identity|{public_key}|{identity_id}|{version}|{part}")
}

pub fn collection_grant_aad(
    public_key: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
) -> String {
    format!("grant|{public_key}|{extension_id}|{collection}|{version}")
}

pub fn record_aad(
    account_id: &str,
    extension_id: &str,
    collection: &str,
    record_id: &str,
    version: u32,
) -> String {
    format!("record|{account_id}|{extension_id}|{collection}|{record_id}|{version}")
}

pub fn key_token(account_id: &str, public_key: &str) -> String {
    format!("key-token|{account_id}|{public_key}")
}

pub fn token_aad(public_key: &str) -> String {
    format!("token|{public_key}")
}

/// What a keyed run may still do after it has read encrypted data, as the
/// member confirmed it on the desktop.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AfterRead {
    pub search: bool,
    pub save: bool,
}

// What a collection key wrapped for a workflow is bound to. `expires_at` is
// UTC as `2027-01-06T00:00:00Z`. `search_host` is empty when `web_search` is
// false.
#[allow(clippy::too_many_arguments)]
pub fn workflow_key_aad(
    account_id: &str,
    workflow_id: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
    expires_at: &str,
    provider_host: &str,
    search_host: &str,
    web_search: bool,
    after_read: AfterRead,
) -> String {
    let web_search = u8::from(web_search);
    let search_after_read = u8::from(after_read.search);
    let save_after_read = u8::from(after_read.save);
    format!(
        "workflow-key|{account_id}|{workflow_id}|{extension_id}|{collection}|{version}|{expires_at}\
         |{provider_host}|{search_host}|{web_search}|{search_after_read}|{save_after_read}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_workflow_key_aad_names_the_hosts_web_search_and_after_read_last() {
        let account = "5f0c1d2e-3a4b-4c5d-8e6f-708192a3b4c5";
        let workflow = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d";
        assert_eq!(
            workflow_key_aad(
                account,
                workflow,
                "aquamarine",
                "pages",
                1,
                "2027-01-06T00:00:00Z",
                "api.anthropic.com",
                "api.search.brave.com",
                true,
                AfterRead {
                    search: true,
                    save: false
                },
            ),
            "workflow-key|5f0c1d2e-3a4b-4c5d-8e6f-708192a3b4c5|9a8b7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d\
             |aquamarine|pages|1|2027-01-06T00:00:00Z|api.anthropic.com|api.search.brave.com|1|1|0"
        );
        assert!(
            workflow_key_aad(
                account,
                workflow,
                "aquamarine",
                "pages",
                1,
                "2027-01-06T00:00:00Z",
                "api.anthropic.com",
                "api.search.brave.com",
                true,
                AfterRead {
                    search: false,
                    save: true
                },
            )
            .ends_with("|1|0|1")
        );
        assert_eq!(
            workflow_key_aad(
                account,
                workflow,
                "aquamarine",
                "calendar_events",
                3,
                "2027-01-06T00:00:00Z",
                "127.0.0.1:11434",
                "",
                false,
                AfterRead::default(),
            ),
            "workflow-key|5f0c1d2e-3a4b-4c5d-8e6f-708192a3b4c5|9a8b7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d\
             |aquamarine|calendar_events|3|2027-01-06T00:00:00Z|127.0.0.1:11434||0|0|0"
        );
    }
}
