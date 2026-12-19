//! GitHub, reached by the runner alone with the token from the runner file.
//! The token goes in a header, never in a URL or an argument, and errors
//! name the status only: a body or git's output could quote the request.
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use base64::Engine;
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use tokio::process::Command;
use zeroize::Zeroizing;

const API: &str = "https://api.github.com";
const ORIGIN: &str = "https://github.com/";
/// Every branch the runner pushes starts with this.
pub const BRANCH_PREFIX: &str = "aquamarine/";

/// Whether `name` is `owner/repo` in GitHub's characters.
pub fn valid_repo(name: &str) -> bool {
    let mut parts = name.split('/');
    let ok = |p: Option<&str>| {
        p.is_some_and(|p| {
            !p.is_empty()
                && p != "."
                && p != ".."
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        })
    };
    ok(parts.next()) && ok(parts.next()) && parts.next().is_none()
}

pub fn allowed(repos: &[String], name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    repos.contains(&name)
}

/// The refspec that pushes the checkout's commit to `branch`, refused for
/// the default branch or any branch the runner does not name itself.
pub fn push_refspec(branch: &str, default: &str) -> Result<String, String> {
    let rest = branch.strip_prefix(BRANCH_PREFIX).unwrap_or("");
    let safe = !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !safe || branch == default {
        return Err(format!("refused to push to {branch}"));
    }
    Ok(format!("HEAD:refs/heads/{branch}"))
}

pub struct Repo {
    pub full_name: String,
    pub default_branch: String,
}

pub struct GitHub<'a> {
    pub client: &'a Client,
    pub token: &'a str,
}

impl GitHub<'_> {
    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{API}{path}"))
            .bearer_auth(self.token)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "aquamarine-runner")
            .timeout(std::time::Duration::from_secs(60))
    }

    /// The repository, when the token can push to it and GitHub names it as
    /// one of `repos`. A renamed repository answers a redirect, which the
    /// client does not follow, so it is refused too.
    pub async fn repo(&self, name: &str, repos: &[String]) -> Result<Repo, String> {
        let response = self
            .request(reqwest::Method::GET, &format!("/repos/{name}"))
            .send()
            .await
            .map_err(|_| "Could not reach GitHub.".to_string())?;
        match response.status() {
            StatusCode::OK => {}
            s if s.is_redirection() => return Err(format!("{name} has moved on GitHub.")),
            StatusCode::UNAUTHORIZED => return Err("GitHub rejected the runner's token.".into()),
            StatusCode::NOT_FOUND => {
                return Err(format!(
                    "{name} is not on GitHub, or the runner's token cannot see it."
                ));
            }
            s => return Err(format!("GitHub answered {} for {name}.", s.as_u16())),
        }
        let body: Value = response
            .bytes()
            .await
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .ok_or_else(|| "GitHub sent an answer that could not be read.".to_string())?;
        let text = |key: &str| {
            body.get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let repo = Repo {
            full_name: text("full_name"),
            default_branch: text("default_branch"),
        };
        if !allowed(repos, &repo.full_name) {
            return Err(format!("{name} is not one this runner may change."));
        }
        let push = body
            .pointer("/permissions/push")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !push {
            return Err(format!(
                "The runner's token cannot push to {}.",
                repo.full_name
            ));
        }
        if repo.default_branch.is_empty() {
            return Err(format!("{} has no default branch.", repo.full_name));
        }
        Ok(repo)
    }

    /// Opens a pull request from `branch` into the default branch and
    /// answers its address.
    pub async fn open_pull(
        &self,
        repo: &Repo,
        branch: &str,
        title: &str,
        body: &str,
    ) -> Result<String, String> {
        let response = self
            .request(
                reqwest::Method::POST,
                &format!("/repos/{}/pulls", repo.full_name),
            )
            .header("Content-Type", "application/json")
            .body(pull_request(repo, branch, title, body).to_string())
            .send()
            .await
            .map_err(|_| "Could not reach GitHub to open the pull request.".to_string())?;
        let status = response.status();
        if status != StatusCode::CREATED {
            return Err(format!(
                "GitHub answered {} when opening the pull request; the branch {branch} was pushed.",
                status.as_u16()
            ));
        }
        let answer: Value = response
            .bytes()
            .await
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or(Value::Null);
        answer
            .get("html_url")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| "GitHub opened the pull request but sent no address.".to_string())
    }
}

/// Git with its git folder outside the checkout, which the container
/// writes: hooks, `core.fsmonitor` and the like in a config there would run
/// here. No user or system config either, so no credential helper adds
/// another token.
pub struct Git<'a> {
    pub git_dir: &'a Path,
    pub work: &'a Path,
}

impl Git<'_> {
    fn command(auth: Option<&str>) -> Command {
        let mut command = Command::new("git");
        command
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "protocol.allow=never",
                "-c",
                "protocol.https.allow=always",
                "-c",
                "user.name=Aquamarine runner",
                "-c",
                "user.email=runner@aquamarine.invalid",
                "-c",
                "commit.gpgSign=false",
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env_remove("GIT_ASKPASS")
            .env_remove("SSH_ASKPASS")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(header) = auth {
            // An environment entry: it shows in no process list and is
            // never written to the git folder.
            command
                .env("GIT_CONFIG_COUNT", "1")
                .env("GIT_CONFIG_KEY_0", format!("http.{ORIGIN}.extraHeader"))
                .env("GIT_CONFIG_VALUE_0", header);
        }
        command
    }

    fn in_checkout(&self, auth: Option<&str>) -> Command {
        let mut command = Self::command(auth);
        command
            .arg("--git-dir")
            .arg(self.git_dir)
            .arg("--work-tree")
            .arg(self.work);
        command
    }

    /// Stops git after `limit`: dropping the wait kills it.
    async fn status(
        mut command: Command,
        what: &str,
        limit: Duration,
    ) -> Result<std::process::ExitStatus, String> {
        tokio::time::timeout(limit, command.status())
            .await
            .map_err(|_| format!("git took too long to {what}."))?
            .map_err(|_| format!("git could not be started to {what}."))
    }

    async fn ok(command: Command, what: &str, limit: Duration) -> Result<(), String> {
        let status = Self::status(command, what, limit).await?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("git could not {what}."))
        }
    }

    /// A shallow clone of the default branch.
    pub async fn clone(&self, repo: &Repo, token: &str, limit: Duration) -> Result<(), String> {
        let header = auth_header(token);
        let mut command = Self::command(Some(&header));
        command
            .args([
                "clone",
                "--quiet",
                "--depth",
                "1",
                "--single-branch",
                "--no-tags",
            ])
            .arg("--branch")
            .arg(&repo.default_branch)
            .arg("--separate-git-dir")
            .arg(self.git_dir)
            .arg(format!("{ORIGIN}{}.git", repo.full_name))
            .arg(self.work);
        Self::ok(command, &format!("clone {}", repo.full_name), limit).await?;
        // The pointer git leaves in the checkout; the runner names the git
        // folder itself from here on.
        std::fs::remove_file(self.work.join(".git"))
            .map_err(|_| "The cloned checkout could not be set up.".to_string())
    }

    /// Commits everything in the checkout. `false` when nothing changed.
    pub async fn commit(&self, message: &str, limit: Duration) -> Result<bool, String> {
        let mut add = self.in_checkout(None);
        add.args(["add", "--all"]);
        Self::ok(add, "add the changes", limit).await?;
        let mut diff = self.in_checkout(None);
        diff.args(["diff", "--cached", "--quiet"]);
        if Self::status(diff, "compare the changes", limit)
            .await?
            .success()
        {
            return Ok(false);
        }
        let mut commit = self.in_checkout(None);
        commit.args(["commit", "--quiet", "--no-verify", "-m", message]);
        Self::ok(commit, "commit the changes", limit).await?;
        Ok(true)
    }

    pub async fn push(
        &self,
        repo: &Repo,
        branch: &str,
        token: &str,
        limit: Duration,
    ) -> Result<(), String> {
        let refspec = push_refspec(branch, &repo.default_branch)?;
        let header = auth_header(token);
        let mut push = self.in_checkout(Some(&header));
        push.args(["push", "--quiet", "--no-verify"])
            .arg(format!("{ORIGIN}{}.git", repo.full_name))
            .arg(refspec);
        Self::ok(push, &format!("push {branch}"), limit).await
    }
}

/// The body of `POST /repos/:repo/pulls`. Always a draft: the server's
/// "Ask me first" never sees `code_change`, so the member marks it ready.
fn pull_request(repo: &Repo, branch: &str, title: &str, body: &str) -> Value {
    json!({
        "title": title,
        "head": branch,
        "base": repo.default_branch,
        "body": body,
        "draft": true,
    })
}

fn auth_header(token: &str) -> Zeroizing<String> {
    let pair = Zeroizing::new(format!("x-access-token:{token}"));
    Zeroizing::new(format!(
        "Authorization: Basic {}",
        base64::engine::general_purpose::STANDARD.encode(pair.as_bytes())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allowlisted_repositories_by_their_full_name() {
        let repos = vec!["phthallo/aquamarine".to_string()];
        assert!(allowed(&repos, "Phthallo/Aquamarine"));
        assert!(!allowed(&repos, "phthallo/aquamarine-fork"));
        assert!(!allowed(&repos, "other/aquamarine"));
        for good in ["a/b", "my-org/repo.name", "x_y/z-1"] {
            assert!(valid_repo(good), "{good}");
        }
        for bad in [
            "a", "a/b/c", "../b", "a/..", "a/b c", "a/", "/b", "a/b?x=1", "a/b#c",
        ] {
            assert!(!valid_repo(bad), "{bad}");
        }
    }

    #[test]
    fn pushes_only_to_a_branch_of_its_own() {
        assert_eq!(
            push_refspec("aquamarine/task-1a2b-170000", "main").unwrap(),
            "HEAD:refs/heads/aquamarine/task-1a2b-170000"
        );
        for refused in [
            "main",
            "aquamarine/",
            "aquamarine/a:refs/heads/main",
            "aquamarine/../main",
            "aquamarine/a b",
            "+aquamarine/x",
            "feature/x",
        ] {
            assert!(push_refspec(refused, "main").is_err(), "{refused}");
        }
        assert!(push_refspec("aquamarine/x", "aquamarine/x").is_err());
    }

    #[test]
    fn the_pull_request_opens_as_a_draft_into_the_default_branch() {
        let repo = Repo {
            full_name: "owner/repo".into(),
            default_branch: "main".into(),
        };
        let body = pull_request(&repo, "aquamarine/task-1", "Fix it", "Summary");
        assert_eq!(body["draft"], json!(true));
        assert_eq!(body["base"], "main");
        assert_eq!(body["head"], "aquamarine/task-1");
    }

    #[test]
    fn the_token_goes_in_a_basic_header() {
        let header = auth_header("ghp_secret");
        let encoded = header.strip_prefix("Authorization: Basic ").unwrap();
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        assert_eq!(decoded, b"x-access-token:ghp_secret");
    }
}
