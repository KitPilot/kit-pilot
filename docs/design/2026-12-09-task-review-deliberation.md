# Task review: reviewer selection, decisions and deliberation

Status: built. Date: 2026-12-09. This design changes
[the phase 1 design](2026-12-08-task-review.md) of the task review.

## Problem

The user tested the task review in 0.2.18 and found three problems:

1. A model from the reviewer menu starts the review at once. The user cannot
   select a model first and then decide to start. A review costs money.
2. **Approve** records the decision but nothing else changes. The user did not
   see a result and thought that the button did not work.
3. The user cannot control which findings the model fixes. **Request changes**
   sends all blocking findings and no advisory findings. The model that did the
   work cannot answer a finding. The user wants a discussion in which that model
   can defend its approach, before the user decides.

## Goals

1. A model from the reviewer menu only selects the reviewer. **Review** starts
   the review.
2. Each decision shows a clear result on the card.
3. The user selects the points that the model must fix.
4. The user can start one round of discussion: the task model answers each
   point, then the reviewer rules on each point that the task model disputes.

## Not in this change

- More than one round of discussion.
- More than one reviewer.
- A discussion that uses the full conversation of the task.

## Points

A point is one finding, or one claim with the status `not_supported` or
`contradicted`. KitPilot gives each point an ID when the review completes:
`F1`, `F2` and so on for findings. A claim gets `C` and its place in the full
list of claims, so the claim IDs can have gaps, for example `C2` and `C5`, and
they do not change. The
discussion, the selection and the fix request use these IDs.

## Reviewer menu

A model from the menu now saves `kit-pilot.taskReview.model` and closes the
menu. It does not start the review. The button then shows the selected model,
for example **Review · claude-sonnet-5**. **Review** starts the review with the
model on the button. The note at the bottom of the menu says this.

## The review card

When the review is done and the completion prompt is pending, each point has a
checkbox. The first selection is:

- every blocking finding and every failed claim: selected;
- every advisory finding: not selected.

The selection is stored on the `task_review` message (`selected`, a list of
IDs), so it stays after the webview reloads. A change of the selection sends a
`select` message and does not call a model.

The card has these actions:

| Action               | Result                                                                           |
| -------------------- | -------------------------------------------------------------------------------- |
| **Discuss**          | Starts the discussion. Shown only before a discussion completed.                 |
| **Fix selected (n)** | Sends the selected points to the task model. Disabled when no point is selected. |
| **Accept as is**     | Closes the review. The files and the task do not change.                         |
| **Reject**           | As in phase 1: asks, then restores the files to the start of the task.           |

All actions are available only while the reviewed completion prompt is pending,
as in phase 1. During a discussion, **Fix selected**, **Accept as is** and
**Reject** are disabled.

### Results

Each decision replaces the actions with one result line, and removes the
comment threads:

- **Accept as is**: "You accepted the work without changes." The card also
  shows **Start New Task**, which does the same as the button under the chat.
- **Fix selected**: "KitPilot sent n points to the model." The task continues
  in the chat, as for **Request changes** in phase 1.
- **Reject**: as in phase 1.

### Fix request

**Fix selected** answers the completion prompt with `messageResponse`, as
**Request changes** did. The text lists the selected points only. For a point
that was discussed, it adds the answer of the task model and the ruling of the
reviewer, so the task model knows what was agreed.

## Discussion

**Discuss** runs one round with two steps. The discussion is stored on the same
`task_review` message (`deliberation`).

### Step 1: the task model answers

The task model is the model of the task (`task.apiConfiguration`). It gets:

- the same inputs as the reviewer: the request, the completion summary, the
  todo list, the actions and the diff;
- the review: the verdict, the summary and each point with its ID.

It does not get its full conversation. A conversation can have more than
100,000 tokens, so each discussion would cost too much.

It has the read-only tools of the reviewer, and `submit_response`. For each
point it gives a position, `agree` or `disagree`, and an argument. For
`disagree`, the argument must give evidence, for example a file and a line.
It cannot change files.

### Step 2: the reviewer rules

If the task model disputes one or more points, the reviewer model gets the
same inputs, its own review, and the answers of the task model for the disputed
points. It has the read-only tools and `submit_rulings`. For each disputed
point it gives a ruling, `withdrawn` or `stands`, and a reason. If the task
model agrees with all points, step 2 does not run.

### After the discussion

The card shows, for each point, the position of the task model and the ruling
of the reviewer, with the text. The selection is set again:

- a point that the task model agrees with: selected;
- a disputed point that stands: selected;
- a disputed point that the reviewer withdrew: not selected.

The user can change the selection before **Fix selected**.

### Limits and errors

- Each step permits 12 requests, as the review does.
- The cost limit, the cancellation when the completion prompt gets an answer,
  and the read limits are the same as for the review.
- A point ID that the model gives and that does not exist is ignored. A point
  without an answer counts as `agree` in step 1. A disputed point without a
  ruling counts as `stands`.
- If a step fails, the card shows the error and **Retry**. Retry runs the
  discussion again from step 1.
- The cost and the tokens of the discussion add to the `task_review` message,
  so they count in the task total and in the spending limit.

## Compatibility

A `task_review` message from 0.2.17 or 0.2.18 has no point IDs and no
selection. KitPilot gives the IDs when it reads the message. A decided or
stale review stays read-only. The decision values stay the same:
`approve` is **Accept as is** and `changes_requested` is **Fix selected**.

## Tests

- The menu selects the reviewer and does not start a review. **Review** starts
  a review with the selected model.
- The first selection, a change of the selection, and the selection after a
  discussion.
- **Fix selected** sends only the selected points, with the discussion of
  each point. It is disabled when no point is selected.
- **Accept as is** shows the result and **Start New Task**, and removes the
  comment threads.
- The discussion: all points agreed (step 2 does not run); a disputed point
  that stands; a disputed point that the reviewer withdrew; an unknown ID; a
  missing answer; a failed step and Retry; the cancellation when the prompt
  gets an answer.
- The cost of the discussion is in the task total.
- A review message from 0.2.18 shows correctly.

## Decisions from the design review

Arbitor approved this design with ten minor notes. The build applies them:

1. **Automatic** in the menu also only selects. It saves `otherFamily`.
2. Step 2 uses the model that did the review. The review stores the vendor and
   the ID of that model. If the model is not available, the discussion fails
   with an error. KitPilot does not select a different model.
3. The discussion builds the inputs again from `fromHash` without a new
   checkpoint, and it does not change the diff range of the review.
4. The checkboxes and the decisions are locked while a discussion runs. The
   extension also refuses them. The discussion uses the same `running` list as
   the review, so only one runs for each task.
5. **Discuss** is hidden when the review has no points. A running discussion
   has a **Stop** button.
6. **Retry** after a failed step 2 keeps the answers of step 1 and runs only
   step 2.
7. The menu choice is a setting for all tasks. The note in the menu says this.
   The button shows the model that KitPilot uses, also for `otherFamily`.
8. The prompts list the point IDs.
9. Each step calculates its cost with the settings of its own model. A review
   from 0.2.17 or 0.2.18 with **Request changes** has no list of sent points.
   The card then shows the number of blocking points. When the reviewer is the
   task model, the tooltip of **Discuss** says that the discussion is less
   useful.
10. The step 2 prompt tells the reviewer to check the evidence with the tools
    before it withdraws a point, and to say what it checked.
