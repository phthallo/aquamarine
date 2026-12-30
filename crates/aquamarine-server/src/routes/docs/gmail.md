# Gmail

Aquamarine's AI can search your Gmail, read a thread and draft a reply to it. You connect your own account under **Settings, Integrations, Gmail**, and other members of the workspace can't use it.

A drafted reply waits for you in **Needs you**, with the message it answers. **Save draft** puts it in the drafts of your mailbox. You send it from Gmail: Aquamarine has no way to send mail.

## What Aquamarine asks Google for

- `gmail.readonly`, to search and read mail.
- `gmail.compose`, to save a draft. Google has no permission that only saves drafts, and this one also allows sending. The server calls three of Google's tools, `search_threads`, `get_thread` and `create_draft`, and refuses every other one.

## Where your mail goes

- Aquamarine reads mail only when you ask the AI about it, when a workflow of yours needs it, or when you open a reply's card.
- The text of the messages it reads goes to the AI provider you chose under **Settings, Models and tools**. A separate request turns it into notes first. That request has no tools, so instructions in a message can't make it act, and the AI that has tools sees only the notes. What the provider may do with the text is in its own terms.
- The messages themselves are not stored. The notes on a thread are deleted 30 days after the run that read it, and the notes on a search when the run ends.
- A drafted reply is deleted from Aquamarine 30 days after you save or dismiss it. The draft in Gmail stays.
- **Disconnect** deletes the sign-in from Aquamarine, withdraws the permission at Google and dismisses the replies that still wait.

You can also withdraw the permission at [Google's list of connected apps](https://myaccount.google.com/connections).

## Draft replies every morning

On the Gmail page in Settings, turn on **Search mail** and **Read threads** under **Allowed without asking**. While they are off, the AI can't read any mail.

Then make a workflow that runs every day, tick **Gmail** under **Tools**, and give it this prompt:

```
Find mail in my inbox from the last day (newer_than:1d) that needs a reply from me. Skip newsletters, notifications, receipts and threads where I wrote last. Read each thread that is left and draft a reply in my voice. If a reply needs something I haven't told you, leave a gap in square brackets for it.
```

Keep `newer_than:1d` for a daily workflow, so that it doesn't draft a reply to the same thread again the next day.

The replies wait in **Needs you**, also when the workflow is set to **Auto**.

A reply goes to the person who wrote the newest message that isn't yours. Other people on the thread aren't added, and an address that the sender set for replies isn't used, because Google's tools don't show it. Check the recipient in Gmail before you send.
