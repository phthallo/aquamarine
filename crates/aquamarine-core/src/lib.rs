#[cfg(feature = "agent")]
pub mod agent;
pub mod api;
#[cfg(feature = "dates")]
pub mod commitments;
pub mod crypto;
pub mod csv;
#[cfg(feature = "dates")]
pub mod dates;
mod error;
pub mod estimate;
pub mod failure;
#[cfg(feature = "dates")]
pub mod ics;
pub mod identity;
pub mod ink;
pub mod keys;
pub mod labels;
pub mod markdown;
#[cfg(feature = "dates")]
pub mod meetings;
#[cfg(feature = "dates")]
pub mod memory;
pub mod messages;
#[cfg(feature = "dates")]
pub mod note_agents;
#[cfg(feature = "dates")]
pub mod note_search;
pub mod note_write;
#[cfg(feature = "dates")]
pub mod people;
pub mod plan;
pub mod provider_error;
pub mod record_links;
#[cfg(feature = "dates")]
pub mod recurrence;
pub mod schedule;
pub mod task_words;
pub mod trust;
mod types;
pub mod typo;
pub mod untrusted;
#[cfg(feature = "dates")]
pub mod views;
pub mod workflow_steps;

pub use error::{Error, Result};
pub use types::IdentityKey;
