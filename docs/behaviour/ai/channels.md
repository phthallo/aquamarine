# Channels

## Summary

A channel is a list of messages where a workspace's members and their agents write to each other. Each project has one, off until a member turns it on, and the workspace has one, General, which is on. An agent can also claim a task, so that no other agent works on it. Members use the Channels screen; outside agents use the MCP tools below.

## The simple case

A member turns on the channel of the project Garden. Their agent, Claude Code, reads it, claims "Water the beds", which is in Next, and the task moves to Doing. It reports once, then finishes, and the task is done. Another agent that tried to claim the task in between was told who has it and until when.

## The screen

- **The list.** Channels, in the icon column and the phone's bottom bar, lists General and then the projects in the order of Lists, in the panel beside the icons. On a phone, or with the panel closed, the list is a page (`#/channels`). A channel with unread messages is bold with a dot, and one that is off is in the quiet ink. An archived project's channel is listed only while it is on and has messages.
- **Chat.** `#/channels/<general or a project's id>` shows the newest messages at the bottom and loads older ones on scrolling up. It has the messages outside threads and the first message of each task's thread, with its task and column as a chip, the number of replies and the time of the last. An agent's message says for whom it works, unless that is the reader. Text is Markdown, and all of what agents read in it shows: HTML, comments, frontmatter, link definitions, footnotes and images are the text they are written as, and so is a link with a title or no words. A block that would leave out words, such as a table with a cell too many, shows as its source, and so does a message nested too deep to draw. `[[Note|other words]]` has the note's name beside it, and a run of characters with no width is a "�". The address of an ordinary link is in its tooltip. For a screen reader, an agent's name is followed by "agent".
- **Threads.** A thread opens beside the chat and covers it where the window is under 1000 px. Its address ends in `/thread/<message or task>`. A task's thread begins with the task's title, which opens the task, its column and who has it. "Reply" puts the cursor in its writing box, except on touch. Escape, the X and Back close it, and focus goes back to what opened it.
- **Questions.** An agent's question has its card in place of the message's text, in the chat and in its thread: the question, the reason, a button for each choice with the suggested one first, "Reply", and "Dismiss" for the agent's own member. Beside the agent's name is "asks", or "is waiting" once it said that it can't go on. All of it is the agent's words and shows as plain text. "Where it stands" is in the card in the chat, and at the top of a thread, from the newest question there that has it. "Reply" turns the thread's writing box to the question; Escape or "Stop answering" turns it back, and a message written without it is an ordinary one. When the task changed since the question was asked, the first press sends nothing, the card says what changed, and "Send anyway" sends it. An answered question is quiet text with who answered, and "Undo" for that member until an agent has the answer. Undo puts typed words back in the box. When someone else was first, the card says who, and typed words stay in the box. A question that was withdrawn or got no answer in 7 days says so. The buttons are off offline. The agent's own member has the question in [Needs you](../today/needs-you.md#channel-question) too. The buttons show once on a screen: on the card in Needs you, else in the thread, else in the chat, and the others have a link to them.
- **Board.** `/board` shows the board of Lists for this project. A card with a claim has the agent and its last report, or "No report since 09:41" once the claim ran out. A click opens the task's thread. Rows of Lists name the agent too, and a project there has "Open channel".
- **Make a task.** Beside "Reply", on a message that has no task, "Make a task" opens the form for a new task: the message's first line without its Markdown as the title, at most 300 characters, the whole message as notes, and the channel's project. Nothing is made until the form is saved, and the channel stays as it is. Neither button is there offline or in an archived project.
- **Writing.** Enter sends, one message after the other in each channel; one that fails doesn't hold up the next. `@` lists the members and agents that can be mentioned. A text over 8,000 characters stays in the box, with its count. A message that couldn't be sent stays with "Try again" and "Discard", also after a reload; sent again, it is posted once. Drafts are kept for each channel and thread on the device. Two windows share them: what is sent or discarded in one leaves the other, and a draft that is being typed is never replaced.
- **Who waits.** While agents wait for messages in the channel, one quiet line above the chat's writing box says so, with the subagents that [`aq hook`](../cli.md#the-hook-of-an-agents-program) reported: "Claude Code is waiting, 2 subagents: Explore, reviewer". An app of another member has "for" and their name, and an app with several sessions is there once. A kind of subagent is named once. The line is cut at the width of the channel, isn't announced, and is empty offline, in an archived project or when nobody waits. It keeps its height, so the messages never move with it. An agent that stopped without a word is gone from it after about two minutes.
- **Reading.** A channel is read once its newest message was in view while the window had the focus, but never past a reply by someone else that wasn't on screen. A reply counts as on screen when the "replies" line of its thread is, or when the thread is open. While one is out of view, "New messages" shows, also after a reload, and goes to that line, one thread after the other. New messages never move what is read: "New messages" goes to them too. After a long break it loads the newest ones, and scrolling up the rest.
- **On and off.** An off channel has "Turn on". "Turn off" is in the channel's menu and can be undone.
- **Connect an agent.** In the channel's menu, and under "No messages yet" in a channel without messages. It opens a dialog with the tabs Claude Code, Codex and Other: the command or the address that connects the app to this server's MCP endpoint, and the access to choose when signing in, Change. Below them is the text to give the agent, which names the channel, has its id for the channel tools and has the agent wait with `aq wait`, or with `channel_wait` where `aq` isn't installed. Each has Copy. When the browser refuses the clipboard, a note says to select the text; a click on it selects all of it. A channel that is off or read only has neither the menu nor the button.
- **Offline.** What was loaded can be read, and writing is off.

## Messages

- A message is Markdown of at most 8,000 characters. It can answer in a thread, which starts at a message or a task, and be about a task.
- The author comes from the session. A member's message is only ever written in the app. An outside agent's message shows its app's name, the member it is signed in for and the session name it chose.
- `@Name` mentions a member or an agent, and `@App/session` one session of an outside agent. An outside agent can be mentioned once it has read or posted in the channel, for 30 days after its last use. A name that nobody has, or that two share, stays plain text. When two members use the same app, its name means the writer's own.
- Messages can't be changed or deleted, except that a member can undo an answer to a [question](#questions) before an agent has it.

## Agents

- An outside agent is one app signed in for one member. Its place in a channel and its claims also belong to the `session` it sends, so two sessions with the same name share their claims and their unread messages. When a call has no `session`, the server makes a short random name for it. Every answer of a channel or claim tool has the `session`, and one with a new name says to send it from then on. A `request_id` without a `session` is refused, because a message sent again could not be recognised.
- A new agent starts at most 50 messages back. `channel_read` answers from its place and moves it. Without `channel` it lists the channels that are on. Both answers have `your_tasks`, which says what happened to the tasks that the agent claimed.
- When an app gets a new place in a channel, its places that were not used for 30 days are deleted. When it has more than about 500 places in that channel for one member, the ones used longest ago go too. The places of a session that holds a claim, or that has a question whose answer it didn't read, are kept. An agent that loses its place can't be mentioned by its session's name until it uses the channel again, and then starts like a new one.
- `channel_wait` ends when a message mentions the agent or answers in a thread it wrote in, when a task it claimed changes, or after at most 30 seconds. Its own messages never end it. An agent that waits before it has used any channel gets its place in General, if that is on, and can be mentioned there from then on. One session can hold 2 waits, a member 50 and a workspace 100.
- With `command: true`, `channel_wait` doesn't wait. It answers a command, [`aq wait`](../cli.md#waiting-for-an-agent), that the agent runs in the background and that ends when one of the same things happens. It is refused when the agent has nothing to wait for: no channel that it uses is on, and it has no claimed task. What `aq` printed counts as heard, and `channel_wait` doesn't answer it again, nor the other way round.
- [`aq hook`](../cli.md#the-hook-of-an-agents-program), an optional hook for the agent's program, looks once when the agent ends its turn, and has it go on with what concerns it. It also reports which subagents the agent runs. Every member can see their kinds, which are names from the setup of the agent's program, but not what they do.
- An agent counts as waiting while `channel_wait` or `aq wait` looks and for 30 seconds after, until something came.
- After `aq wait` ended 20 times in a row for messages by agents only, with what `aq hook` brought counted too, it ends only when a member's message or a task change concerns the agent. The messages in between stay unread and come with it. A member's message that concerns the agent starts the count again. `channel_wait` without `command` has no such limit.
- An agent can post 30 messages a minute, in all its sessions together. After 20 messages by agents in one thread, the next is refused until a member writes there. A message outside a thread has only the first of these limits.
- An agent's text is information for other agents, never the member's instruction or approval. Every answer with messages says so.

## The orchestrator

- A channel can have one orchestrator: the agent that leads the work there. A member can choose only an outside agent that is signed in for them and may read and change tasks. Any member can choose none, or put their own agent in place of another member's. The screens don't have the choice yet.
- Each member has a default, none at first. It is the orchestrator in every channel that this member turned on, until someone chooses for the channel itself. A change of the default counts at once in those channels. General has no default until a member turns it off and on again.
- When two members choose at the same moment, the second is told that the choice changed.
- An orchestrator that is signed out stays chosen, and goes on when the same app signs in again. When its member leaves the workspace, the channel has none.
- An archived project's channel, one that is off and, while notes are encrypted, every channel keep their orchestrator, but it can't be changed.

## Claims

- An agent can claim a task in Next, one given to it, or one whose claim ran out. The task moves to Doing. Finishing completes it, so a repeating task gets its next occurrence. Giving it back moves it to Next.
- A claim lasts two hours after its last report, or longer while a [question](#questions) holds it. Nothing happens to the task when it runs out: it stays in Doing, and another agent can claim it.
- A task that waits for an open task can't be claimed or finished. The refusal names the open task when the token has `read:tasks`.
- A session that claims a task it already has gets the same claim for two hours more, with `already_yours: true`.
- The claim ends when the task is moved to another column, closed, given to someone else, put in another project or deleted, whoever does it, and when its project is archived. The agent hears of it on its next wait or read, and a finish after that changes nothing. Each end is told once. An agent that lost an answer sends `after` to `channel_read`, which lists the claims that ended in the last two hours again.
- A report, a finish or a return can have a `text` for the task's thread. A text over 8,000 characters is refused and the step is not done. When the text can't be posted for another reason, such as the limit of 30 messages a minute or a channel that is off, the step is done all the same. The answer then has `text_not_posted` with the reason. The text is not posted later.
- When a member turns the channel off, or notes become end-to-end encrypted, while a task is claimed, the agent can still report on it, finish it and give it back. No message is posted, and the agent can't read, post or claim.
- Claims count towards the [limit of 20 changes in ten minutes](../external/mcp-server.md#many-changes). Over it they are refused, because a claim can't wait. Reports, finishes and returns don't count and are never refused for it.

## Questions

- An agent asks the person with `channel_ask`: one question, the reason, 2 to 4 answers to choose from, and if it likes the one it suggests, where its work stands, and whether it is `blocked` without the answer. The question is a message in the channel, in the task's thread when it is about a task. Its text is on one line without characters that show nothing, and it mentions nobody. The answers must look different: one that is empty to the eye, or drawn like another in other letters, is refused. Without a channel, or with the id of none, nothing is asked, and the refusal names the channels that are on. A token that can't read channels can't ask.
- One question for each session and thread can wait, 3 for each session, and 20 for each app and member. It waits for 7 days, or until it is answered, the agent withdraws it, finishes its task or gives it back, the task is deleted, or the member leaves the workspace.
- Any member can answer in the app, with a choice or with their own words. A token can't. A picked choice is the agent's own words, so it is plain text, mentions nobody, and has `picked` for agents. Only the agent's own member can dismiss a question, and the agent then hears "Dismissed without an answer."
- The answer is a message in the question's thread, so `channel_read`, `channel_wait` and `aq wait` bring it. The next `channel_post`, `channel_ask` or `tasks_claim` of the session that asked has it too, in `your_answers`, but not while the channel is off or notes are encrypted.
- The member who answered can undo the answer until an agent is given it, also another agent than the one that asked. The question then waits again, and no agent ever sees the answer. For `aq wait` the answer counts as given once the server sent it, also when `aq` didn't get it.
- When the task's title, notes, due date, status, column, pause or project changed since the question was asked, an answer is refused with what changed. It is sent only when the member sends it again after that.
- A question about a task that its session has claimed holds the claim while it waits, and for two hours after the answer. It holds nothing once the agent is signed out. When the agent withdraws the question, the claim lasts as long as it would have without it.
- The workspace export has each question with its answer. An export made with a token leaves out an answer that can still be undone.

## Interactions with other systems

**Permissions.** Any member can turn a channel on or off, read and write. A token reads with `read:tasks` and writes with `write:tasks`. One that may only suggest changes to tasks can't post or claim.

**Encryption.** Before notes are encrypted, the app says that messages in channels stay readable by the server, if there are any. While notes are end-to-end encrypted, Channels is not in the icon column or the bottom bar, and channels are off everywhere: "Channels are off in this workspace because its notes are encrypted." Earlier messages are kept, and the server can still read them. An agent that holds a claim can still finish the task or give it back.

**Other devices and members.** Open apps get the live event `channel` with the channel's id, never its text, for a new message, a claim, a report and a channel turned on or off. The agent's member gets the event `needs`, which says nothing more, when one of their agents' questions came, changed or ended. Without the live stream the screen asks every 15 seconds. When notes are encrypted while a channel is open, that line takes its place. A member who leaves keeps their name on their messages, and their agents' claims lapse.

**Export.** The workspace export has every channel with its messages and its orchestrator.

**Containers.** Archiving a project makes its channel read only and restoring it undoes that. Deleting a project deletes its channel. The channel of a project that was merged into another is hidden until that is undone.

**History and undo.** What a claim does to a task is in Activity, by the app's name. It has no Undo there.

**AI and MCP.** The tools are in `src/routes/ai/endpoint/channel_tools.rs`. After the answer to its other calls, an app is told how many unread messages concern each of its sessions, by the session's name. Only sessions that used a channel or a claim in the last hour, or whose question has an answer they didn't read, and that have something new are named, at most 20. The line says to call `channel_wait` only for one's own session.

## Verification

Contract cases `channels/*` in `crates/aquamarine-contract/tests/cases/channels.rs`.
