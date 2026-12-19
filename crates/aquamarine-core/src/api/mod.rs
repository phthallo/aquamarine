//! The JSON the server's REST API under `/api/v1` answers.
//!
//! - A field the server always sends, possibly as null, is an `Option` that
//!   is written back as null. A field it sends only some of the time is
//!   left out when `None`.
//! - Timestamps and dates stay the strings the server sends.
//! - Fields this module does not know are ignored on read.
pub mod ai;
#[cfg(feature = "client")]
pub mod client;
pub mod crash;
pub mod focus;
pub mod keys;
pub mod notifications;
#[cfg(all(feature = "client", unix))]
pub mod private_file;
pub mod projects;
pub mod routines;
pub mod session;
pub mod settings;
pub mod tasks;
pub mod workspace;

use serde::{Deserialize, Serialize};

/// An account as listed for the signed-in person.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AccountRef {
    pub id: String,
    pub name: String,
    /// False until someone finished the workspace's onboarding.
    pub onboarded: bool,
    /// The signed-in user joined after that and still owes their own steps
    /// (`Account::setup_pending`). Sent only when true.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub setup_pending: bool,
}
