use std::cell::RefCell;
use std::future::Future;

use futures_channel::oneshot;
use slint::ComponentHandle;

use crate::ConfirmState;

/// A question for [`confirm`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Ask {
    pub title: String,
    pub body: String,
    /// The confirm button; "OK" when empty.
    pub action: String,
    /// The action deletes or cannot be undone.
    pub danger: bool,
}

/// Asks `ask` in the window's `ConfirmHost` and resolves to whether the
/// person confirmed. Asking again before an answer resolves the earlier
/// question as not confirmed.
pub fn confirm<C>(component: &C, ask: Ask) -> impl Future<Output = bool> + use<C>
where
    C: ComponentHandle,
    for<'a> ConfirmState<'a>: slint::Global<'a, C>,
{
    let (tx, rx) = oneshot::channel();
    let tx = RefCell::new(Some(tx));
    let state = component.global::<ConfirmState>();
    state.on_answered(move |confirmed| {
        if let Some(tx) = tx.borrow_mut().take() {
            let _ = tx.send(confirmed);
        }
    });
    state.set_title(ask.title.into());
    state.set_body(ask.body.into());
    let action = if ask.action.is_empty() {
        "OK".to_string()
    } else {
        ask.action
    };
    state.set_action(action.into());
    state.set_danger(ask.danger);
    state.set_asked(state.get_asked().wrapping_add(1));
    async move { rx.await.unwrap_or(false) }
}
