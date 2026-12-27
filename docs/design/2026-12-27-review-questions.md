# Task review: threads and questions

Status: built. Date: 2026-12-27. This design changes
[the review window](2026-12-25-review-window.md).

## Problem

1. The window shows the IDs `F1` and `C2`. The user does not know what they are.
2. The answers of the task model are in a different place from the points.
3. A question about a point goes to the task. The review then closes, and the
   task model does not know the point.

## Threads

Each point is one thread, with a number and a title. The thread shows the text
of the reviewer, the answer of the task model, the ruling, and the questions of
the user. A label shows the outcome: both agree, withdrawn, or still disputed.
The IDs stay in the data and in the submit tools. `namePoints` replaces an ID
in the text of a model with the number of the point.

## Questions

The user selects a point, or the full review, and the model that answers. The
model gets the inputs of the review, the points with their threads, and the
question. It can read, search and list files. It cannot change files. A
question has a limit of 8 requests, and the spending limit includes them. The
answer is in the `questions` list of the `task_review` message. **Fix** sends
the questions and the answers of the selected points to the task model.

While the window is open, the chat box has a target: ask about the review, or
continue the task. The first target is the review, because a question to the
task can change files. There are two exceptions. A review without points starts
with the task. If the user types while the review completes, the message stays
a message for the task.

## The task continues

The review stays open when the user continues the task. It becomes one line. The
user can act again when the task completes, or when the user opens the
completed task again. **Fix** then tells the task model to check each point
against the current files. **Reject** is not available, because it also removes
the work after the review. A new review replaces the open review.

The first message after the review includes the points for the task model. The
model must not fix a point unless the user asks for it.

## Reload

A question or a discussion stores the prompt that waited when it started. After
a reload, a different prompt waits. Then the window shows that the step stopped.
