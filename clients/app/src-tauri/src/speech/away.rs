// Whether the screen was locked or the computer went to sleep, as logind says.
use dbus::blocking::LocalConnection;
use dbus::channel::MatchingReceiver;
use dbus::message::MatchRule;
use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

const MANAGER: &str = "org.freedesktop.login1.Manager";
const SESSION: &str = "org.freedesktop.login1.Session";
const PROPERTIES: &str = "org.freedesktop.DBus.Properties";

pub struct Away {
    // None without logind. The clocks still tell a sleep.
    bus: Option<LocalConnection>,
    away: Rc<Cell<bool>>,
    asleep: Duration,
}

impl Away {
    pub fn watch() -> Away {
        let away = Rc::new(Cell::new(false));
        Away {
            bus: listen(&away).ok(),
            away,
            asleep: asleep(),
        }
    }

    pub fn now(&mut self) -> bool {
        if let Some(bus) = &self.bus {
            while bus.process(Duration::ZERO).unwrap_or(false) {}
        }
        self.away.get() || asleep().saturating_sub(self.asleep) > Duration::from_secs(1)
    }
}

fn listen(away: &Rc<Cell<bool>>) -> Result<LocalConnection, dbus::Error> {
    let bus = LocalConnection::new_system()?;
    let sessions = "/org/freedesktop/login1/session";
    for rule in [
        MatchRule::new_signal(MANAGER, "PrepareForSleep"),
        MatchRule::new_signal(SESSION, "Lock"),
        MatchRule::new_signal(PROPERTIES, "PropertiesChanged").with_namespaced_path(sessions),
    ] {
        bus.add_match_no_cb(&rule.match_str())?;
        let away = away.clone();
        bus.start_receive(
            rule,
            Box::new(move |message, _| {
                let locked = || {
                    message
                        .get2::<String, dbus::arg::PropMap>()
                        .1
                        .and_then(|p| dbus::arg::prop_cast::<bool>(&p, "LockedHint").copied())
                };
                away.set(
                    away.get()
                        || match message.member().as_deref() {
                            Some("PropertiesChanged") => locked() == Some(true),
                            Some("PrepareForSleep") => message.get1::<bool>() == Some(true),
                            _ => true,
                        },
                );
                true
            }),
        );
    }
    Ok(bus)
}

// How long the computer has slept since it started: one clock goes on
// meanwhile and the other doesn't.
fn asleep() -> Duration {
    let read = |clock| {
        let mut time = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        unsafe { libc::clock_gettime(clock, &mut time) };
        Duration::new(time.tv_sec as u64, time.tv_nsec as u32)
    };
    read(libc::CLOCK_BOOTTIME).saturating_sub(read(libc::CLOCK_MONOTONIC))
}
