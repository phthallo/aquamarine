//! Code changes on this runner: in the device runs it claims, a run that
//! can read and write tasks gets the tool `code_change`. It takes a task and
//! one of the repositories this runner allows, and the runner then works on
//! a checkout with its own loop, commands in a container with no network,
//! pushes a branch of its own, opens a pull request and adds what it did to
//! the task's notes through the run, so the server keeps the receipt.
//!
//! The job reads only the task and the repository: never the notes the run
//! decrypted, which could otherwise reach GitHub in plain text.
mod container;
mod files;
mod github;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use aquamarine_core::agent::{self, Device, End, Stop, Turn};
use reqwest::Client;
use serde_json::{Value, json};

use crate::provider::Runner;
use crate::store::Coding;
use container::Runtime;
use github::{Git, GitHub, Repo};

pub const TOOL: &str = "code_change";
/// Read-only: a pull request's state and checks, for the Dev agents.
pub const STATUS_TOOL: &str = "pull_request_status";
/// The server's tool for the Pull requests agent, whose one step takes what
/// this runner read of the pull requests (`dev_agents::PULLS` there).
const PULLS_TOOL: &str = "dev_pull_requests";
/// The clone and the coding loop. The run makes no request to the server
/// meanwhile, and the server fails a device run after 15 idle minutes, so
/// this leaves time to commit and check the run before pushing.
const LOOP_LIMIT: Duration = Duration::from_secs(10 * 60);
const COMMIT_LIMIT: Duration = Duration::from_secs(60);
const PUSH_LIMIT: Duration = Duration::from_secs(2 * 60);
/// The run's own steps a job takes: reading the task, reading it again
/// before the push, and adding the summary.
const TASK_CALLS: usize = 3;
const NOTES_CHARS: usize = 20_000;
const SUMMARY_CHARS: usize = 4_000;

/// Checks and normalises what `aquamarine-runner coding` was given.
pub fn configure(
    repos: &[String],
    image: &str,
    runtime: Option<&str>,
    token: &str,
) -> Result<Coding, String> {
    if repos.is_empty() {
        return Err("name at least one repository with --repo owner/name".into());
    }
    if let Some(bad) = repos.iter().find(|r| !github::valid_repo(r)) {
        return Err(format!("{bad} is not owner/name"));
    }
    let image = image.trim();
    if image.is_empty() || image.starts_with('-') || image.contains(char::is_whitespace) {
        return Err(
            "give the container image with --image, such as docker.io/library/rust:1".into(),
        );
    }
    if let Some(runtime) = runtime {
        Runtime::named(runtime).ok_or_else(|| format!("{runtime} is not podman or docker"))?;
    }
    let token = token.trim();
    if token.is_empty() {
        return Err("give a GitHub token on standard input".into());
    }
    let mut repos: Vec<String> = repos.iter().map(|r| r.to_ascii_lowercase()).collect();
    repos.sort();
    repos.dedup();
    Ok(Coding {
        repos,
        github_token: token.to_string(),
        image: image.to_string(),
        runtime: runtime.map(str::to_string),
    })
}

fn named(tools: &[Value], name: &str) -> bool {
    tools
        .iter()
        .any(|t| t.get("name").and_then(Value::as_str) == Some(name))
}

/// The tool to add to a run's `tools`, when the run can read and write
/// tasks: without `tasks_update` a pull request would leave no receipt.
pub fn tool(coding: &Coding, tools: &[Value]) -> Option<Value> {
    if !named(tools, "tasks_get") || !named(tools, "tasks_update") {
        return None;
    }
    Some(json!({
        "name": TOOL,
        "description": "Make the code change a task asks for in a GitHub repository, as a pull \
            request. It reads only the task's title and notes, so put what is needed there first. \
            It never changes the default branch. It takes up to 15 minutes and answers the pull \
            request's address; the summary goes in the task's notes.",
        "input_schema": {
            "type": "object",
            "properties": {
                "task_id": { "type": "string" },
                "repo": { "type": "string", "enum": coding.repos },
            },
            "required": ["task_id", "repo"],
        },
    }))
}

/// The tools this runner adds to a run: `code_change` when the run can read
/// and write tasks, and `pull_request_status` always.
pub fn tools(coding: &Coding, tools: &[Value]) -> Vec<Value> {
    tool(coding, tools)
        .into_iter()
        .chain([json!({
            "name": STATUS_TOOL,
            "description": "Read a GitHub pull request's state (open, closed or merged), its \
                branch and whether its checks are passing, failing, pending or none, with the \
                names of failing checks. Give its address, \
                https://github.com/<owner>/<repo>/pull/<number>, in one of the repositories \
                this runner allows. It changes nothing.",
            "input_schema": {
                "type": "object",
                "properties": { "url": { "type": "string" } },
                "required": ["url"],
            },
        })])
        .collect()
}

/// `pull_request_status`: refuses an address that is not a pull request of
/// an allowed repository before asking GitHub anything.
async fn pull_request_status(
    hub: &GitHub<'_>,
    repos: &[String],
    args: &Value,
) -> Result<Value, String> {
    let url = args.get("url").and_then(Value::as_str).unwrap_or("");
    let Some((name, number)) = github::pull_address(url) else {
        return Err(
            "Give a pull request's address, https://github.com/<owner>/<repo>/pull/<number>."
                .into(),
        );
    };
    if !github::allowed(repos, &name) {
        return Err(format!(
            "{name} is not one this runner may read. It may read: {}.",
            repos.join(", ")
        ));
    }
    hub.pull_status(&name, number, repos).await
}

/// A run of steps on this runner. The Pull requests agent's step is sent with
/// the state of the pull requests the run's offer names, `pulls`, read here;
/// without coding it is sent as it is, and the server says what it needs.
pub struct WithPulls<'a> {
    pub runner: Runner<'a>,
    pub coding: Option<&'a Coding>,
    pub pulls: &'a Value,
}

impl Device for WithPulls<'_> {
    async fn turn(&mut self, body: &Value) -> Result<Turn, Stop> {
        self.runner.turn(body).await
    }

    async fn read(&mut self, body: &Value) -> Result<Turn, Stop> {
        self.runner.read(body).await
    }

    async fn tool_calls(&mut self, mut calls: Vec<Value>) -> Result<Vec<Value>, Stop> {
        if let (Some(coding), [call]) = (self.coding, calls.as_mut_slice())
            && call.get("name").and_then(Value::as_str) == Some(PULLS_TOOL)
        {
            let hub = GitHub {
                client: self.runner.client,
                token: &coding.github_token,
            };
            let mut read = Vec::new();
            for url in self.pulls.as_array().into_iter().flatten() {
                match pull_request_status(&hub, &coding.repos, &json!({ "url": url })).await {
                    // As the task gives it, which the server matches.
                    Ok(mut status) => {
                        status["url"] = url.clone();
                        read.push(status);
                    }
                    Err(error) => eprintln!("aquamarine-runner: {error}"),
                }
            }
            call["pull_requests"] = json!(read);
        }
        self.runner.tool_calls(calls).await
    }
}

/// The run's device with `code_change` and `pull_request_status` answered
/// here. Every other call goes to the server as before.
pub struct WithCoding<'a> {
    pub runner: Runner<'a>,
    pub coding: &'a Coding,
    /// Requests made to the run's tool endpoint, each one of its steps.
    pub requests: usize,
}

impl Device for WithCoding<'_> {
    async fn turn(&mut self, body: &Value) -> Result<Turn, Stop> {
        self.runner.turn(body).await
    }

    async fn read(&mut self, body: &Value) -> Result<Turn, Stop> {
        self.runner.read(body).await
    }

    async fn tool_calls(&mut self, calls: Vec<Value>) -> Result<Vec<Value>, Stop> {
        let (mine, theirs): (Vec<Value>, Vec<Value>) = calls.into_iter().partition(|c| {
            matches!(
                c.get("name").and_then(Value::as_str),
                Some(TOOL | STATUS_TOOL)
            )
        });
        let mut results = if theirs.is_empty() {
            Vec::new()
        } else {
            self.requests += 1;
            self.runner.tool_calls(theirs).await?
        };
        for call in mine {
            let id = call.get("id").cloned().unwrap_or(Value::Null);
            let args = call.get("arguments").cloned().unwrap_or(Value::Null);
            if call.get("name").and_then(Value::as_str) == Some(STATUS_TOOL) {
                let hub = GitHub {
                    client: self.runner.client,
                    token: &self.coding.github_token,
                };
                let (content, error) =
                    match pull_request_status(&hub, &self.coding.repos, &args).await {
                        Ok(status) => (status.to_string(), false),
                        Err(text) => (text, true),
                    };
                results.push(json!({ "id": id, "content": content, "is_error": error }));
                continue;
            }
            let (content, error) = match self.code(&args).await {
                Ok(text) => (text, false),
                Err(CodeError::Ended) => return Err(Stop::Ended),
                Err(CodeError::Refused(text)) => (text, true),
            };
            eprintln!(
                "aquamarine-runner: code change {}",
                if error { "failed" } else { "done" }
            );
            results.push(json!({ "id": id, "content": content, "is_error": error }));
        }
        Ok(results)
    }
}

enum CodeError {
    /// The run ended on the server.
    Ended,
    Refused(String),
}

impl From<String> for CodeError {
    fn from(text: String) -> Self {
        Self::Refused(text)
    }
}

fn text_of(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_string)
}

/// The task's text as the job reads it.
struct Task {
    id: String,
    title: String,
    notes: String,
}

/// A task from `tasks_get`'s content: its JSON as a string, without its
/// null fields, cut at the server's result limit. A cut task does not read,
/// so notes are never appended to part of them.
fn parse_task(content: &Value) -> Option<Task> {
    let task: Value = match content {
        Value::String(s) => serde_json::from_str(s).ok()?,
        other => other.clone(),
    };
    let text = |key: &str| {
        task.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let id = text("id");
    (!id.is_empty()).then(|| Task {
        id,
        title: text("title"),
        notes: text("notes"),
    })
}

/// What the job made and has not pushed yet.
struct Made {
    _folder: JobFolder,
    git_dir: PathBuf,
    work: PathBuf,
    repo: Repo,
    branch: String,
    title: String,
    summary: String,
}

impl WithCoding<'_> {
    /// One tool call through the run, answering its content.
    async fn through_run(&mut self, name: &str, args: Value) -> Result<Value, CodeError> {
        let call = json!({ "id": format!("runner-{name}"), "name": name, "arguments": args });
        self.requests += 1;
        let results = match self.runner.tool_calls(vec![call]).await {
            Ok(results) => results,
            Err(Stop::Ended) => return Err(CodeError::Ended),
            Err(Stop::Server(message) | Stop::Provider { message, .. }) => {
                return Err(CodeError::Refused(message));
            }
        };
        let result = results.into_iter().next().unwrap_or(Value::Null);
        let content = result.get("content").cloned().unwrap_or(Value::Null);
        if result
            .get("is_error")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            return Err(CodeError::Refused(text_of(&content)));
        }
        Ok(content)
    }

    async fn read_task(&mut self, id: &str) -> Result<Task, CodeError> {
        let content = self.through_run("tasks_get", json!({ "id": id })).await?;
        parse_task(&content).ok_or_else(|| {
            CodeError::Refused(
                "The task could not be read in full; its notes may be too long.".into(),
            )
        })
    }

    async fn code(&mut self, args: &Value) -> Result<String, CodeError> {
        let field = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or("").trim();
        let (task_id, repo) = (field("task_id"), field("repo"));
        if !github::allowed(&self.coding.repos, repo) {
            return Err(format!(
                "{repo} is not one this runner may change. It may change: {}.",
                self.coding.repos.join(", ")
            )
            .into());
        }
        if self.requests + TASK_CALLS > agent::MAX_STEPS {
            return Err("This run has too few steps left for a code change."
                .to_string()
                .into());
        }
        let task = self.read_task(task_id).await?;
        let Some(made) = self.job(&task, repo).await? else {
            return Ok(format!(
                "The code change made no changes to {repo}, so no pull request was opened."
            ));
        };
        // A run that was stopped or failed meanwhile pushes nothing, and the
        // summary goes after the notes as they are now.
        let task = self.read_task(&task.id).await?;
        let url = self.publish(&made).await?;
        let added = format!("Draft PR: {url}\n\n{}", made.summary);
        let notes = if task.notes.trim().is_empty() {
            added
        } else {
            format!("{}\n\n{added}", task.notes.trim_end())
        };
        match self
            .through_run("tasks_update", json!({ "id": task.id, "notes": notes }))
            .await
        {
            Ok(_) => Ok(format!(
                "Opened the draft pull request {url}. Its summary is added to the task's notes, or waits for review there."
            )),
            Err(CodeError::Ended) => Err(CodeError::Ended),
            Err(CodeError::Refused(why)) => Ok(format!(
                "Opened the draft pull request {url}, but the summary could not be added to the task: {why}"
            )),
        }
    }

    /// Clones, runs the coding loop and commits. `None` when nothing
    /// changed.
    async fn job(&mut self, task: &Task, repo: &str) -> Result<Option<Made>, String> {
        let deadline = Instant::now() + LOOP_LIMIT;
        let runtime = Runtime::find(self.coding.runtime.as_deref())
            .map_err(|e| format!("This runner cannot run commands: {e}."))?;
        let client: &Client = self.runner.client;
        let (kind, model) = (self.runner.key.kind.clone(), self.runner.key.model.clone());
        let hub = GitHub {
            client,
            token: &self.coding.github_token,
        };
        let repo = hub.repo(repo, &self.coding.repos).await?;
        let folder = JobFolder::new()?;
        let (git_dir, work) = (folder.path.join("git"), folder.path.join("work"));
        let git = Git {
            git_dir: &git_dir,
            work: &work,
        };
        let left = deadline.saturating_duration_since(Instant::now());
        git.clone(&repo, &self.coding.github_token, left.min(PUSH_LIMIT))
            .await?;
        let stamp = chrono::Utc::now().timestamp();
        let short: String = task
            .id
            .chars()
            .filter(char::is_ascii_alphanumeric)
            .take(8)
            .collect();
        let mut device = CodingDevice {
            runner: &mut self.runner,
            runtime,
            image: &self.coding.image,
            work: &work,
            name: format!("aquamarine-job-{short}-{stamp}"),
            runs: 0,
            deadline,
        };
        let end = agent::drive(
            &mut device,
            &kind,
            &model,
            SYSTEM,
            &loop_tools(),
            job_text(task, &repo),
        )
        .await;
        let summary = match end {
            Some(End {
                failed: false,
                reply,
                ..
            }) => reply
                .unwrap_or_else(|| "No summary was given.".into())
                .chars()
                .take(SUMMARY_CHARS)
                .collect::<String>(),
            Some(End { error, .. }) => {
                return Err(format!(
                    "The code change stopped, and nothing was pushed: {}",
                    error.unwrap_or_else(|| "it failed.".into())
                ));
            }
            None => return Err("The code change stopped, and nothing was pushed.".into()),
        };
        let title: String = if task.title.trim().is_empty() {
            "Change from an Aquamarine task".into()
        } else {
            task.title.trim().chars().take(72).collect()
        };
        if !git.commit(&title, COMMIT_LIMIT).await? {
            return Ok(None);
        }
        Ok(Some(Made {
            branch: format!("{}task-{short}-{stamp}", github::BRANCH_PREFIX),
            _folder: folder,
            git_dir,
            work,
            repo,
            title,
            summary,
        }))
    }

    /// Pushes the branch and opens the pull request, answering its address.
    async fn publish(&self, made: &Made) -> Result<String, String> {
        let git = Git {
            git_dir: &made.git_dir,
            work: &made.work,
        };
        git.push(
            &made.repo,
            &made.branch,
            &self.coding.github_token,
            PUSH_LIMIT,
        )
        .await?;
        let hub = GitHub {
            client: self.runner.client,
            token: &self.coding.github_token,
        };
        let body = format!(
            "{}\n\nMade by an Aquamarine runner for a task.",
            made.summary
        );
        hub.open_pull(&made.repo, &made.branch, &made.title, &body)
            .await
    }
}

const SYSTEM: &str = "You change code in a git repository to do what a task asks. The \
    repository is checked out at /work. Read and write files with the file tools, and run \
    commands with run: each runs in a new container from /work with no network, so nothing can \
    be downloaded. You have at most 10 rounds of tool calls, up to 20 calls in a round, and 10 \
    minutes in all; a job that runs out pushes nothing, so read and write several files in one \
    round. Keep the change small and in the repository's style, and check it with the \
    repository's own tests or build where they run without the network. Do not commit or push: \
    that is done for you. When finished, reply with a short summary for the pull request: what \
    changed, and how you checked it or why you could not.";

fn job_text(task: &Task, repo: &Repo) -> String {
    let notes: String = task.notes.chars().take(NOTES_CHARS).collect();
    format!(
        "Repository: {} (default branch {}).\n\nTask: {}\n\nTask notes:\n{}",
        repo.full_name,
        repo.default_branch,
        task.title,
        if notes.trim().is_empty() {
            "(none)"
        } else {
            &notes
        }
    )
}

fn loop_tools() -> Vec<Value> {
    let path = json!({ "type": "string", "description": "Relative to the repository's root" });
    vec![
        json!({
            "name": "list_files",
            "description": "List the files under a folder of the repository, or all of them.",
            "input_schema": { "type": "object", "properties": { "path": path } },
        }),
        json!({
            "name": "read_file",
            "description": "Read a file, up to 100,000 bytes.",
            "input_schema": { "type": "object", "properties": { "path": path }, "required": ["path"] },
        }),
        json!({
            "name": "write_file",
            "description": "Write a whole file, making its folders.",
            "input_schema": {
                "type": "object",
                "properties": { "path": path, "content": { "type": "string" } },
                "required": ["path", "content"],
            },
        }),
        json!({
            "name": "run",
            "description": "Run a shell command in /work, in a container with no network. \
                Answers the exit status and output.",
            "input_schema": {
                "type": "object",
                "properties": { "command": { "type": "string" } },
                "required": ["command"],
            },
        }),
    ]
}

/// The coding loop's device: the run's provider, and tools answered here.
struct CodingDevice<'a, 'b> {
    runner: &'a mut Runner<'b>,
    runtime: Runtime,
    image: &'a str,
    work: &'a Path,
    name: String,
    runs: u32,
    deadline: Instant,
}

impl CodingDevice<'_, '_> {
    fn left(&self) -> Result<Duration, Stop> {
        self.deadline
            .checked_duration_since(Instant::now())
            .filter(|d| !d.is_zero())
            .ok_or_else(Self::out_of_time)
    }

    fn out_of_time() -> Stop {
        Stop::Server(format!(
            "it took longer than {} minutes.",
            LOOP_LIMIT.as_secs() / 60
        ))
    }

    async fn answer(&mut self, name: &str, args: &Value) -> Result<String, String> {
        let field = |key: &str| args.get(key).and_then(Value::as_str);
        match name {
            "list_files" => files::list(self.work, field("path")),
            "read_file" => files::read(self.work, field("path").unwrap_or("")),
            "write_file" => files::write(
                self.work,
                field("path").unwrap_or(""),
                field("content").unwrap_or(""),
            ),
            "run" => {
                let command = field("command").unwrap_or("").trim();
                if command.is_empty() {
                    return Err("Give a command.".into());
                }
                let limit = self
                    .left()
                    .map_err(|_| "No time is left.".to_string())?
                    .min(container::COMMAND_LIMIT);
                self.runs += 1;
                let name = format!("{}-{}", self.name, self.runs);
                container::run(self.runtime, &name, self.image, self.work, command, limit).await
            }
            other => Err(format!("{other} is not a tool here.")),
        }
    }
}

impl Device for CodingDevice<'_, '_> {
    async fn turn(&mut self, body: &Value) -> Result<Turn, Stop> {
        let left = self.left()?;
        tokio::time::timeout(left, self.runner.turn(body))
            .await
            .unwrap_or_else(|_| Err(Self::out_of_time()))
    }

    async fn tool_calls(&mut self, calls: Vec<Value>) -> Result<Vec<Value>, Stop> {
        let mut results = Vec::with_capacity(calls.len());
        for call in calls {
            self.left()?;
            let name = call.get("name").and_then(Value::as_str).unwrap_or("");
            let args = call.get("arguments").cloned().unwrap_or(Value::Null);
            let (content, error) = match self.answer(name, &args).await {
                Ok(text) => (text, false),
                Err(text) => (text, true),
            };
            results.push(json!({ "id": call.get("id"), "content": content, "is_error": error }));
        }
        Ok(results)
    }
}

/// The job's folder, removed when the job ends however it ends. Outside the
/// runner file's folder, which no container may see.
struct JobFolder {
    path: PathBuf,
}

impl JobFolder {
    fn new() -> Result<Self, String> {
        use std::os::unix::fs::DirBuilderExt;
        let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
        let base = if let Some(dir) = var("CACHE_DIRECTORY") {
            PathBuf::from(dir)
        } else if let Some(dir) = var("XDG_CACHE_HOME") {
            PathBuf::from(dir).join("aquamarine-runner")
        } else if let Some(home) = var("HOME").filter(|h| h != "/") {
            PathBuf::from(home).join(".cache/aquamarine-runner")
        } else {
            std::env::temp_dir().join("aquamarine-runner")
        };
        let path = base.join(format!(
            "job-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        if path.as_os_str().to_string_lossy().contains(':') {
            return Err("The runner's cache folder has a : in its path.".into());
        }
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path.join("work"))
            .map_err(|_| "The job's folder could not be made.".to_string())?;
        Ok(Self { path })
    }
}

impl Drop for JobFolder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coding_is_set_up_only_with_repositories_an_image_and_a_token() {
        let repos = vec!["Owner/Repo".to_string(), "owner/repo".to_string()];
        let coding = configure(&repos, "docker.io/library/rust:1", None, " ghp_x\n").unwrap();
        assert_eq!(coding.repos, ["owner/repo"]);
        assert_eq!(coding.github_token, "ghp_x");
        assert!(configure(&[], "img", None, "t").is_err());
        assert!(configure(&["owner".into()], "img", None, "t").is_err());
        assert!(configure(&repos, "", None, "t").is_err());
        assert!(configure(&repos, "--privileged", None, "t").is_err());
        assert!(configure(&repos, "img", Some("lxc"), "t").is_err());
        assert!(configure(&repos, "img", None, "  ").is_err());
    }

    #[test]
    fn the_tool_is_offered_only_to_a_run_that_reads_and_writes_tasks() {
        let coding = configure(&["owner/repo".into()], "img", None, "t").unwrap();
        let get = json!({ "name": "tasks_get" });
        let update = json!({ "name": "tasks_update" });
        assert!(tool(&coding, std::slice::from_ref(&get)).is_none());
        assert!(tool(&coding, std::slice::from_ref(&update)).is_none());
        let offered = tool(&coding, &[get, update]).unwrap();
        assert_eq!(offered["name"], TOOL);
        assert_eq!(
            offered["input_schema"]["properties"]["repo"]["enum"],
            json!(["owner/repo"])
        );
    }

    #[test]
    fn a_task_reads_from_tasks_get_content_only_when_whole() {
        // As `workspace::for_model` answers it: compact JSON, nulls left out.
        let whole = json!(
            r#"{"id":"7f0c1b2e-0000-4000-8000-000000000001","title":"Fix the parser","notes":"It drops the year.","status":"open","priority":0,"tags":[],"subtasks":[]}"#
        );
        let task = parse_task(&whole).unwrap();
        assert_eq!(task.id, "7f0c1b2e-0000-4000-8000-000000000001");
        assert_eq!(task.title, "Fix the parser");
        assert_eq!(task.notes, "It drops the year.");

        let no_notes = json!(r#"{"id":"a","title":"T","subtasks":[]}"#);
        assert_eq!(parse_task(&no_notes).unwrap().notes, "");

        let cut = json!(r#"{"id":"a","title":"T","notes":"long text cut he"#);
        assert!(parse_task(&cut).is_none());
        assert!(parse_task(&json!("Task not found")).is_none());
    }

    /// Without the allowlist check first, these calls would go to GitHub
    /// and answer its error instead.
    #[tokio::test]
    async fn the_status_tool_refuses_other_repositories_before_asking_github() {
        let client = crate::api::client();
        let hub = GitHub {
            client: &client,
            token: "t",
        };
        let repos = vec!["owner/repo".to_string()];
        let status =
            async |url: &str| pull_request_status(&hub, &repos, &json!({ "url": url })).await;
        assert_eq!(
            status("https://github.com/other/repo/pull/3").await,
            Err("other/repo is not one this runner may read. It may read: owner/repo.".into())
        );
        assert_eq!(
            status("https://github.com/owner/repo-fork/pull/3").await,
            Err("owner/repo-fork is not one this runner may read. It may read: owner/repo.".into())
        );
        for bad in [
            "https://github.com/owner/repo/issues/3",
            "https://github.com.evil.test/owner/repo/pull/3",
            "https://api.github.com/repos/owner/repo/pulls/3",
        ] {
            assert!(
                status(bad)
                    .await
                    .unwrap_err()
                    .starts_with("Give a pull request's address"),
                "{bad}"
            );
        }
    }
}
