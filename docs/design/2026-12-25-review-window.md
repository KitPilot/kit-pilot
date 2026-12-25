# Task review: the review window

Status: step 1 is built. Date: 2026-12-25. This design changes the card of
[the deliberation design](2026-12-09-task-review-deliberation.md).

## Problem

1. The review card shows one line of progress. Each step replaces the step
   before it. The user cannot see what the reviewer read or wrote.
2. The answers and the rulings are under each point. They do not read as a
   discussion.
3. A long card moves the chat away from the user.

## The window

The window is above the chat box and has the full width of the panel. It shows
the review as turns of the reviewer and the task model. Each model has a name,
an icon and a color. Steps in a row become one line that the user can open.

- The window opens when a review starts. The user can minimize it to one line.
- The first height is 300 px. The user can drag the top edge or use the arrow
  keys. KitPilot keeps the height. The chat box does not change the height.
- The IDs of the points are also above the buttons, so the user always sees
  the selection. The tooltip of an ID gives the definition of the point.
- While the window waits for a decision, it replaces **Start New Task**. The
  button shows again if the user minimizes the window.
- After the decision, the window closes. The card in the chat shows the result
  and a button that opens the discussion again.

## The log

The `task_review` message has a `log`. An entry is a step or a text of a model.
A step names the file or the search. It never holds the content of a file. The
log has a limit of 200 entries, and each text has a limit of 2,000 characters.
The log does not go to a model, and it needs no additional request.

A retry of the review starts a new log. A retry of the discussion removes only
the entries of the steps that run again.

## Stop and Retry

The user can stop a review, not only a discussion. A stopped review has a
**Retry** button while the completion prompt waits.

## Step 2, not built

The user sends a message that starts with `@` and a model, and that model
answers in the window. Each answer is a request, and the spending limit
includes it.
