# Code changes on a runner

A runner ([workflows](../workflows.md#runners)) can make the code change a task asks for in a GitHub repository and open a pull request. It is off until it is turned on for that runner, and it only works in repositories the runner's own allowlist names.

## Turning it on

On the runner's machine, with the GitHub token on standard input:

```sh
aquamarine-runner coding --repo owner/name --repo owner/other --image docker.io/library/rust:1
```

- `--repo` can be given more than once. Names are checked as `owner/name` and stored in lower case.
- `--image` is the container image commands run in. It needs `sh`.
- `--runtime podman` or `--runtime docker` picks the container program. Without it, the runner uses the first of the two it finds on `PATH`.
- The token needs to be able to push to those repositories and open pull requests in them. A fine-grained token limited to the same repositories is the safest choice.
- `aquamarine-runner coding --off` turns it off and deletes the token.
- Both commands say "Restart the runner.", since `run` reads the file when it starts. Neither works when the runner file comes from systemd credentials.

The allowlist and the token live only in `runner.json`, which has mode 0600. The server never gets them, so whoever controls the server cannot point the token at another repository. Once the GitHub provider (D1) is built, the runner can use that connection's token for the allowlisted repositories, and the token here can go.

## The code_change tool

In a device run this runner claims, the run gets one more tool, `code_change`, when coding is on and the run may both read and change tasks (`tasks_get` and `tasks_update`), so that every pull request leaves a change on the task. The tool takes `task_id` and `repo`, and `repo` must be one of the allowlisted repositories. To give an agent this tool, set its "assigned tasks" workflow ([workflows](../workflows.md#tasks-assigned-to-an-agent)) to run on a device.

The job reads only the task's title and notes. It never sees the notes the run decrypted, so their text cannot reach GitHub or the task in plain form.

## The pull_request_status tool

When coding is on, every device run this runner claims also gets `pull_request_status`, which reads and changes nothing on GitHub. It takes `url`, a pull request's address in the form `https://github.com/<owner>/<repo>/pull/<number>`. Any other host, page, query or fragment is refused, and so is a repository outside the allowlist; both are refused before any request is made. GitHub's answer must name an allowlisted repository as the pull request's base, so a renamed or moved repository is refused too. The runner's token is used, as for `code_change`.

It answers fixed fields only: `url`, `state` (open, closed or merged), `draft`, `branch` (cut to 200 characters), `checks` and `failing_checks`. `checks` comes from GitHub's check runs on the branch's newest commit: `failing` when one failed, timed out or failed to start, else `pending` while one runs, else `passing`, or `none` when there are none. `failing_checks` names up to 5 failing checks, each cut to 80 characters. Commit statuses from the older status API are not read. The Dev agents' Pull requests workflow has no model, so there the runner reads the same fields itself and sends them with the workflow's one step ([dev agents](../agents/dev.md#pull-requests)).

## Steps of a job

1. Asks GitHub for the repository and refuses it unless GitHub's own name for it is on the allowlist and the token can push to it. A repository that moved gets a redirect, which the runner does not follow, so it is refused as well.
2. Makes a shallow clone of the default branch into a folder under the runner's cache folder (`$CACHE_DIRECTORY`, `$XDG_CACHE_HOME/aquamarine-runner` or `~/.cache/aquamarine-runner`). The folder is deleted when the job ends. The git folder is kept apart from the checkout.
3. Works on the checkout with a loop of its own on the run's model. That loop has four tools:
   - `list_files`;
   - `read_file`, up to 100,000 bytes;
   - `write_file`, up to 1,000,000 bytes;
   - `run`, a shell command in a new container.

   Paths must stay inside the checkout. Paths that go through `..` or `.git`, or that follow a symlink out of the checkout, are refused.
4. Commits everything the loop changed.
5. Reads the task again through the run. When the run was stopped or failed in the meantime, the job ends here and pushes nothing.
6. Pushes the commit to a new branch `aquamarine/task-<id>-<time>`. It never pushes to the default branch or force-pushes.
7. Opens a draft pull request into the default branch. The title is the task's title and the body is the loop's summary.
8. Adds "Draft PR: <address>" and the summary to the end of the task's notes as read in step 5, through the run's own `tasks_update`. The server records it like any change the run makes, so it waits for review on "Suggest" and "Ask" and can be undone.

A job that changed nothing opens no pull request and says so. A job that fails, including one that reaches the loop's 10 rounds or its time limit, pushes nothing. The loop is told both limits. A task too long to read in one tool result (20,000 characters with its subtasks) is refused, so its notes are never rewritten from a part of them.

The job runs inside one run and does not use [sessions](../workflows.md#sessions): sessions are not offered to runs that read end-to-end encrypted data, which covers most device runs.

## Limits

- **Each command:** runs in its own container with `--network none`, 2 CPUs, 4 GB of memory, 512 processes, no capabilities, `no-new-privileges` and a private `/tmp`. Its only mount is the checkout, at `/work`. It stops after 5 minutes, or when the job's time runs out.
- **Output:** a command's output is cut to its last 20,000 characters.
- **Time:** the clone and the loop stop after 10 minutes, a model request included. The commit stops after 1 minute, the push after 2 and each GitHub request after 1. A device run makes no request to the server while the job works, and the server fails a device run after 15 idle minutes, so the job reads the task again before that.
- **Steps:** the tool spends three of the run's 10 steps: two reads of the task and the summary. It is refused when the run has fewer left.

## Design choice: review

`code_change` is answered on the runner, so the server's toolbox, its rules for runs that read outside text, and the workflow's level do not apply to it. Two options were weighed:

1. **Wait for the member before pushing, as a waiting change does.** The server has no kind of waiting change for this, and the job's checkout would have to outlive the run.
2. **The pull request is the review (picked).** It opens as a draft, so nobody is asked to review it until the member marks it ready. Nothing reaches the default branch until someone merges it on GitHub, and the summary on the task still goes through the server's review.

## Design choice: what the container reaches

The plan asked for a container with network access to GitHub and the AI provider. Three options were weighed:

1. **The container runs a coding agent with network access to GitHub and the provider.** The container would need the token and the provider key. Code the model writes, or text in the repository, could print them, send them elsewhere through those hosts, or push to any branch.
2. **As in 1, but behind a proxy that only lets through those two hosts.** This keeps other hosts out, but the token and key are still inside the container.
3. **No network in the container. The runner does the clone, the push, the pull request and the model calls itself.** The token and the provider key never enter the container, and the runner's code alone decides which branch is pushed. The cost is that commands cannot download anything, so a project's dependencies must already be in the image.

Option 3 was picked because it is the only one that keeps both keys out of the container.

## Running it

- Coding needs `git` and podman or docker on the runner's machine. The `ghcr.io/phthallo/aquamarine-runner` image has neither, so coding does not work in it.
- The systemd unit in the runner's README uses `DynamicUser=yes`, `ProtectSystem=strict` and `ProtectHome=yes`, and rootless podman cannot start under those. To use coding, run the runner as a normal user with subordinate ids, for example as a user unit (`systemctl --user`), or as a user in the `docker` group.
- Never mount the runner's state folder into a container.

## Reports for the Daily brief

Coding adds nothing to what the runner reports. It still sends `PUT /session/capabilities` with `runs_workflows`, its runs show "On your runner <name>", and a job's results reach the server as:

- the run's reply;
- the `tasks_get` and `tasks_update` calls in the run, with their receipts;
- the summary in the task's notes, with the pull request's address.

The Daily brief agent can read all of these from the run and the task. The server cannot tell which runners have coding on.

## Kept tests

`cargo test -p aquamarine-runner`:

- `coding::files::tests::paths_stay_inside_the_checkout`
- `coding::container::tests::a_container_gets_the_checkout_and_no_network`
- `coding::github::tests::only_allowlisted_repositories_by_their_full_name`
- `coding::github::tests::pushes_only_to_a_branch_of_its_own`
- `coding::github::tests::the_pull_request_opens_as_a_draft_into_the_default_branch`
- `coding::github::tests::the_token_goes_in_a_basic_header`
- `coding::github::tests::only_a_pull_request_address_on_github_is_read`
- `coding::github::tests::checks_come_to_failing_pending_passing_or_none`
- `coding::tests::coding_is_set_up_only_with_repositories_an_image_and_a_token`
- `coding::tests::the_tool_is_offered_only_to_a_run_that_reads_and_writes_tasks`
- `coding::tests::the_status_tool_refuses_other_repositories_before_asking_github`
- `coding::tests::a_task_reads_from_tasks_get_content_only_when_whole`

Not confirmed against GitHub: the clone, push, pull request and `pull_request_status` were not run with a real token. One real podman run was checked on Fedora with rootless podman: the container had only `lo`, a connection to 1.1.1.1 failed with `ENETUNREACH`, files it wrote belonged to the runner's user, a commit did not run a hook the container wrote, and a command stopped at its limit left no container behind.
