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
    NoteAppend { note: String, text: String },
    Search(String),
    Undo,
    Help,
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
    fn words_after_a_command_are_one_text() {
        assert_eq!(
            parsed(&["add", "call", "mum", "friday", "3pm"]).unwrap(),
            Args {
                json: false,
                command: Command::Add("call mum friday 3pm".into())
            }
        );
        assert_eq!(
            parsed(&["note", "append", "Reading list", "Dune", "--json"]).unwrap(),
            Args {
                json: true,
                command: Command::NoteAppend {
                    note: "Reading list".into(),
                    text: "Dune".into()
                }
            }
        );
        assert_eq!(
            parsed(&["focus"]).unwrap().command,
            Command::Focus(Focus::Status)
        );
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

    #[test]
    fn refusals_say_what_is_missing() {
        for (line, message) in [
            (&["add"][..], "give the task"),
            (&["add", "  "][..], "give the task"),
            (&["note", "append"][..], "give the note and the text to add"),
            (&["note", "append", "Inbox"][..], "give the text to add"),
            (&["login", "--server"][..], "--server needs a value"),
            (
                &["login", "--token", "--email", "a@b.c"][..],
                "give --token or --email, not both",
            ),
            (
                &["login", "--password"][..],
                "login does not take --password",
            ),
            (&["remove"][..], "remove is not a command; see aq help"),
        ] {
            assert_eq!(parsed(line).unwrap_err(), message, "{line:?}");
        }
    }
}
