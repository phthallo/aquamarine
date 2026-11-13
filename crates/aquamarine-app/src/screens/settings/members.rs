//! The Members group of the Workspace tab (docs/behaviour/settings/members.md),
//! in ui/settings/members.slint. Nothing is queued: the list changes only
//! after the server accepts, and the controls show once the list says the
//! user is an admin or the owner.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_core::api::settings::Members;
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};

use super::{note, spawn};
use crate::fields::{Ask, confirm};
use crate::{AppStore, AppWindow, InvitationRow, MemberRow, MembersState, ToastKind};

/// Clears the group and reads the members.
pub(super) fn fill(window: &AppWindow, store: Rc<AppStore>) {
    let members = Rc::new(MembersList {
        window: window.as_weak(),
        store,
        list: RefCell::new(Members {
            members: Vec::new(),
            invitations: Vec::new(),
        }),
    });
    let g = window.global::<MembersState>();
    g.set_problem(SharedString::new());
    g.set_email(SharedString::new());
    g.set_inviting(false);
    members.show();
    bind(&members, &g);
    spawn(async move { members.load().await });
}

struct MembersList {
    window: slint::Weak<AppWindow>,
    store: Rc<AppStore>,
    list: RefCell<Members>,
}

impl MembersList {
    fn fail(&self, message: &str) {
        if let Some(window) = self.window.upgrade() {
            note(&window, message, ToastKind::Error);
        }
    }

    async fn load(&self) {
        match self.store.members().await {
            Ok(list) => *self.list.borrow_mut() = list,
            Err(e) => {
                if let Some(window) = self.window.upgrade() {
                    window
                        .global::<MembersState>()
                        .set_problem(e.message.into());
                }
            }
        }
        self.show();
    }

    fn show(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let list = self.list.borrow();
        let manager = list
            .members
            .iter()
            .any(|m| m.you && (m.role == "admin" || m.role == "owner"));
        let members: Vec<MemberRow> = list
            .members
            .iter()
            .map(|m| MemberRow {
                label: if m.you {
                    format!("{} (you)", m.name).into()
                } else {
                    m.name.as_str().into()
                },
                name: m.name.as_str().into(),
                email: m.email_address.as_str().into(),
                role: m.role.as_str().into(),
                removable: manager && m.role != "owner" && !m.you,
            })
            .collect();
        let invitations: Vec<InvitationRow> = list
            .invitations
            .iter()
            .map(|i| InvitationRow {
                email: i.email_address.as_str().into(),
            })
            .collect();
        let g = window.global::<MembersState>();
        g.set_manager(manager);
        g.set_members(ModelRc::new(VecModel::from(members)));
        g.set_invitations(ModelRc::new(VecModel::from(invitations)));
    }

    async fn invite(&self) {
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<MembersState>();
        let email = g.get_email().trim().to_string();
        if email.is_empty() || g.get_inviting() {
            return;
        }
        g.set_inviting(true);
        let answer = self.store.invite(&email).await;
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let g = window.global::<MembersState>();
        g.set_inviting(false);
        match answer {
            Ok(list) => {
                *self.list.borrow_mut() = list;
                g.set_email(SharedString::new());
                g.set_invited(g.get_invited().wrapping_add(1));
                self.show();
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn remove(&self, index: i32) {
        let Some(member) = usize::try_from(index)
            .ok()
            .and_then(|i| self.list.borrow().members.get(i).cloned())
        else {
            return;
        };
        let Some(window) = self.window.upgrade() else {
            return;
        };
        let workspace = self
            .store
            .me()
            .map(|me| me.account.name)
            .unwrap_or_else(|| "this workspace".into());
        let ask = Ask {
            title: format!("Remove {} from {workspace}?", member.name),
            body: String::new(),
            action: "Remove".into(),
            danger: true,
        };
        if !confirm(&window, ask).await {
            return;
        }
        match self.store.remove_member(&member.id).await {
            Ok(()) => {
                self.list.borrow_mut().members.retain(|m| m.id != member.id);
                self.show();
            }
            Err(e) => self.fail(&e.message),
        }
    }

    async fn withdraw(&self, index: i32) {
        let Some(invitation) = usize::try_from(index)
            .ok()
            .and_then(|i| self.list.borrow().invitations.get(i).cloned())
        else {
            return;
        };
        match self.store.delete_invitation(&invitation.id).await {
            Ok(()) => {
                self.list
                    .borrow_mut()
                    .invitations
                    .retain(|i| i.id != invitation.id);
                self.show();
            }
            Err(e) => self.fail(&e.message),
        }
    }
}

fn bind(members: &Rc<MembersList>, g: &MembersState) {
    let m = members.clone();
    g.on_invite(move || {
        let m = m.clone();
        spawn(async move { m.invite().await });
    });
    let m = members.clone();
    g.on_remove(move |i| {
        let m = m.clone();
        spawn(async move { m.remove(i).await });
    });
    let m = members.clone();
    g.on_withdraw(move |i| {
        let m = m.clone();
        spawn(async move { m.withdraw(i).await });
    });
}
