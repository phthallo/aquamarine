//! Commands the coding loop runs, each in a new container that gets the
//! checkout and nothing else: no network, so neither the GitHub token nor
//! the provider key, which stay with the runner, can be sent anywhere.
use std::ffi::OsString;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use tokio::process::Command;

pub const COMMAND_LIMIT: Duration = Duration::from_secs(5 * 60);
const CPUS: &str = "2";
const MEMORY: &str = "4g";
const PIDS: &str = "512";
const OUTPUT_CHARS: usize = 20_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Runtime {
    Podman,
    Docker,
}

impl Runtime {
    pub fn program(self) -> &'static str {
        match self {
            Self::Podman => "podman",
            Self::Docker => "docker",
        }
    }

    pub fn named(name: &str) -> Option<Self> {
        match name {
            "podman" => Some(Self::Podman),
            "docker" => Some(Self::Docker),
            _ => None,
        }
    }

    /// The one set in the runner file, else the first on `PATH`.
    pub fn find(set: Option<&str>) -> Result<Self, String> {
        if let Some(set) = set {
            return Self::named(set).ok_or_else(|| format!("{set} is not podman or docker"));
        }
        let path = std::env::var_os("PATH").unwrap_or_default();
        [Self::Podman, Self::Docker]
            .into_iter()
            .find(|r| std::env::split_paths(&path).any(|dir| dir.join(r.program()).is_file()))
            .ok_or_else(|| "neither podman nor docker is installed".to_string())
    }
}

/// The arguments after the program. Files the command writes belong to the
/// checkout's owner: podman maps it with `keep-id`, docker runs as its uid.
pub fn argv(
    runtime: Runtime,
    name: &str,
    image: &str,
    checkout: &Path,
    owner: (u32, u32),
    command: &str,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "run",
        "--rm",
        "--name",
        name,
        "--network",
        "none",
        "--cpus",
        CPUS,
        "--memory",
        MEMORY,
        "--pids-limit",
        PIDS,
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--tmpfs",
        "/tmp",
        "--env",
        "HOME=/tmp",
        "--workdir",
        "/work",
        "--entrypoint",
        "sh",
    ]
    .into_iter()
    .map(OsString::from)
    .collect();
    match runtime {
        Runtime::Podman => args.extend(["--userns", "keep-id"].map(OsString::from)),
        Runtime::Docker => {
            args.extend(["--user".into(), format!("{}:{}", owner.0, owner.1).into()]);
        }
    }
    // `Z` relabels it for SELinux; both runtimes take it. The job folder is
    // the runner's own, so it holds no `:`.
    let mut volume = checkout.as_os_str().to_os_string();
    volume.push(":/work:Z");
    args.extend(["--volume".into(), volume]);
    args.extend([image, "-c", command].map(OsString::from));
    args
}

/// Runs `command` and answers its exit status and output, cut to the last
/// characters when long. Stops it after `limit`.
pub async fn run(
    runtime: Runtime,
    name: &str,
    image: &str,
    checkout: &Path,
    command: &str,
    limit: Duration,
) -> Result<String, String> {
    let meta = std::fs::metadata(checkout).map_err(|_| "The checkout is gone.".to_string())?;
    let args = argv(
        runtime,
        name,
        image,
        checkout,
        (meta.uid(), meta.gid()),
        command,
    );
    let child = Command::new(runtime.program())
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| format!("{} could not be started.", runtime.program()))?;
    match tokio::time::timeout(limit, child.wait_with_output()).await {
        Ok(Ok(out)) => {
            let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
            let err = String::from_utf8_lossy(&out.stderr);
            if !err.is_empty() {
                text.push_str(&err);
            }
            let code = out
                .status
                .code()
                .map_or_else(|| "stopped".to_string(), |c| c.to_string());
            Ok(format!("exit {code}\n{}", tail(&text, OUTPUT_CHARS)))
        }
        Ok(Err(_)) => Err(format!("{} failed to run the command.", runtime.program())),
        Err(_) => {
            // Killing the client leaves the container running.
            let _ = Command::new(runtime.program())
                .args(["rm", "--force", name])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
            Err(format!(
                "Stopped after {} seconds without finishing.",
                limit.as_secs()
            ))
        }
    }
}

fn tail(text: &str, chars: usize) -> String {
    let count = text.chars().count();
    if count <= chars {
        return text.to_string();
    }
    let kept: String = text.chars().skip(count - chars).collect();
    format!("(Only the last {chars} characters.)\n{kept}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(args: &[OsString]) -> String {
        args.iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn a_container_gets_the_checkout_and_no_network() {
        let checkout = Path::new("/var/cache/aquamarine-runner/job-1/work");
        for runtime in [Runtime::Podman, Runtime::Docker] {
            let args = argv(
                runtime,
                "aq-job-1",
                "rust:1",
                checkout,
                (1000, 1000),
                "cargo test",
            );
            let line = joined(&args);
            assert!(
                line.starts_with("run --rm --name aq-job-1 --network none"),
                "{line}"
            );
            for limit in [
                "--cpus 2",
                "--memory 4g",
                "--pids-limit 512",
                "--cap-drop ALL",
            ] {
                assert!(line.contains(limit), "{limit} in {line}");
            }
            assert_eq!(
                line.matches("--volume").count(),
                1,
                "one mount, the checkout: {line}"
            );
            assert!(line.contains("--volume /var/cache/aquamarine-runner/job-1/work:/work:Z"));
            assert!(!line.contains("--env GITHUB") && !line.contains("TOKEN"));
            assert!(line.ends_with("rust:1 -c cargo test"), "{line}");
            assert_eq!(
                args.last().unwrap(),
                "cargo test",
                "the command is one argument"
            );
        }
        let docker = joined(&argv(
            Runtime::Docker,
            "n",
            "i",
            checkout,
            (501, 20),
            "true",
        ));
        assert!(docker.contains("--user 501:20") && !docker.contains("keep-id"));
        let podman = joined(&argv(
            Runtime::Podman,
            "n",
            "i",
            checkout,
            (501, 20),
            "true",
        ));
        assert!(podman.contains("--userns keep-id") && !podman.contains("--user 501"));
    }

    #[test]
    fn long_output_keeps_its_end() {
        assert_eq!(tail("short", 10), "short");
        let cut = tail("abcdefghij", 4);
        assert!(cut.ends_with("ghij") && cut.starts_with("(Only the last 4"));
    }
}
