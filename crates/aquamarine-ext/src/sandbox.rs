//! One QuickJS runtime per extension, on a thread of its own, with a memory
//! limit and a deadline for each request that the interrupt handler
//! enforces.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use rquickjs::{CatchResultExt, Context, Function, Object, Persistent, Runtime};
use serde_json::{Value, json};

use crate::manifest::Manifest;
use crate::methods::{self, ARGS_LIMIT};
use crate::{
    Call, Error, Host, LOAD_TIME, MEMORY_LIMIT, Registered, Registrations, STACK_LIMIT,
    THREAD_STACK,
};

const GUEST: &str = include_str!("guest.js");
const RUN: &str = r#"(function (api, code) { new Function("aquamarine", code)(api); })"#;
const API_VERSION: u32 = 1;
/// A job that runs no code: it is answered once loading is done.
pub(crate) const READY: &str = "ready";

const MAX_WIDGETS: usize = 10;
const MAX_VIEWS: usize = 5;
const MAX_COMMANDS: usize = 20;
const VIEW_ICONS: &[&str] = &["chef-hat", "users", "book", "heart", "star", "box"];

/// What the extension's handle and its thread share.
pub(crate) struct Shared {
    pub registrations: Mutex<Registrations>,
    /// Set when the extension is stopped: the running code is interrupted
    /// and no more requests run.
    pub stopped: AtomicBool,
    /// Milliseconds after `base` when the running request must end.
    deadline: AtomicU64,
    base: Instant,
    pub load_error: Mutex<Option<Error>>,
}

impl Shared {
    pub fn new() -> Shared {
        Shared {
            registrations: Mutex::default(),
            stopped: AtomicBool::new(false),
            deadline: AtomicU64::new(u64::MAX),
            base: Instant::now(),
            load_error: Mutex::new(None),
        }
    }

    fn set_deadline(&self, at: Option<Instant>) {
        let ms = at.map_or(u64::MAX, |at| {
            at.saturating_duration_since(self.base).as_millis() as u64
        });
        self.deadline.store(ms, Ordering::SeqCst);
    }

    fn late(&self) -> bool {
        self.base.elapsed().as_millis() as u64 > self.deadline.load(Ordering::SeqCst)
    }
}

/// One request to the extension's code.
pub(crate) struct Job {
    pub kind: &'static str,
    pub payload: Value,
    pub limit: Duration,
    /// Whether the person started it, which lets it call `workspace.open`.
    pub command: bool,
    /// Gets the JSON the extension answered.
    pub answer: Box<dyn FnOnce(Result<String, Error>) + Send>,
}

/// Starts the extension's thread. Jobs sent before its code has loaded wait
/// for it.
pub(crate) fn spawn(
    manifest: Arc<Manifest>,
    code: String,
    host: Arc<dyn Host>,
    shared: Arc<Shared>,
) -> Result<mpsc::Sender<Job>, Error> {
    let (jobs, rx) = mpsc::channel::<Job>();
    std::thread::Builder::new()
        .name(format!("ext-{}", manifest.id))
        .stack_size(THREAD_STACK)
        .spawn(move || {
            let sandbox = Sandbox::new(manifest, &code, host, shared.clone());
            drop(code);
            match sandbox {
                Ok(sandbox) => {
                    for job in rx {
                        if shared.stopped.load(Ordering::SeqCst) {
                            (job.answer)(Err(Error::Stopped));
                            continue;
                        }
                        if job.kind == READY {
                            (job.answer)(Ok("null".into()));
                            continue;
                        }
                        let result = sandbox.request(&job);
                        (job.answer)(result);
                    }
                }
                Err(e) => {
                    *shared.load_error.lock().unwrap() = Some(e.clone());
                    for job in rx {
                        (job.answer)(Err(e.clone()));
                    }
                }
            }
        })
        .map_err(|e| Error::Load(format!("could not start its thread: {e}")))?;
    Ok(jobs)
}

/// What the `host` functions given to the guest share with the sandbox.
struct Guest {
    /// The request being answered and its answer, once there is one.
    answer: RefCell<Option<(u32, Result<String, String>)>>,
    command: Cell<bool>,
    deadline: Cell<Option<Instant>>,
}

struct Sandbox {
    // Dropped before the context and runtime it lives in.
    dispatch: Persistent<Function<'static>>,
    context: Context,
    runtime: Runtime,
    guest: Rc<Guest>,
    shared: Arc<Shared>,
    next: Cell<u32>,
}

impl Sandbox {
    fn new(
        manifest: Arc<Manifest>,
        code: &str,
        host: Arc<dyn Host>,
        shared: Arc<Shared>,
    ) -> Result<Sandbox, Error> {
        let fail = |e: rquickjs::Error| Error::Load(e.to_string());
        let runtime = Runtime::new().map_err(fail)?;
        runtime.set_memory_limit(MEMORY_LIMIT);
        runtime.set_max_stack_size(STACK_LIMIT);
        let interrupt = shared.clone();
        runtime.set_interrupt_handler(Some(Box::new(move || {
            interrupt.stopped.load(Ordering::SeqCst) || interrupt.late()
        })));
        let context = Context::full(&runtime).map_err(fail)?;
        let guest = Rc::new(Guest {
            answer: RefCell::new(None),
            command: Cell::new(false),
            deadline: Cell::new(None),
        });

        let deadline = Instant::now() + LOAD_TIME;
        shared.set_deadline(Some(deadline));
        guest.deadline.set(Some(deadline));
        let about = json!({
            "apiVersion": API_VERSION,
            "appVersion": crate::APP_VERSION,
            "manifest": {
                "id": manifest.id,
                "name": manifest.name,
                "version": manifest.version,
                "collections": manifest.collections,
            },
        })
        .to_string();
        let names: Vec<&str> = methods::METHODS.iter().map(|(name, _)| *name).collect();
        let kinds: Vec<&str> = aquamarine_kit::extension::KINDS.to_vec();

        let loaded = context.with(|ctx| -> Result<Persistent<Function<'static>>, String> {
            let host_object = Object::new(ctx.clone())
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            fn put<'js>(
                ctx: &rquickjs::Ctx<'js>,
                object: &Object<'js>,
                name: &str,
                f: rquickjs::Result<Function<'js>>,
            ) -> Result<(), String> {
                f.and_then(|f| object.set(name, f))
                    .catch(ctx)
                    .map_err(|e| e.to_string())
            }
            let set = |name: &str, f| put(&ctx, &host_object, name, f);
            {
                let (manifest, host, guest) = (manifest.clone(), host.clone(), guest.clone());
                set(
                    "call",
                    Function::new(ctx.clone(), move |method: String, args: String| {
                        call(&manifest, &*host, &guest, &method, &args)
                    }),
                )?;
            }
            {
                let shared = shared.clone();
                set(
                    "register",
                    Function::new(ctx.clone(), move |what: String, def: String| {
                        register(&shared, &what, &def)
                    }),
                )?;
            }
            {
                let guest = guest.clone();
                set(
                    "done",
                    Function::new(ctx.clone(), move |id: u32, json: String| {
                        *guest.answer.borrow_mut() = Some((id, Ok(json)));
                    }),
                )?;
            }
            {
                let guest = guest.clone();
                set(
                    "fail",
                    Function::new(ctx.clone(), move |id: u32, message: String| {
                        *guest.answer.borrow_mut() = Some((id, Err(message)));
                    }),
                )?;
            }
            let caught = |e: rquickjs::CaughtError| e.to_string();
            let boot: Function = ctx.eval(GUEST).catch(&ctx).map_err(caught)?;
            let about = ctx.json_parse(about).catch(&ctx).map_err(caught)?;
            let made: Object = boot
                .call((host_object.clone(), about, names, kinds))
                .catch(&ctx)
                .map_err(caught)?;
            let dispatch: Function = made.get("dispatch").catch(&ctx).map_err(caught)?;
            let api: Object = made.get("api").catch(&ctx).map_err(caught)?;
            let run: Function = ctx.eval(RUN).catch(&ctx).map_err(caught)?;
            run.call::<_, ()>((api, code.to_string()))
                .catch(&ctx)
                .map_err(caught)?;
            Ok(Persistent::save(&ctx, dispatch))
        });
        match loaded {
            Ok(dispatch) => {
                let sandbox = Sandbox {
                    dispatch,
                    context,
                    runtime,
                    guest,
                    shared,
                    next: Cell::new(0),
                };
                // Settles what the code started at its top level.
                sandbox.pump(None);
                let late = sandbox.shared.late();
                sandbox.end();
                if late {
                    return Err(Error::TimedOut);
                }
                Ok(sandbox)
            }
            Err(message) => {
                let late = shared.late();
                shared.set_deadline(None);
                Err(if late {
                    Error::TimedOut
                } else {
                    Error::Load(message)
                })
            }
        }
    }

    fn end(&self) {
        self.shared.set_deadline(None);
        self.guest.deadline.set(None);
        self.guest.command.set(false);
    }

    /// Runs pending promise jobs until request `id` is answered or none are
    /// left. Past the deadline every job is interrupted, so this ends.
    fn pump(&self, id: Option<u32>) {
        loop {
            if let Some(id) = id
                && matches!(&*self.guest.answer.borrow(), Some((answered, _)) if *answered == id)
            {
                return;
            }
            match self.runtime.execute_pending_job() {
                Ok(true) | Err(_) => {}
                Ok(false) => return,
            }
        }
    }

    fn request(&self, job: &Job) -> Result<String, Error> {
        let id = self.next.get().wrapping_add(1);
        self.next.set(id);
        let deadline = Instant::now() + job.limit;
        self.shared.set_deadline(Some(deadline));
        self.guest.deadline.set(Some(deadline));
        self.guest.command.set(job.command);
        *self.guest.answer.borrow_mut() = None;
        let payload = job.payload.to_string();
        let called = self.context.with(|ctx| -> Result<(), String> {
            let dispatch = self
                .dispatch
                .clone()
                .restore(&ctx)
                .catch(&ctx)
                .map_err(|e| e.to_string())?;
            dispatch
                .call::<_, ()>((id, job.kind, payload))
                .catch(&ctx)
                .map_err(|e| e.to_string())
        });
        if called.is_ok() {
            self.pump(Some(id));
        }
        let late = self.shared.late();
        // Leaves nothing of this request to run during the next one.
        if late {
            self.pump(None);
        }
        self.end();
        let answer = self.guest.answer.borrow_mut().take();
        if self.shared.stopped.load(Ordering::SeqCst) {
            return Err(Error::Stopped);
        }
        match (answer, called) {
            (Some((answered, Ok(json))), _) if answered == id => Ok(json),
            _ if late => Err(Error::TimedOut),
            (Some((answered, Err(message))), _) if answered == id => Err(Error::Failed(message)),
            (_, Err(message)) => Err(Error::Failed(message)),
            _ => Err(Error::Failed("the extension did not answer".into())),
        }
    }
}

/// `host.call`: checks the method against the manifest, then asks the host.
/// Answers `{ value }` or `{ error, scope }` as JSON.
fn call(manifest: &Manifest, host: &dyn Host, guest: &Guest, method: &str, args: &str) -> String {
    let refuse = |message: String, scope: Option<&str>| {
        json!({ "error": message, "scope": scope }).to_string()
    };
    if args.len() > ARGS_LIMIT {
        return refuse(format!("the arguments to {method} are too large"), None);
    }
    let args = match serde_json::from_str::<Value>(args) {
        Ok(Value::Array(args)) => args,
        _ => return refuse(format!("the arguments to {method} are not JSON"), None),
    };
    if let Err(refusal) = methods::check(manifest, method, &args, guest.command.get()) {
        let scope = match refusal {
            methods::Refusal::Scope(scope) => Some(scope),
            _ => None,
        };
        return refuse(refusal.message(&manifest.name, method), scope);
    }
    let deadline = guest
        .deadline
        .get()
        .unwrap_or_else(|| Instant::now() + LOAD_TIME);
    match host.call(Call {
        extension: manifest.id.clone(),
        method: method.to_string(),
        args,
        deadline,
    }) {
        Ok(value) => json!({ "value": value }).to_string(),
        Err(message) => refuse(message, None),
    }
}

/// `host.register`: a widget, view or command the extension adds.
fn register(shared: &Shared, what: &str, def: &str) -> String {
    let result = (|| -> Result<(), String> {
        let def: Value = serde_json::from_str(def).map_err(|_| "a registration must be JSON")?;
        let field = |key: &str| def.get(key).and_then(Value::as_str).unwrap_or("");
        let id = field("id");
        let valid = (1..=40).contains(&id.len())
            && !id.starts_with('-')
            && id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if !valid {
            return Err(format!(
                "a {what} id must be lowercase letters, digits and dashes"
            ));
        }
        let entry = Registered {
            id: id.to_string(),
            name: field("name").chars().take(60).collect(),
            icon: match field("icon") {
                icon if VIEW_ICONS.contains(&icon) => icon.to_string(),
                _ if what == "view" => "box".to_string(),
                _ => String::new(),
            },
        };
        let mut all = shared.registrations.lock().unwrap();
        let (list, max) = match what {
            "widget" => (&mut all.widgets, MAX_WIDGETS),
            "view" => (&mut all.views, MAX_VIEWS),
            "command" => (&mut all.commands, MAX_COMMANDS),
            _ => return Err(format!("unknown registration {what}")),
        };
        if let Some(existing) = list.iter_mut().find(|r| r.id == entry.id) {
            *existing = entry;
        } else if list.len() >= max {
            return Err(format!("an extension may register at most {max} {what}s"));
        } else {
            list.push(entry);
        }
        Ok(())
    })();
    match result {
        Ok(()) => json!({ "value": null }).to_string(),
        Err(message) => json!({ "error": message }).to_string(),
    }
}
