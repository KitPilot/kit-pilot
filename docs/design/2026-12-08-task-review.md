# Task review: design for phase 1

Status: phase 1 built. Date: 2026-12-08.

## Problem

A model in KitPilot can report work that it did not do. In live tasks the model
reported "Deleted `.pytest_cache/`" and marked a todo item "Completed", but no
tool call did that work. The user found these errors by hand. The user also
uses Arbitor, an external tool in which a second model reviews the work of the
first model. This design adds a similar review to KitPilot.

## Goals

1. The user can ask a second model to review a completed task with one click.
2. The review checks each claim in the completion summary against the tool
   calls that ran and the file changes.
3. The review shows code findings at the correct lines, in the VS Code diff
   view.
4. The user decides the result. The review does not change files and does not
   continue the task without the user.

## Not in phase 1

- A findings ledger across tasks, and a "Needs You" badge (phase 2).
- A bridge to the external Arbitor tool (phase 3).
- Blind compare of two models on the same task.
- A review of a task that has not completed.
- A review of a subtask (a task with a `parentTaskId`). Its completion returns
  to the parent, so the parent's review covers it. KitPilot shows **Review**
  and runs `auto` reviews only for top-level tasks.

## User flow

1. The model calls `attempt_completion`. The chat shows the "Task Completed"
   card, as now.
2. The card shows a **Review** button. The tooltip tells what the review does.
   The review card shows the reviewer model and the cost of the review.
3. The user clicks **Review**. A review card shows the progress, for example
   "Reading `src/auth.ts`".
4. The review card shows:
    - a proposed verdict: **Approve**, **Request changes** or **Reject**;
    - a claim check: each claim with a status (supported, not supported,
      contradicted) and the evidence;
    - the findings, each with a severity (blocking or advisory), a short title
      and a link to `file:line`.
5. The findings also show as comment threads on the changed lines. The
   **Open changes** button opens the VS Code diff of the task with the threads.
6. The user selects one action (only while the reviewed completion prompt is
   still pending; see "Review state"):
    - **Approve**: the card records the decision. Nothing else changes.
    - **Request changes**: KitPilot sends the blocking findings and the failed
      claims to the working model as the answer to the completion prompt. The
      task continues.
    - **Reject**: KitPilot offers to restore the files to the task start (see
      "Diff range"). The confirmation lists the files that will be changed back
      and, separately, the new files that will be deleted, because the restore
      also discards user edits made during the task. It also says that excluded
      and ignored paths (for example `.env` or `.pytest_cache/`) are not
      restored.
7. After **Request changes**, the model works and completes again. The card then
   shows **Review again**. The second review covers only the changes after the
   last review that the user answered with **Request changes**. KitPilot
   permits three completed reviews for each task. Failed and cancelled reviews
   do not count.

## Settings

| Setting                      | Values                           | Default       |
| ---------------------------- | -------------------------------- | ------------- |
| `kit-pilot.taskReview.mode`  | `off`, `ask`, `auto`             | `ask`         |
| `kit-pilot.taskReview.model` | `otherFamily`, or a model family | `otherFamily` |

- `off` hides the **Review** button.
- `ask` shows the button after each completion.
- `auto` starts the review after each completion. The user still decides the
  result.
- With `otherFamily` as the model, KitPilot selects a model from a different family
  than the working model: a GPT model reviews a Claude model, and a Claude model
  reviews other families. From the Copilot model list, KitPilot uses the first
  available model in a fixed preference list for that family, or else the
  model of that family with the largest `maxInputTokens`. If no other family is
  available, or the provider is not Copilot, it uses the working model and
  tells the user so on the card.

### Reviewer menu

With Copilot, an arrow next to **Review** opens a list of the models that can
review. The list shows:

- **Automatic** at the top, with the model that KitPilot selects.
- Each model with its context size. The automatic choice has the mark
  "recommended".
- A warning on a model of the same family as the task model, because it can
  miss the same errors.

A model from the list starts the review. KitPilot also saves it in
`kit-pilot.taskReview.model`, so it becomes the default reviewer. The button
shows the name of the default reviewer. **Automatic** sets the setting back to
`otherFamily`. Other providers have no menu, because the task model reviews.

## Architecture

### The reviewer runs outside the task loop

The review is a `TaskReviewService`, not a `Task`. Reasons:

- The provider keeps one current task. A `Task` for the reviewer replaces the
  task that the user wants reviewed.
- Delegation to a subtask closes the parent task and continues it automatically
  when the subtask completes. The user must decide the result first.
- Every mode gets the tools in `ALWAYS_AVAILABLE_TOOLS`, which include
  `switch_mode`, `new_task` and `remember_this`. The reviewer must not have them.

The alternative is a built-in read-only mode and a subtask. It reuses more code,
but it has the three problems above. The section "Alternatives" records it.

### Inputs

`TaskReviewService` collects:

1. The request: the first `<user_message>` of the task.
2. The claims: the `result` of the last `attempt_completion`, and the todo list.
3. The actions: each tool call of the task from the API history, with its name,
   its arguments and whether it failed. Results are shortened.
4. The changes: `getDiff({ from, to: <working tree> })` from the checkpoint
   service, with `from` as defined in "Diff range".
5. Notes on the diff: it omits the paths in the checkpoint excludes
   (`src/services/checkpoints/excludes.ts`, for example `.pytest_cache/` and
   `__pycache__/`), and it can include changes that the user made. The system
   prompt tells the reviewer to check claims about excluded paths with
   `list_files`, `read_file` and the actions, and to credit a change to the
   model only if an action explains it.

Limits: the diff text is limited to 60,000 characters. A file diff over the
limit is shortened, and the reviewer can read the file. If checkpoints are off
for the task, the review uses the actions only, and the card says that no diff
was available.

### Diff range

The `checkpoint_saved` messages are not used as the start of the diff. A
checkpoint is saved only before file-editing tools, so file changes made by
`execute_command` before the first edit would be missed.

- **First review**: `from` is the root commit of the shadow repository of the
  task (`getDiff({ from: undefined })`). The repository is per task, and its
  root commit is the workspace snapshot taken when the checkpoint service is
  first initialized at the start of the task loop. On a resumed task,
  `baseHash` is HEAD, but the root commit stays the original task start, so
  this rule still holds. Initialization runs in the background, so when review
  mode is not `off`, `execute_command` waits for `getCheckpointService(task)`
  before it runs. This makes sure the root commit is taken before any command
  runs.
- **Review again**: when each review starts, KitPilot waits for
  `checkpointSave(task, true, true)` (forced, with the message suppressed) and
  stores the returned commit hash on the `task_review` message. The next
  review uses the hash from the most recent review that the user answered with
  **Request changes**. If `checkpointSave` returns no hash (on error it disables
  checkpoints), the next review uses the actions only and the card says so.
- **Reject**: KitPilot calls `service.restoreCheckpoint(<root commit>)`
  directly, and not `checkpointRestore`. `checkpointRestore` needs the `ts` of a
  chat message, and in `restore` mode it rewinds the history, which would
  delete the `task_review` message. The restore resets the files only. The chat
  and the review record stay.

### The reviewer loop

The reviewer gets a fixed system prompt for review and the inputs. It has four
tools:

- `read_file`, `search_files` and `list_files`. They use the existing services
  (`extractTextFromFile`, `regexSearchFiles`, `listFiles`) and the
  `.kitpilotignore` rules of the task. They accept paths in the workspace only.
- `submit_review`. Its arguments are the verdict, the claims and the findings.

The loop permits 12 model requests. If the reviewer does not call
`submit_review` within that limit, the card shows "The review did not
complete". The request uses the provider handler with the reviewer model and
the purpose tag `review`, a new `UsagePurpose` value in
`src/api/usageMetrics.ts`.

### Output

```ts
type TaskReview = {
	verdict: "approve" | "changes_requested" | "reject"
	summary: string
	claims: { claim: string; status: "supported" | "not_supported" | "contradicted"; evidence: string }[]
	findings: {
		severity: "blocking" | "advisory"
		file: string // relative to the workspace
		line?: number
		title: string
		detail: string
		suggestion?: string
	}[]
}
```

KitPilot checks each finding. A finding for a file that does not exist is
shown without a link. A line past the end of the file is set to the last line.

### Storage

The review is a chat message (`say: "task_review"`) in the task history, so it
shows again after a reload. The `ts` of the reviewed `completion_result` ask,
the user decision and the review-start checkpoint hash are stored on that
message.

The message must not supersede the pending `completion_result` ask. `Task.say()`
moves `lastMessageTs` unless `isNonInteractive` is set, and the waiting ask then
ends with `AskIgnoredError("superseded")`. So KitPilot creates the message once
with `isNonInteractive: true` and keeps a reference to it. Every later change
(progress, result, decision, Retry, Stale or Cancelled) edits that object in
place and calls a new public `Task.updateReviewMessage(message)`, which runs the
private `saveClineMessages()` and `updateClineMessage()`. The review never uses
partial `say` calls, which merge only into the last message. The `checkpoint_saved`
message from the review-start checkpoint is also non-interactive, so it does not
supersede the ask.

### Review state

A review belongs to one `completion_result` ask (`AttemptCompletionTool.ts`),
identified by the ask `ts` stored on the `task_review` message. That ask is
pending when `task.lastMessageTs === askTs && task.askResponse === undefined`.

- **Approve**, **Request changes** and **Reject** are enabled only while that
  ask is pending.
- If the ask is answered while the review runs (the user types a reply or
  clicks Start New Task), KitPilot stops the review and the card shows
  "Cancelled: the task continued". So the reviewer never reads files that the
  model is changing, and no review finishes against a stale diff.
- If the ask is answered after the review finishes but before the user acts,
  the card is marked "Stale" and its actions are disabled.
- After a reload the pending ask is `resume_completed_task`, so the stored
  review is read-only. The user can still send its findings as normal
  feedback.
- **Retry** after a failed review updates the same `task_review` message in
  place, so each completion has at most one review message.

### Comment threads

A `vscode.comments` controller named `kitpilot-review` adds one thread for each
finding, on the `file:` URI of the workspace file.

The existing checkpoint diff (`checkpointDiff`) opens both sides with
`cline-diff:` URIs, so threads on the workspace file would not show in it. For
this reason, **Open changes** does not reuse that diff. It calls
`vscode.changes` with the same `getDiff` result. The original side is the
`cline-diff:` URI with the `before` content. The modified side is
`vscode.Uri.file(change.paths.absolute)`, because the review diff always ends at
the working tree. The threads then show on the modified side of the diff and in
the normal editor, and the line numbers are the working-tree lines that the
reviewer read. A finding on a deleted file gets no thread. It shows only on
the card.

The threads are read-only in phase 1. Each thread has a **Resolve** action. A new
review or a new task removes the old threads.

### Cost

Before each reviewer request, the service stops the review if the cost of the
current budget window (`getBudgetWindowTreeCost`, or `getApiMetrics` if that
fails) has reached `allowedMaxCost`. The card then shows the failure and a
**Retry** button. The reviewer cost and tokens are stored on the
`task_review` message, and `getApiMetrics` adds them to the task total and token
counts (not to `contextTokens`), so the total and the `allowedMaxCost` check
include them. They are not written as `api_req_started` messages, because the
webview clears the completion buttons when it sees one. Phase 1 gives no cost
estimate before the review starts. Copilot reports a cost of zero, so an
estimate in cost would not be correct.

## Errors

- If the reviewer request fails, the card shows the error and a **Retry**
  button. The task does not change.
- If the completion prompt is answered during a review, KitPilot stops the
  review (see "Review state").
- The review never edits a file and never runs a command.

## Alternatives

1. **A read-only mode and a subtask.** Rejected for phase 1. See "The reviewer
   runs outside the task loop".
2. **Call the external Arbitor tool.** Rejected for phase 1. It needs the
   `claude` and `codex` command-line tools, which the Windows work machine does
   not have. Phase 3 can add it where it is installed.
3. **No tools for the reviewer, one request.** Rejected. A reviewer that cannot
   read the code around a change gives weak findings.

## Tests

- The input collection: request, claims, tool calls with failures, diff with
  the 60,000-character limit, and the "no checkpoints" case.
- The diff range: a task whose only file change came from `execute_command`
  before any edit tool appears in the first-review diff; a resumed task still
  diffs from the root commit; **Review again** diffs from the hash of the most
  recent review answered with **Request changes**; **Reject** restores the root
  commit and keeps the `task_review` message.
- The `.pytest_cache/` fixture: the model claims that it deleted the folder,
  but no action did, and the reviewer marks the claim not supported.
- The model selection: a different family, the preference list and the
  `maxInputTokens` fallback, the fallback to the same model.
- The reviewer loop: a valid `submit_review`, a missing `submit_review` after 12
  requests, a path outside the workspace, a path that `.kitpilotignore` blocks.
- The output check: a file that does not exist, a line past the end.
- The actions: **Request changes** answers the completion prompt with the
  findings, **Reject** asks before it restores, the limit of three reviews
  (failed reviews not counted), and no **Review** button on a subtask.
- The review state: after the `task_review` message, its progress updates and
  the review-start `checkpoint_saved` message are added, the `completion_result`
  ask is still pending, and **Request changes** resolves it with
  `messageResponse`; the user sends feedback during a review and the review is
  cancelled; a finished review whose ask was answered shows as stale with
  disabled actions; after a reload the review is read-only and **Request
  changes** is not offered; **Retry** keeps one `task_review` message.
- The cost: the review stops at the cost cap, `getApiMetrics` includes the
  review cost, and no `api_req_started` message is added during a review.
- The comment threads: they are added, resolved, and removed. A unit test checks
  that the modified-side URI passed to `vscode.changes` equals the thread URI.
  It also checks that a deleted file gets no thread. Before the implementation,
  a prototype in the extension host opens the review diff for a finding on a
  changed line. It confirms that the thread shows on that line on the modified
  side.
- The settings page and the review card in the webview.

## Open questions

1. Must **Request changes** send the advisory findings too, or only the blocking
   findings and the failed claims? The proposal sends only the blocking
   findings and the failed claims.
2. Must `auto` mode review a task that changed no files? The proposal reviews
   it, because a false claim can occur without a file change.
