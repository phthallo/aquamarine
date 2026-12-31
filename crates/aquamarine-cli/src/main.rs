//! `aq`: add tasks, write to today's daily note, track focus and search an
//! Aquamarine workspace from a terminal.
mod args;
mod commands;
mod compose;
mod frame;
mod hook;
mod login;
mod output;
mod store;
mod subagents;
mod wait;
mod waits;
mod wake;

use std::process::ExitCode;

use args::Command;
use commands::{Done, Session};

async fn run(command: &Command) -> Result<Done, String> {
    match command {
        Command::Help => Ok(Done {
            text: args::USAGE.into(),
            json: serde_json::json!({ "usage": args::USAGE }),
        }),
        Command::Login(options) => login::login(options).await,
        Command::Logout => login::logout(),
        Command::Add(text) => commands::add(&mut Session::open().await?, text).await,
        Command::Today => commands::today(&Session::open().await?).await,
        Command::Log(text) => commands::log(&mut Session::open().await?, text).await,
        Command::Focus(what) => commands::focus(&mut Session::open().await?, what).await,
        Command::NoteAppend { note, text } => {
            commands::note_append(&mut Session::open().await?, note, text).await
        }
        Command::Search(query) => commands::search(&Session::open().await?, query).await,
        Command::Undo => commands::undo(&mut Session::open().await?).await,
        // `main` runs them, as they print on their own and have their own exit codes.
        Command::Wait(_) | Command::Hook | Command::Wake(_) => {
            Err("the command did not run".into())
        }
    }
}

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let parsed = match args::parse(&argv) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("aq: {message}");
            return ExitCode::from(2);
        }
    };
    if parsed.command == Command::Hook {
        return hook::run();
    }
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(e) => {
            eprintln!("aq: {e}");
            return ExitCode::FAILURE;
        }
    };
    if let Command::Wait(options) = &parsed.command {
        return runtime.block_on(wait::run(options, parsed.json));
    }
    if let Command::Wake(id) = &parsed.command {
        return runtime.block_on(wake::run(id));
    }
    match runtime.block_on(run(&parsed.command)) {
        Ok(done) if parsed.json => {
            println!("{}", done.json);
            ExitCode::SUCCESS
        }
        Ok(done) => {
            println!("{}", done.text);
            ExitCode::SUCCESS
        }
        Err(message) if parsed.json => {
            println!("{}", serde_json::json!({ "error": message }));
            ExitCode::FAILURE
        }
        Err(message) => {
            eprintln!("aq: {message}");
            ExitCode::FAILURE
        }
    }
}
