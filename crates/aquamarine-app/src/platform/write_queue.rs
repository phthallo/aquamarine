//! The order in which the web build's `Files` writes reach IndexedDB. Each
//! flush writes one batch in one transaction and the next batch waits for
//! it, so what is stored always matches the values at some earlier moment.
//! IndexedDB runs read-write transactions on one store in the order they
//! were made, so a batch taken out of turn (`take_all`, when the page is
//! hidden) still lands after the batches made before it.

use std::collections::HashMap;
use std::time::Duration;

/// How long to wait before each retry of a failed write; the last repeats.
const BACKOFF: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(30),
];

/// One key's write: its value, `None` for a removal.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Write {
    pub(crate) key: String,
    pub(crate) value: Option<String>,
    /// Order of the writes: a higher one replaced a lower one.
    seq: u64,
}

/// What to do after a batch failed.
#[derive(Debug, PartialEq)]
pub(crate) struct Retry {
    pub(crate) after: Duration,
    /// The first failure since the last write that succeeded, which is
    /// the one reported.
    pub(crate) first: bool,
}

#[derive(Default)]
pub(crate) struct WriteQueue {
    /// Writes not yet handed to a transaction: per key the latest.
    pending: Vec<Write>,
    /// Per key with a write pending or being written, the latest write's
    /// `seq`.
    latest: HashMap<String, u64>,
    next_seq: u64,
    flushing: bool,
    failures: usize,
}

impl WriteQueue {
    /// Queues a write. True when no flush is running, so the caller starts
    /// one.
    pub(crate) fn push(&mut self, key: &str, value: Option<String>) -> bool {
        self.next_seq += 1;
        let seq = self.next_seq;
        self.latest.insert(key.to_string(), seq);
        match self.pending.iter_mut().find(|w| w.key == key) {
            Some(write) => {
                write.value = value;
                write.seq = seq;
            }
            None => self.pending.push(Write {
                key: key.to_string(),
                value,
                seq,
            }),
        }
        self.claim()
    }

    /// Marks a flush as running. True when none was, so the caller starts
    /// one.
    pub(crate) fn claim(&mut self) -> bool {
        !std::mem::replace(&mut self.flushing, true)
    }

    /// The writes for the flush to do next. `None` ends the flush.
    pub(crate) fn next_batch(&mut self) -> Option<Vec<Write>> {
        if self.pending.is_empty() {
            self.flushing = false;
            return None;
        }
        Some(std::mem::take(&mut self.pending))
    }

    /// Every pending write, for a transaction made at once, outside the
    /// running flush.
    pub(crate) fn take_all(&mut self) -> Vec<Write> {
        std::mem::take(&mut self.pending)
    }

    /// `batch` is stored.
    pub(crate) fn written(&mut self, batch: &[Write]) {
        self.failures = 0;
        for write in batch {
            if self.latest.get(&write.key) == Some(&write.seq) {
                self.latest.remove(&write.key);
            }
        }
    }

    /// `batch` was not stored. Its writes go back to the front of the
    /// queue, except those a later write to the same key replaced.
    pub(crate) fn failed(&mut self, batch: Vec<Write>) -> Retry {
        let mut again: Vec<Write> = batch
            .into_iter()
            .filter(|w| self.latest.get(&w.key) == Some(&w.seq))
            .collect();
        again.append(&mut self.pending);
        self.pending = again;
        let after = BACKOFF[self.failures.min(BACKOFF.len() - 1)];
        self.failures += 1;
        Retry {
            after,
            first: self.failures == 1,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(value: &str) -> Option<String> {
        Some(value.to_string())
    }

    fn values(batch: &[Write]) -> Vec<(&str, Option<&str>)> {
        batch
            .iter()
            .map(|w| (w.key.as_str(), w.value.as_deref()))
            .collect()
    }

    #[test]
    fn a_batch_holds_the_latest_write_per_key() {
        let mut queue = WriteQueue::default();
        assert!(queue.push("a", set("1")));
        assert!(!queue.push("b", set("1")));
        assert!(!queue.push("a", set("2")));
        assert!(!queue.push("b", None));
        let batch = queue.next_batch().unwrap();
        assert_eq!(values(&batch), [("a", Some("2")), ("b", None)]);
    }

    #[test]
    fn writes_during_a_flush_go_in_the_next_batch_of_the_same_flush() {
        let mut queue = WriteQueue::default();
        assert!(queue.push("a", set("1")));
        assert_eq!(values(&queue.next_batch().unwrap()), [("a", Some("1"))]);
        // The first batch is being written; this one must not start a
        // second flush that could finish before it.
        assert!(!queue.push("a", None));
        assert_eq!(values(&queue.next_batch().unwrap()), [("a", None)]);
        assert_eq!(queue.next_batch(), None);
        assert!(queue.push("a", set("3")));
    }

    #[test]
    fn a_failed_batch_is_retried_before_later_writes_except_replaced_keys() {
        let mut queue = WriteQueue::default();
        queue.push("a", set("1"));
        queue.push("b", set("1"));
        let batch = queue.next_batch().unwrap();
        queue.push("c", set("1"));
        queue.push("b", set("2"));
        queue.failed(batch);
        assert_eq!(
            values(&queue.next_batch().unwrap()),
            [("a", Some("1")), ("c", Some("1")), ("b", Some("2"))]
        );
    }

    #[test]
    fn a_failed_batch_does_not_undo_a_later_write_already_being_written() {
        let mut queue = WriteQueue::default();
        queue.push("a", set("1"));
        let first = queue.next_batch().unwrap();
        queue.push("a", set("2"));
        // The page was hidden: "a" = 2 went to IndexedDB in its own
        // transaction, then the earlier one failed.
        let now = queue.take_all();
        queue.failed(first);
        assert_eq!(queue.next_batch(), None);
        // And when that one fails too, it is the one retried.
        queue.failed(now);
        assert_eq!(values(&queue.next_batch().unwrap()), [("a", Some("2"))]);
    }

    #[test]
    fn retries_back_off_and_only_the_first_failure_is_reported() {
        let mut queue = WriteQueue::default();
        let retry = |secs, first| Retry {
            after: Duration::from_secs(secs),
            first,
        };
        let fail = |queue: &mut WriteQueue| {
            queue.push("a", set("1"));
            let batch = queue.next_batch().unwrap();
            queue.failed(batch)
        };
        let expected = [(1, true), (5, false), (30, false), (30, false)];
        for (secs, first) in expected {
            assert_eq!(fail(&mut queue), retry(secs, first));
        }
        let batch = queue.next_batch().unwrap();
        queue.written(&batch);
        assert_eq!(fail(&mut queue), retry(1, true));
    }
}
