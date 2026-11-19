// Records of the built-in collections that a device encrypts end to end
// (app/models/concerns/sealed.rb on the server, clients/app/src/sealing.ts
// in the web client). A sealed record's ciphertext holds its text fields as
// one JSON object, bound to the record by CollectionCrypto.record_aad.
//
// A `Sealed<T>` only comes from `Sealed::seal` or from the wire, so text
// sent as a sealed record has always been encrypted first.
use std::fmt;
use std::marker::PhantomData;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use crate::crypto::{self, KEY_BYTES};
use crate::{Error, Result, messages};

// The extension id the built-in collections' keys are held under.
const CORE: &str = "aquamarine";

/// The key of one of the account's built-in collections, at one version.
/// `T` is the collection's text, so a key opens and seals only its own
/// collection's records:
///
/// ```compile_fail
/// use aquamarine_core::{crypto, sealed::{CollectionKey, EventText, PageText, SealedPage}};
/// let events = CollectionKey::<EventText>::new("a1", 1, crypto::random::<32>().as_ref()).unwrap();
/// let text = PageText { title: None, body: "plain".into() };
/// let page = SealedPage::seal(&events, "p1", &text);
/// ```
pub struct CollectionKey<T> {
    account_id: String,
    version: u32,
    key: Zeroizing<[u8; KEY_BYTES]>,
    text: PhantomData<fn() -> T>,
}

impl<T: Fields> CollectionKey<T> {
    pub fn new(account_id: &str, version: u32, key: &[u8]) -> Result<Self> {
        let key: [u8; KEY_BYTES] = key.try_into().map_err(|_| Error::KeyLength)?;
        Ok(Self {
            account_id: account_id.to_string(),
            version,
            key: Zeroizing::new(key),
            text: PhantomData,
        })
    }
}

/// A page's sealed text.
#[derive(Clone, PartialEq, Eq)]
pub struct PageText {
    /// `None` for a page sealed before titles were, whose plain `title`
    /// column still holds its title. Sealed as an empty title.
    pub title: Option<String>,
    pub body: String,
}

/// A calendar event's sealed text.
#[derive(Clone, PartialEq, Eq)]
pub struct EventText {
    pub title: String,
    pub location: String,
    pub meeting_url: String,
    /// Empty for an event sealed before events had descriptions.
    pub description: String,
    /// `None` for an event sealed before its record refs were, whose plain
    /// `record_refs` column still holds them. Sealed as no refs.
    pub record_refs: Option<Vec<String>>,
}

mod fields {
    use serde_json::{Map, Value};

    pub trait Fields: Sized {
        const COLLECTION: &'static str;
        fn to_json(&self) -> String;
        fn from_json(fields: &Map<String, Value>) -> Option<Self>;
    }
}

use fields::Fields;

// The fields in the order the server and the web client write them.
fn object(fields: &[(&str, &str)]) -> String {
    let members: Vec<String> = fields
        .iter()
        .map(|(name, value)| format!("{}:{}", Value::from(*name), Value::from(*value)))
        .collect();
    format!("{{{}}}", members.join(","))
}

fn text(fields: &Map<String, Value>, name: &str) -> Option<Option<String>> {
    match fields.get(name) {
        None => Some(None),
        Some(Value::String(value)) => Some(Some(value.clone())),
        Some(_) => None,
    }
}

fn required(fields: &Map<String, Value>, name: &str) -> Option<String> {
    text(fields, name).flatten()
}

impl Fields for PageText {
    const COLLECTION: &'static str = "pages";

    fn to_json(&self) -> String {
        let title = self.title.as_deref().unwrap_or("");
        object(&[("title", title), ("body", &self.body)])
    }

    fn from_json(fields: &Map<String, Value>) -> Option<Self> {
        Some(Self {
            title: text(fields, "title")?,
            body: required(fields, "body")?,
        })
    }
}

impl Fields for EventText {
    const COLLECTION: &'static str = "calendar_events";

    // The refs are joined with commas, as in the server's column.
    fn to_json(&self) -> String {
        let refs = self.record_refs.as_deref().unwrap_or_default().join(",");
        object(&[
            ("title", &self.title),
            ("location", &self.location),
            ("meeting_url", &self.meeting_url),
            ("description", &self.description),
            ("record_refs", &refs),
        ])
    }

    fn from_json(fields: &Map<String, Value>) -> Option<Self> {
        let record_refs = text(fields, "record_refs")?.map(|refs| match refs.as_str() {
            "" => Vec::new(),
            refs => refs.split(',').map(str::to_string).collect(),
        });
        Some(Self {
            title: required(fields, "title")?,
            location: required(fields, "location")?,
            meeting_url: required(fields, "meeting_url")?,
            description: text(fields, "description")?.unwrap_or_default(),
            record_refs,
        })
    }
}

/// A record's text as the server stores and sends it: `ciphertext` and
/// `key_version`, next to the record's other fields.
///
/// The only way to make one from text is [`Sealed::seal`]; text does not
/// convert into it:
///
/// ```compile_fail
/// use aquamarine_core::sealed::{PageText, SealedPage};
/// let text = PageText { title: None, body: "plain".into() };
/// let page: SealedPage = text.into();
/// ```
///
/// and its fields are private:
///
/// ```compile_fail
/// use aquamarine_core::sealed::SealedPage;
/// let page = SealedPage { ciphertext: "plain".into(), key_version: 1, text: Default::default() };
/// ```
///
/// Reading one from the wire refuses a `ciphertext` that is not a "v1"
/// value, so plain text read back cannot be sent on as sealed.
#[derive(Serialize, Deserialize)]
#[serde(bound = "", try_from = "Wire")]
pub struct Sealed<T> {
    ciphertext: String,
    key_version: u32,
    #[serde(skip)]
    text: PhantomData<fn() -> T>,
}

#[derive(Deserialize)]
struct Wire {
    ciphertext: String,
    key_version: u32,
}

impl<T> TryFrom<Wire> for Sealed<T> {
    type Error = Error;

    fn try_from(wire: Wire) -> Result<Self> {
        if !crypto::well_formed(&wire.ciphertext) {
            return Err(Error::Malformed);
        }
        Ok(Self {
            ciphertext: wire.ciphertext,
            key_version: wire.key_version,
            text: PhantomData,
        })
    }
}

impl<T> Sealed<T> {
    // For API rows that carry `ciphertext` and `key_version` next to fields
    // that decide whether the row is sealed at all.
    pub(crate) fn from_wire(ciphertext: String, key_version: u32) -> Result<Self> {
        Wire {
            ciphertext,
            key_version,
        }
        .try_into()
    }

    pub(crate) fn ciphertext(&self) -> &str {
        &self.ciphertext
    }
}

pub type SealedPage = Sealed<PageText>;
pub type SealedEvent = Sealed<EventText>;

impl<T: Fields> Sealed<T> {
    /// Encrypts `text` for record `record_id` under `key`.
    ///
    /// ```
    /// use aquamarine_core::{crypto, sealed::{CollectionKey, PageText, SealedPage}};
    /// let key = CollectionKey::<PageText>::new("a1", 1, crypto::random::<32>().as_ref()).unwrap();
    /// let text = PageText { title: Some("Notes".into()), body: "Hello".into() };
    /// let page = SealedPage::seal(&key, "p1", &text).unwrap();
    /// ```
    pub fn seal(key: &CollectionKey<T>, record_id: &str, text: &T) -> Result<Self> {
        let json = text.to_json();
        let ciphertext =
            crypto::encrypt(key.key.as_ref(), json.as_bytes(), &aad::<T>(key, record_id))?;
        Ok(Self {
            ciphertext,
            key_version: key.version,
            text: PhantomData,
        })
    }

    /// Fails with `Error::Decrypt` unless this was sealed for record
    /// `record_id` of this collection, under `key`.
    pub fn open(&self, key: &CollectionKey<T>, record_id: &str) -> Result<T> {
        if self.key_version != key.version {
            return Err(Error::Decrypt);
        }
        let json = crypto::decrypt(
            key.key.as_ref(),
            &self.ciphertext,
            &aad::<T>(key, record_id),
        )?;
        let fields: Map<String, Value> =
            serde_json::from_slice(&json).map_err(|_| Error::Malformed)?;
        T::from_json(&fields).ok_or(Error::Malformed)
    }

    /// The version of the collection key that opens this record.
    pub fn key_version(&self) -> u32 {
        self.key_version
    }
}

fn aad<T: Fields>(key: &CollectionKey<T>, record_id: &str) -> String {
    messages::record_aad(&key.account_id, CORE, T::COLLECTION, record_id, key.version)
}

impl<T> Clone for Sealed<T> {
    fn clone(&self) -> Self {
        Self {
            ciphertext: self.ciphertext.clone(),
            key_version: self.key_version,
            text: PhantomData,
        }
    }
}

impl<T> fmt::Debug for Sealed<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Sealed")
            .field("ciphertext", &self.ciphertext)
            .field("key_version", &self.key_version)
            .finish()
    }
}
