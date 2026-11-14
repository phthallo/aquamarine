//! The order in which the web build's `Files` writes reach IndexedDB. Each
//! flush writes one batch in one transaction and the next batch waits for
//! it, so what is stored always matches the values at some earlier moment.

/// Writes not yet handed to a flush: per key the latest value, `None` for a
/// removal.
#[derive(Default)]
pub(crate) struct WriteQueue {
    pending: Vec<(String, Option<String>)>,
    flushing: bool,
}

impl WriteQueue {
    /// Queues a write. True when no flush is running, so the caller starts
    /// one.
    pub(crate) fn push(&mut self, key: &str, value: Option<String>) -> bool {
        match self.pending.iter_mut().find(|(k, _)| k == key) {
            Some(entry) => entry.1 = value,
            None => self.pending.push((key.to_string(), value)),
        }
        !std::mem::replace(&mut self.flushing, true)
    }

    /// The writes for the flush to do next. `None` ends the flush.
    pub(crate) fn next_batch(&mut self) -> Option<Vec<(String, Option<String>)>> {
        if self.pending.is_empty() {
            self.flushing = false;
            return None;
        }
        Some(std::mem::take(&mut self.pending))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(value: &str) -> Option<String> {
        Some(value.to_string())
    }

    #[test]
    fn a_batch_holds_the_latest_write_per_key() {
        let mut queue = WriteQueue::default();
        assert!(queue.push("a", set("1")));
        assert!(!queue.push("b", set("1")));
        assert!(!queue.push("a", set("2")));
        assert!(!queue.push("b", None));
        assert_eq!(
            queue.next_batch(),
            Some(vec![("a".into(), set("2")), ("b".into(), None)])
        );
    }

    #[test]
    fn writes_during_a_flush_go_in_the_next_batch_of_the_same_flush() {
        let mut queue = WriteQueue::default();
        assert!(queue.push("a", set("1")));
        assert_eq!(queue.next_batch(), Some(vec![("a".into(), set("1"))]));
        // The first batch is being written; this one must not start a
        // second flush that could finish before it.
        assert!(!queue.push("a", None));
        assert_eq!(queue.next_batch(), Some(vec![("a".into(), None)]));
        assert_eq!(queue.next_batch(), None);
        assert!(queue.push("a", set("3")));
    }
}
