//! The command line, read by hand as the runner reads its own.

pub const USAGE: &str = "\
aq: your Aquamarine workspace from a terminal

  aq login --server <url> [--email <address>] [--workspace <id>] [--token]
  aq logout
  aq add <text>                  add a task, read as the app reads it
  aq today                       today's tasks, events and routines
  aq log <text>                  add an entry to today's daily note
  aq focus start <task>          start focusing on a task (title or id)
  aq focus stop
  aq focus status
  aq note append <note> <text>   add text to the end of a note (title or id)
  aq search <query>
  aq undo                        undo the last change aq made
  aq wait <server> <code>        wait until something concerns an agent, with
                                 the code that channel_wait gave it
  aq wait [<id>]                 wait again
     --for <minutes>             480 by default, at most 1440
  aq hook                        for the hooks of Claude Code and Codex: reads
                                 an event on standard input

Add --json to any command for output a script can read.";

#[derive(Debug, PartialEq, Eq)]
pub struct Args {
    pub json: bool,
    pub command: Command,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Login(Login),
    Logout,
    Add(String),
    Today,
    Log(String),
    Focus(Focus),
    NoteAppend {
        note: String,
        text: String,
    },
    Search(String),
    Undo,
    Wait(Wait),
    Hook,
    /// What `aq hook` starts for the wait with this id.
    Wake(String),
    Help,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Wait {
    pub on: On,
    /// `None` when not given.
    pub minutes: Option<u64>,
}

/// What `aq wait` waits with.
#[derive(Debug, PartialEq, Eq)]
pub enum On {
    /// The wait of this agent session.
    Session,
    Id(String),
    Code {
        server: String,
        code: String,
    },
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Login {
    pub server: Option<String>,
    pub email: Option<String>,
    pub workspace: Option<String>,
    /// Read a token made in Settings > Devices from standard input.
    pub token: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Focus {
    Start(String),
    Stop,
    Status,
}

/// The words after the command, as one text: `aq add call mum friday`
/// needs no quotes.
fn text(words: &[&str], what: &str) -> Result<String, String> {
    let joined = words.join(" ");
    if joined.trim().is_empty() {
        Err(format!("give the {what}"))
    } else {
        Ok(joined)
    }
}

fn login(words: &[&str]) -> Result<Login, String> {
    let mut login = Login::default();
    let mut rest = words.iter();
    while let Some(&word) = rest.next() {
        let mut value = |name: &str| {
            rest.next()
                .map(|v| (*v).to_string())
                .ok_or_else(|| format!("{name} needs a value"))
        };
        match word {
            "--server" => login.server = Some(value("--server")?),
            "--email" => login.email = Some(value("--email")?),
            "--workspace" => login.workspace = Some(value("--workspace")?),
            "--token" => login.token = true,
            other => return Err(format!("login does not take {other}")),
        }
    }
    if login.token && login.email.is_some() {
        return Err("give --token or --email, not both".into());
    }
    Ok(login)
}

fn wait(words: &[&str]) -> Result<Wait, String> {
    let mut minutes = None;
    let mut named = Vec::new();
    let mut rest = words.iter();
    while let Some(&word) = rest.next() {
        if word == "--for" {
            let given = rest.next().and_then(|v| v.parse().ok());
            minutes = Some(
                given
                    .filter(|m| (1..=1440).contains(m))
                    .ok_or("--for needs a number of minutes from 1 to 1440")?,
            );
        } else if word.starts_with('-') {
            return Err(format!("wait does not take {word}"));
        } else {
            named.push(word.to_string());
        }
    }
    let on = match named.as_slice() {
        [] => On::Session,
        [server] if server.contains("://") => return Err("give the code after the server".into()),
        [id] => On::Id(id.clone()),
        [server, code] => On::Code {
            server: server.clone(),
            code: code.clone(),
        },
        _ => return Err("wait takes a server and a code, or an id".into()),
    };
    Ok(Wait { on, minutes })
}

pub fn parse(argv: &[String]) -> Result<Args, String> {
    let json = argv.iter().any(|a| a == "--json");
    let words: Vec<&str> = argv
        .iter()
        .map(String::as_str)
        .filter(|a| *a != "--json")
        .collect();
    let command = match words.as_slice() {
        [] | ["help" | "--help" | "-h", ..] => Command::Help,
        ["login", rest @ ..] => Command::Login(login(rest)?),
        ["logout"] => Command::Logout,
        ["add", rest @ ..] => Command::Add(text(rest, "task")?),
        ["today"] => Command::Today,
        ["log", rest @ ..] => Command::Log(text(rest, "entry")?),
        ["focus", "start", rest @ ..] => Command::Focus(Focus::Start(text(rest, "task")?)),
        ["focus", "stop"] => Command::Focus(Focus::Stop),
        ["focus"] | ["focus", "status"] => Command::Focus(Focus::Status),
        ["note", "append", note, rest @ ..] => Command::NoteAppend {
            note: (*note).to_string(),
            text: text(rest, "text to add")?,
        },
        ["note", "append"] => return Err("give the note and the text to add".into()),
        ["search", rest @ ..] => Command::Search(text(rest, "query")?),
        ["undo"] => Command::Undo,
        ["hook", "wake", id] => Command::Wake((*id).to_string()),
        // Never refused: exit 2 would keep the agent that runs it from stopping.
        ["hook", ..] => Command::Hook,
        ["wait", rest @ ..] => Command::Wait(wait(rest)?),
        [command, ..] => return Err(format!("{command} is not a command; see aq help")),
    };
    Ok(Args { json, command })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(line: &[&str]) -> Result<Args, String> {
        parse(&line.iter().map(|s| (*s).to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn login_reads_its_options() {
        let Command::Login(login) = parsed(&[
            "login",
            "--server",
            "https://example.com",
            "--workspace",
            "w1",
        ])
        .unwrap()
        .command
        else {
            panic!("not login");
        };
        assert_eq!(login.server.as_deref(), Some("https://example.com"));
        assert_eq!(login.workspace.as_deref(), Some("w1"));
        assert!(!login.token);
    }
}
