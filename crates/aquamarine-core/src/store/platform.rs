//! What a client gives the store: somewhere to keep data, a way to reach
//! the server, a clock, and the workspace's collection keys.
use std::future::Future;
use std::rc::Rc;

use crate::sealed::{CollectionKey, EventText, PageText};

/// A string key-value store that keeps its contents across restarts, such
/// as `localStorage` or a table in SQLite. Each `set` replaces the whole
/// value, so the store needs no transactions: everything one workspace
/// keeps on the device is written as one value.
pub trait Storage {
    fn get(&self, key: &str) -> Option<String>;
    fn set(&mut self, key: &str, value: &str) -> Result<(), StorageError>;
    fn remove(&mut self, key: &str);
}

/// The device could not save, for example because its disk is full.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StorageError(pub String);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Patch,
    Put,
    Delete,
}

/// One call to the server's `/api/v1`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Request {
    pub method: Method,
    /// Below `/api/v1`, with the query string: `/pages?archived=1`.
    pub path: String,
    /// JSON, sent with `Content-Type: application/json`.
    pub body: Option<String>,
    /// Sent as `Authorization: Bearer <token>`.
    pub token: String,
    /// Sent as `X-Aquamarine-Account`.
    pub account: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub body: String,
}

/// No answer: no network, a timeout, or the server is down.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unreachable;

/// Sends requests to the server the user signed in to. The future need not
/// be `Send`, so a browser `fetch` can implement it.
pub trait Transport {
    fn send(&self, request: Request) -> impl Future<Output = Result<Response, Unreachable>>;
}

/// Milliseconds since the Unix epoch. `std::time` panics on
/// wasm32-unknown-unknown, so the client supplies the time.
pub trait Clock {
    fn now_ms(&self) -> i64;
}

/// Whether the workspace encrypts a collection end to end, and the key to
/// it if this device holds one.
pub enum Encryption<T> {
    Plain,
    /// `None`: encrypted, and this device has no key. Writes that need
    /// sealing are refused, and sealed records stay locked.
    Sealed(Option<Rc<CollectionKey<T>>>),
}

/// The current workspace's collection keys, as the client loaded them from
/// its grants.
pub trait Keys {
    fn pages(&self) -> Encryption<PageText>;
    fn events(&self) -> Encryption<EventText>;
    /// The pages key of `version`, current or earlier, when this device
    /// holds it: text kept sealed before a rotation opens with it and is
    /// sealed again under the current key.
    fn pages_at(&self, version: u32) -> Option<Rc<CollectionKey<PageText>>>;
    fn events_at(&self, version: u32) -> Option<Rc<CollectionKey<EventText>>>;
    /// Reads the workspace's encryption state and keys again, after the
    /// server refused plain text because another device turned encryption
    /// on.
    fn reload(&self) -> impl Future<Output = ()>;
}
