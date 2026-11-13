//! Fills the `ExtensionStage` view with the sample tree, which uses every
//! node of the extension vocabulary.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_kit::extension::{Event, ExtensionHost, Node};

use crate::ExtensionStage;

pub const SAMPLE: &str = include_str!("../../aquamarine-kit/tests/fixtures/extension-sample.json");

/// Shows the sample tree in `stage` and returns the host with the events
/// the view has sent so far.
pub fn fill(stage: &ExtensionStage) -> (ExtensionHost, Rc<RefCell<Vec<Event>>>) {
    let host = ExtensionHost::install(stage);
    let tree = Node::from_json(SAMPLE).expect("the sample tree is valid");
    let events = Rc::new(RefCell::new(Vec::new()));
    let sink = events.clone();
    host.show(&tree, move |event| sink.borrow_mut().push(event));
    (host, events)
}
