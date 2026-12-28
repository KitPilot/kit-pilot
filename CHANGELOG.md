# KitPilot Changelog

## 0.2.25

### Added

- **You can now ask about a review point before you decide.** Select **Ask about this** on a point, and select which model answers. Before, KitPilot sent your question to the task, and the review closed. Now the answer shows under the point, and the review stays open. Each question uses Copilot credits, and the spending limit includes it.
- **The chat box shows where your message goes.** While a review is open, you can ask about the review or continue the task. If you send a question by mistake, select **Send to the task instead**.

### Changed

- **Each review point is now a thread.** Before, the discussion was one long list, and points had names such as F1 and C2. Now each point has a number and a title. The answer of the task model is below the point, and a label shows if both models agree.
- **A review stays open when you continue the task.** Before, you could not use the points after you sent a message. Now the review becomes one line, and you can send the points when the task completes. Reject is not available then, because it also removes the new work.
- **The task model now knows the open review.** Before, it did not know what a point was when you wrote about it in a message.

### Fixed

- **A completed task with a review stays complete when you open it again.** Before, KitPilot showed it as a stopped task, and you could not use the review.
- **KitPilot no longer loses the last messages of a task.** Before, an older copy of the messages could replace a newer copy on the disk. Then the last messages were not there when you opened the task again. Now KitPilot writes the copies in order.

## 0.2.24

### Added

- **The task review now has its own window above the chat box.** Before, the review showed one line of progress, and the answers were under each point. Now you can read the full discussion between the reviewer and the task model, and see which files each model read. You can change the height of the window or minimize it. After your decision, the window closes, and the card in the chat can open the discussion again.
- **The ID of a review point now has a tooltip.** Move the mouse over an ID, for example F2 or C1, to see what the point says.
- **You can now stop a review and start it again.** Before, you could stop only the discussion.

### Fixed

- **The welcome message is now correct in all languages.** Before, 17 languages showed an old Roo Code message. It said that this was the last version and that there would be no more fixes. That is not true for KitPilot. Now these languages show the correct message in English. The message also names Roo Code as the project that KitPilot comes from.
- **The Review button now fits in a narrow panel.** Before, the panel cut off the end of the button when the name of the model was long.

## 0.2.23

### Added

- **KitPilot can now search your documents.** Put PDF, Word, Excel, Markdown or text files in the `.kitpilot/docs/` folder of your workspace. Before, KitPilot could read such a file only when it knew which file to open. Now it searches all of them, reads the applicable pages, and names the document and the page in its answer. The search works on your computer and does not need Ollama. The passages that it finds go to the Copilot model.

### Changed

- **KitPilot loads less code when VS Code starts.** Before, KitPilot loaded the token counter at each start, although only a task needs it. Now it loads when a task first uses it. The main file of KitPilot is 44% smaller.

### Security

- **`.kitpilotignore` now covers many more terminal commands.** Before, KitPilot examined only the first word of a command. Thus `cat .env` was blocked, but `rg KEY .env`, `bash -c "cat .env"` and `cd src && cat ../.env` were not. Now KitPilot examines each part of the command, and it blocks a command that clearly reads a blocked file.
- **KitPilot now asks you about a command that can read a blocked file.** Examples are `cp .env copy.txt`, a script that names the file, and a search of a full folder that contains the file. KitPilot asks even if you auto-approve commands, and the request tells you why.
- **An error in the check no longer gives access to a file.** Before, KitPilot allowed access when the check failed. The rules also did not apply in a workspace that you opened through a symbolic link. Now KitPilot blocks the file in these cases.

`.kitpilotignore` is not a sandbox. A script can still open a blocked file, and KitPilot cannot always see this in the command.

## 0.2.22

### Fixed

- **The KitPilot panel no longer freezes or turns grey in long tasks.** Before, each new chat message sent the full list of messages to the panel again. In a long task, for example one that reads many logs, each update was megabytes, and the panel stopped. Now KitPilot sends only the new or changed messages.

### Changed

- **All KitPilot text now uses the Inter font.** Inter is bundled with KitPilot, so the text looks the same on macOS, Windows and Linux. Inter replaces the Segoe UI font that 0.2.21 used for the chat box on Windows. Code keeps your editor font.
- **The settings page has a new layout.** The navigation shows an icon with its label under it, and the selected item has a highlighted box. Each group of settings is a see-through card with rounded corners, and thin lines separate the settings.
- **The chat box is 30% less bright.** Its fill and glow are 30% weaker, and the border keeps its color.
- **The Review button now looks like a button.** It is a see-through pill with a teal border, so it is clear that you can select it.

## 0.2.21

### Fixed

- **The chat box now keeps its colors on Windows when Transparency effects is off.** Before, with this Windows setting off, the box was dark and only the border had color. Now the box shows its blue-to-green fill. While you type, the fill becomes 30% darker.
- **The chat box text on Windows now uses the font of VS Code.** Before, the text could look bold, because KitPilot used the Segoe UI Variable font. Now it uses Segoe UI, as the rest of VS Code does. The Mac keeps the system font.

## 0.2.20

### Fixed

- **The chat box now shows its color fill on Windows.** Before, on some Windows computers the fill was black and only the border had color. Now the fill shows on Windows as on the Mac.
- **The placeholder text in the chat box is no longer bold on Windows.** The Windows font has no medium weight, so Windows showed the text as semibold. Now Windows shows it in the normal weight.

### Changed

- **The chat box fill now dims while you type, and its colors move slowly.** When there is text in the box, the fill dims by 30%, and the text does not change. The blue, teal and green colors move across the box in a slow cycle. If you turn on "reduce motion" in your operating system, the colors do not move.

## 0.2.19

### Added

- **You can now discuss a review before you decide.** Select **Discuss** on the review card. The model that did the task answers each point: it agrees, or it disagrees and gives evidence. Then the reviewer rules on each disputed point, after it checks the evidence in the files. The card shows the answers and the rulings under each point. Neither model changes files during the discussion.
- **You now select which points the model fixes.** Each finding and each unsupported claim has a checkbox. The blocking points are selected first, and after a discussion the selection shows the points that are agreed or that still stand. **Fix selected** sends only the selected points to the model, and the task continues.

### Changed

- **The reviewer menu now only selects the reviewer.** Before, a model from the menu started the review at once. Now the button shows the model that you selected, and **Review** starts the review.
- **Accept as is replaces Approve, and shows a clear result.** Before, **Approve** recorded your decision but nothing else changed. Now the card says that you accepted the work, removes the review comments in the editor, and offers **Start New Task**.
- **The chat box has a new look.** It has a see-through blue-to-green fill, a gradient border with a soft glow, and the system font. The controls are pills, and the send button is a filled circle when there is text to send. Light themes get a weaker glow. High contrast themes and the "reduce transparency" setting get a solid box.

### Security

- **The review no longer reads a file outside the workspace because of a finding.** Before, a reviewer could name a file outside the workspace in a finding. KitPilot then read that file to count its lines and added a comment to it. Now such a finding gets no link and no comment, and KitPilot does not read the file.

## 0.2.18

### Added

- **You can now select the model that reviews a task.** With Copilot, an arrow next to **Review** opens a list of the models that can review. The list shows the context size of each model and marks the recommended model. It also warns you about a model of the same family as the task model. The model that you select starts the review and becomes your default reviewer. The **Review** button shows its name.

### Fixed

- **Reject no longer restores files after the task continued.** Before, if you sent a message while the Reject confirmation showed, and then confirmed, KitPilot restored the files while the model worked on them. Now KitPilot does not change the files, and the review shows as stale.
- **The review of a large task now stays within its size limit.** Before, a task with many changed files sent more diff text to the reviewer than the limit permits. Now the reviewer gets the diff up to the limit, and a list of the files that are left out.

## 0.2.17

### Added

- **A second model can now review a completed task.** When a task completes, select **Review** under the summary. A model of a different family examines your request, the claims in the summary, the tool calls and the file changes. It can read files but cannot change them. The review card shows a verdict, a check of each claim and the findings. The findings also show as comments on the lines in the editor.
- **You decide the result of a review.** **Approve** records your decision. **Request changes** sends the problems to the model, and the task continues. **Reject** asks you first, then restores the files to the start of the task. Set `kit-pilot.taskReview.mode` to `auto` to start a review at each completion, or to `off` to hide the button.

### Changed

- **The model button in the chat box now shows only the model name.** Before, it also showed the context size of the selected model. The list of models still shows the context size of each model.

## 0.2.16

### Added

- **You can now name commands that always wait for you.** Add command prefixes under **Settings → Auto-Approve → Ask Before Running**, or in `kit-pilot.askCommands`. KitPilot then shows the Run button for these commands, even when you allow all commands with `*`. Other commands still run without approval, and denied commands are still refused. An entry also matches a command inside a wrapper, for example `powershell -Command "Remove-Item x"`.

### Fixed

- **The command lists in your VS Code settings now apply.** Before, KitPilot showed `kit-pilot.allowedCommands` and `kit-pilot.deniedCommands` from your settings on the settings page, but it did not use them to approve or refuse a command. Now it uses them.

## 0.2.15

### Fixed

- **New Claude models now think, and new models have an effort selector.** Before, KitPilot did not turn on thinking for Claude Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.2, and it showed no effort selector for them or for the GPT-6 models. Now thinking is on for every Claude model that supports it. Opus 5.5, Sonnet 5.5, Fable 5.2 and GPT-6 Astra offer Low to Max. Other new Claude and GPT models offer Low, Medium and High until KitPilot adds their full list.

## 0.2.14

### Changed

- **KitPilot now gives the model shorter and clearer instructions.** Before, KitPilot sent the long instructions that it inherited from Roo Code. They contradicted themselves in places, and they named a wrong project folder. The new instructions are 60% shorter. They tell the model to ask you when a request is not clear, and not to report an action that did not succeed.
- **The model can now answer you and ask you questions in plain text.** Before, KitPilot told the model that a reply without a tool was an error, and sent more requests. Now such a reply ends the turn, and KitPilot waits for your answer.
- **The model now keeps its reasoning between turns and reads your request first.** KitPilot sends the reasoning of the model back on later turns, as Claude Code does. Your message now comes before the workspace overview, and the instructions arrive as instructions, not as an earlier reply of the model.
- **The four experimental settings are removed.** `kit-pilot.experimentalPlainReplyEndsTurn`, `kit-pilot.experimentalPreserveReasoning`, `kit-pilot.experimentalSystemPromptAsUserMessage` and `kit-pilot.experimentalUserMessageFirst` are now always on, so you do not need to set them.

## 0.2.13

### Fixed

- **KitPilot can now save and delete memories.** Before, KitPilot dropped every `remember_this` and `forget_this` call, and the model was not told. Thus the model said "I will save the memory now" many times, and some responses looked empty. Now both tools work.
- **Experimental reasoning replay now stays on after an unrelated error.** Before, an error such as "Model declined to respond" turned off `kit-pilot.experimentalPreserveReasoning` for the rest of the session. Now only an error about the reasoning turns it off.

## 0.2.12

### Fixed

- **KitPilot now recovers when Copilot rejects a request as too long.** Before, the task stopped with "prompt is too long". KitPilot did not recognize the error from Copilot, so it did not reduce the conversation. Now KitPilot reduces the conversation and sends the request again.
- **Claude Opus 5 and other new models now accept images.** Before, KitPilot used a list of model names, and the list did not include Claude Opus 5, Claude Sonnet 5, Claude Fable 5, Gemini 3, and some other models. Now KitPilot uses the image support that Copilot reports for each model.

## 0.2.11

### Fixed

- **The KitPilot sidebar now loads again by itself after an update.** Before, the sidebar sometimes stayed blank after an update, mostly on Windows. You then had to reload the window. Now KitPilot loads the sidebar again after 10 seconds. KitPilot offers a window reload only if the second load also fails.

## 0.2.10

### Added

- **Four experimental settings can help the model understand your prompts.** All four are off by default, and they apply to the VS Code Language Model provider. `kit-pilot.experimentalPlainReplyEndsTurn` lets the model answer you or ask you a question in plain text. Before, KitPilot told the model that a reply without a tool was an error, and sent more requests. `kit-pilot.experimentalPreserveReasoning` keeps the reasoning of the model between turns. `kit-pilot.experimentalSystemPromptAsUserMessage` and `kit-pilot.experimentalUserMessageFirst` change where KitPilot puts its instructions and your message.

### Fixed

- **Claude Fable 5.1 and Claude Opus 4.8 Fast now think before they answer.** Before, KitPilot did not turn on thinking for these models, and it did not show their effort selector. Now they have the same effort levels as in Copilot.

## 0.2.9

### Changed

- **Mode icons now use distinct colors.** Before, all default mode icons used the same color. Architect, Code, Ask, Debug, and Orchestrator now have separate colors for light and dark themes. Selected rows and high-contrast themes use the theme's text color.
- **Chat input text and controls now have stronger contrast.** Before, the background tint and reduced text opacity made some labels difficult to read. The background now has a lighter tint, and active labels, context limits, placeholders, and hints use opaque text. The controls use the theme's input colors. The controls wrap to another row when the sidebar is narrow.

## 0.2.8

### Changed

- **Five settings sections now use clearer icons.** Before, Modes, Skills, Context, UI, and Language used less specific symbols. Their new icons follow the same outline style as the mode selector. The settings sidebar and search results use the same symbols.
- **The mode selector now uses matching outline icons.** Before, the default modes used emoji with different colors and sizes. Architect, Code, Ask, Debug, and Orchestrator now use icons that follow the VS Code theme. The icons appear in the mode list and the selected-mode button. Custom mode names keep their existing appearance.

### Fixed

- **The effort selector now uses a separate list for each model.** Before, each supported model showed only Low, Medium, and High. KitPilot now includes the additional levels in the model documentation. Extra High and Max are separate choices. Copilot can restrict the levels that its service accepts.

## 0.2.7

### Added

- **The chat model selector now shows a model logo.** Before, the selector showed only the model name. Claude now has its flower logo, and Gemini has its star logo. The logo has the same height as the model text.
- **You can now select the effort level in the chat box.** Before, KitPilot only showed the effort level. Supported Copilot Claude and GPT models now offer Default, Low, Medium, and High on VS Code 1.136 or later. KitPilot saves the level for each model family in each settings profile. Default uses the VS Code model settings.
- **The model selector now shows the input context limit.** Before, you had to find the limit elsewhere. Each model now shows its reported limit, such as 200K or 1M. Point to the limit to see the exact token count. KitPilot hides the limit if VS Code does not report it.

### Fixed

- **KitPilot no longer picks a model that is too small to work in.** If you had not chosen a model, KitPilot took whichever one the provider listed first. Copilot lists models it uses for its own housekeeping beside the ones you would choose, and one of them holds about 12,000 tokens. A task that landed on it filled the window, condensed what it had, forgot its progress, and started again. One task did that 62 times and never finished. KitPilot now takes the model with the most room when you have not chosen one, and says which it took. Choosing a model in the settings still overrides this.

## 0.2.6

### Changed

- **The document readers load only when you open a document.** The libraries that read PDF, DOCX and XLSX files were part of the code that KitPilot loads at start, because the code that reads plain text sat in the same file. Thus a terminal command or a difference view pulled in a document reader that it never used. They now load the first time you open such a document. The code that KitPilot loads at start went from 10.7 to 5.3 megabytes, and the work that moved costs 124 milliseconds and 46 megabytes of memory when it does run. These are measurements of the built code, not of the time that VS Code takes to start KitPilot, which is not measured.
- **The verification command runs one time for each completion.** If you set `kit-pilot.verifyCommand`, KitPilot told the model to run it and then ran it again itself. An expensive test suite therefore ran twice for one task. KitPilot now runs it, and the model is told not to. You see the same check, in half the time.

### Added

- **A new tool finds where a name is defined and where it is used.** Before, KitPilot answered "where is this defined?" by reading files until it found the answer. It now asks the editor, which is the same thing that answers "Go to Definition". For a list of uses it also runs a text search, and it marks each line to say which found it. A line the editor resolved is the name you asked for. A line only the text search found may be a comment, a string, or a different name that reads the same, so KitPilot checks it before it changes it. The list does not prove that every use is there.

### Fixed

- **A verification command that is stopped no longer counts as a pass.** If the command was killed, or if it could not start, KitPilot read the result as success and finished the task. A test suite that ran out of memory therefore looked like a test suite that passed. Both cases now stop the completion and report what happened.
- **KitPilot now says when no model is available, instead of answering for it.** If no language model matched your settings, KitPilot quietly stood in for one and replied "Language model functionality is limited" to everything. The task then behaved as though it were working: it ran, it produced that sentence, it used no tool, it tried again, and it kept going until it stopped. One task spent seven minutes and 118 messages that way. KitPilot now reports which model it looked for and what to do about it.
- **A failing verification command now tells the model what went wrong.** KitPilot read the error from one output stream only, but a compiler and most test runners write their errors to the other one. The model was told that the check failed and nothing more, so it could not fix it. It now gets the command's output, shortened at both ends if it is long.

## 0.2.5

This release corrects the text on the Marketplace page. KitPilot behaves as
before.

### Fixed

- **The Marketplace page credits Roo Code again.** KitPilot is a fork of Roo Code. A rename replaced the upstream name with KitPilot's own name in the attribution text. Thus the page stated that KitPilot is not affiliated with itself, and it credited Roo Code's work to KitPilot. The page now names Roo Code correctly, and the wording agrees with the NOTICE file.

### Security

- **The command line interface in the repository is quarantined.** The command line interface is not part of KitPilot, and no release contains it. Its instructions told you to download and run a script from a GitHub account that does not exist. Anybody can register that name and then control what the script installs. The instructions are gone, the script accepts a local file only, and the package now states that it does not run. If you followed those instructions, examine what the script installed.

## 0.2.4

### Fixed

- **The spending limit no longer asks again for money you already approved.** If you approved carrying on past a cost limit and then reloaded the window, KitPilot forgot that approval and counted the whole run's cost from scratch — so it asked again straight away for spending you had already allowed. The approval now survives a reload. If you later rewind or edit a message and remove some of that spending, the limit re-checks against what the run actually costs now, so the removed amount cannot quietly become spending that never counts.
- **KitPilot now tells you when a hook will never run.** Hook settings accept nine event types, but only three of them currently do anything. A hook placed on one of the other six was accepted without complaint and then simply never fired, with nothing to explain the silence. The hooks report now says which events are accepted but not yet in use, and still loads the hook. Events you have declared but left empty stay quiet.

## 0.2.3

### Changed

- **The spending limit now covers a whole run, not each task separately.** If you set a cost limit and KitPilot broke your work into subtasks, every subtask used to start its own budget from zero — so a job could quietly spend several times the limit before asking you. The limit now counts the entire run, including subtasks, and asks before continuing once the limit is crossed. If you have a limit set, expect to be asked sooner on larger jobs than before. The cost shown in the task header now matches the number the limit is checked against.

### Fixed

- Code search now looks in the folder the task is actually working in. In a workspace with more than one folder open, it could search a different folder's index and return results from the wrong project.
- Links are now opened only if they are ordinary web addresses. Anything else is refused rather than handed to whatever app the system has registered for it.

## 0.2.2

This release closes the remaining upgrade-time trust gaps after KitPilot became a Copilot-only extension.

### Security

- Existing installs now delete credentials and saved profile fields from every retired direct provider, including old Codex OAuth, cloud-embedding, router, and image-generation integrations. Unsupported provider values are normalized to VS Code LM and cannot be written back into extension state.
- Removed the remaining reachable OpenRouter and Requesty sign-in callbacks, provider model lookups, image-generation execution paths, and external-provider webview network permissions.

### Fixed

- Legacy cloud code-index settings are now disabled and reset to a known localhost Ollama configuration instead of carrying an old cloud URL, model, or embedding size into the local embedder.
- Old task histories that mention the retired image-generation tool still load safely and now return a clear retired-tool result if replayed.

## 0.2.1

This release makes KitPilot's package, indexing settings, and privacy promises agree with what actually runs.

### Changed

- **A 33% smaller download.** The VSIX is down from 27.5 MiB to 18.4 MiB after removing 286 unused debug source maps — 9.2 MiB less to download and install.
- **Local embeddings only.** Code indexing now shows Ollama, the one embedding provider KitPilot actually supports, instead of cloud options that failed after saving. Existing cloud-provider settings are safely treated as Ollama settings, and new saves are enforced by the extension as well as the UI.
- **Clearer indexing privacy.** The privacy notice now explains that Ollama and Qdrant default to local endpoints but can be pointed at hosts you control, and that an optional Qdrant key is kept in VS Code's SecretStorage.

### Fixed

- Removed retired OpenAI Codex sign-in code from startup and securely clears its old tokens, along with obsolete cloud-embedding keys, on upgrade.
- Removed duplicate webview startup work and restored `.rooignore` compatibility when a project has not yet migrated to `.kitpilotignore`.
- Release packages can no longer opt past secret scanning or include `.env` and source-map files. Pull requests and releases now run quality gates and validate the exact VSIX before it is published.
- Corrected the documented minimum VS Code version to 1.107.
- Hardened hook execution against a harmless broken-pipe error that could surface when a hook command exits before KitPilot finishes sending it input.

## 0.2.0

KitPilot can now run commands in the background and keep working — the milestone this version number was waiting for.

### Added

- **Background tasks.** KitPilot can start long-running commands — dev servers, file watchers, big test suites, slow builds — in the background and keep working while they run. It gets a task handle back in about two seconds and carries on; commands that fail instantly (a typo, a missing tool) still report their error right away instead of pretending to run.
- **Watch for readiness.** When starting a background task, KitPilot can watch its output for a pattern — say, a dev server's "ready in 320ms" line — and gets told the moment it appears. That means it can start your server, keep coding while it boots, and only then go test the endpoint.
- **Check and stop.** Two new abilities go with this: checking a background task (its status plus only the output that's new since the last look, with an optional bounded wait for a pattern) and stopping one (cleanly killing the whole process tree when a server or watcher is no longer needed).
- **Wake on finish.** If a background task exits — or its watched pattern appears — while KitPilot is idle, KitPilot wakes up and reacts: a crashed dev server gets reported with its exit code and last output instead of sitting dead until you notice. A new checkbox under Terminal settings ("Wake the agent when a background task finishes", on by default) controls this; each wake costs one model request, so wakes are capped at three per minute. While KitPilot is actively working, background updates simply arrive with its next step at no extra cost.

### Changed

- Commands that KitPilot leaves running after a timeout are now tracked as background tasks too, so it can check on them or stop them later instead of losing track of them.

## 0.1.30

This release fixes models added with your own API key going missing from KitPilot.

### Fixed

- If you added a model to GitHub Copilot with your own API key (BYOK) — for example your own OpenAI, Anthropic, Gemini, or OpenRouter key — it stopped showing up in KitPilot's model list in 0.1.29. The new model filter was too strict and hid these along with the ones that genuinely don't work. KitPilot now recognizes Copilot's own bring-your-own-key models and shows them again, while still hiding the separate providers (like Claude Code or the Copilot CLI) that can't be used from KitPilot.

## 0.1.29

This release cleans up the model list and makes the chat input easier to read.

### Changed

- The placeholder and hint text inside the chat input are now brighter and a touch bolder, so they stay easy to read against the input's gradient background on both light and dark themes.
- The VS Code LM provider settings now include a short note about "Thinking Effort" (how hard Copilot models reason): it's set in VS Code's own model picker, not in KitPilot, and whatever level you choose there already applies to KitPilot — so there's nothing extra to configure here.

### Fixed

- Recent VS Code versions can list the same model under several providers — for example "Claude Opus — Copilot", "— Copilot CLI", and "— Claude Code". Only the Copilot ones actually work with KitPilot; picking one of the others failed with an authorization error. KitPilot now shows only the models it can genuinely use, so you can't accidentally select one that errors out.

## 0.1.28

This release refreshes the chat input and makes broken panels explain themselves.

### Changed

- The chat input has a new look: the text area and its controls (mode, model, send) now sit together in one rounded card with a soft blue-to-green gradient. It adapts to your theme — a deep wash on dark themes, a pastel one on light themes — and your text stays as readable as before.

### Fixed

- If KitPilot's panel ever fails to finish loading — which can happen right after VS Code updates the extension while the panel is open — KitPilot now notices within a few seconds and shows a message with a one-click **Reload Window** button, instead of leaving you with a silent blank panel wondering what broke.

## 0.1.27

This release gives KitPilot's home screen a face.

### Changed

- The welcome screen has a new look: a backdrop of tiny sky-blue 0s and 1s, the KitPilot aviator cub gently floating above a proper wordmark, and a new tagline — "Cleared for takeoff. What are we building?" (in your language). The pattern fades out behind the mascot to keep things calm, and it appears only on the home screen — your active chats look exactly as before.

## 0.1.26

This release lets you see your spending before it hits the limit, and promotes two features out of the Experimental section.

### Added

- If you've set a maximum cost in the auto-approval settings, the task header now shows your spending against it — for example **$1.23 / $5.00** — with a progress bar that turns amber as you approach the limit and red past it. It updates live while KitPilot works.
- A warning appears in the chat when a task has used 80% of its cost limit (you can change the percentage with the new "Warn At" setting next to Max Cost), so hitting the limit is never a surprise. Dismiss it and it stays away until the next budget round.
- The task details now show how much of your input was served from the prompt cache. Cached input costs about a tenth of the normal rate, so a high percentage here means cheaper requests.
- **Background editing** is now a regular setting (under Context settings, off by default) instead of an experiment. When on, KitPilot edits files quietly in the background without opening diff views or stealing your focus. If you had the experiment enabled, your choice carries over automatically.

### Changed

- KitPilot can now always use your slash commands and skills when it decides they'd help — this no longer requires enabling an experiment. Each use still asks for your approval first (or follows your auto-approval settings, where it counts as a read-only action).
- The Experimental section is down to two entries (AI image generation and custom tools — both stay experimental for good reasons), and some leftover descriptions for experiments that no longer exist have been cleaned out.

## 0.1.25

This release makes KitPilot's token-usage tracking survive restarts and easy to read.

### Added

- KitPilot now keeps a running record of where your tokens go — how much is spent on your actual coding requests versus background work like summarizing long conversations. The totals are saved to `~/.kitpilot/usage-metrics.json`, so they keep accumulating across window reloads and VS Code restarts instead of resetting every session.
- The **KitPilot: Run Diagnostics** report now includes a "Token usage by purpose" section showing that breakdown — the share, token counts, and cost for each kind of work since the measurement started. If you want to see (or share) where your Copilot credits are going, run diagnostics and read that section; no digging through log files needed.

## 0.1.24

This release makes the cost and token numbers accurate instead of estimated.

### Changed

- KitPilot now uses the real token counts GitHub Copilot reports for each request, instead of estimating them by counting characters. Your per-request token and cost figures — and the spending limit introduced in 0.1.23 — are now based on Copilot's actual numbers, including how many input tokens were served from cache. (Previously these were an approximation; they could drift from what Copilot actually billed.)

## 0.1.23

This release makes spending visible now that GitHub Copilot has switched to usage-based billing, and fixes model details showing incorrectly for some Copilot models.

### Added

- KitPilot now shows a cost estimate for your requests. GitHub Copilot moved to usage-based (token) billing on June 1, 2026, and KitPilot used to show every request as $0. It now estimates each request's cost from Copilot's per-model token rates, so you can see what a task is costing. (Estimates are based on token counts and published rates — treat them as a close guide, not your exact invoice.)
- The spending limit now actually works with Copilot. If you set a maximum cost in the auto-approval settings, KitPilot will pause and ask before going over it. Previously this limit did nothing, because every request registered as zero cost.

### Fixed

- Fixed model details — such as the context-window size and whether images are supported — showing incorrectly for some Copilot models, including newer Claude and Gemini ones. The image-attachment button is no longer wrongly disabled for models that do support images, and the model card no longer reports a misleading context size.

## 0.1.22

This release is all about steering — changing your mind while KitPilot is working now does what you'd expect, at every point.

### Added

- You can now interrupt KitPilot mid-task by just typing. While the agent is actively working, sending a new message stops what it's doing and continues with your new instruction, instead of waiting in line behind the current work. The Send button clearly changes to **Interrupt & send** so you know what will happen before you hit Enter, and the input briefly shows "Stopping current turn…" while it switches over. You can still queue a message instead with the queue button. (This applies to your main task; messages sent while a sub-task is running, or when you already have messages queued, still queue as before.)

### Changed

- Typing a message while KitPilot is waiting for you to approve an action now **redirects** the agent instead of approving. Previously, sending a message at an approval prompt approved the pending action and tacked your message on as a note — so "actually, do it differently" could run the very thing you were trying to change. Now, typing a message cancels the pending action and sends the agent your new instruction. To approve, use the **Approve** button.

### Fixed

- Fixed a bug where changing your mind mid-task could be silently undone. If you sent a new instruction while the agent was running a sub-task — for example "actually just delete that whole section" while it was editing a file — the agent could carry out your change and then quietly revert it, because the main task never learned what you'd asked. Your mid-task messages to a running sub-task are now passed back to the main task and shown in the timeline, so a change you requested is no longer treated as a mistake to undo.

## 0.1.21

### Fixed

- Solved an issue where starting a new task could hang on "API request..." for over half a minute on machines where saving checkpoints is slow (for example, work computers with antivirus scanning). The checkpoint timeout setting is now respected, so a slow checkpoint can never hold up your task for longer than the configured limit.
- Fixed opening a task from the history list being unreliable — clicks that did nothing, needed a double-click, or occasionally required reloading the window. Opening a task right after KitPilot starts now works on the first click, rapid clicks no longer interfere with each other, and if a task genuinely can't be opened you now get an error message instead of silence.

## 0.1.20

### Added

- New **KitPilot: Run Diagnostics** command that checks your setup (Copilot connection, file search, hooks, memory) and tells you exactly what's wrong when chat seems stuck.
- KitPilot now warns you when a hooks configuration file has a mistake in it, instead of silently skipping your hooks.
- If you upgraded from Roo Code, KitPilot now offers to bring over your old settings and configuration files with one click.

### Fixed

- Fixed a broken GitHub link in the welcome announcement.

## 0.1.19

### Added

- Added a small animated stick figure above the chat input that appears while KitPilot is working, so you can tell the agent isn't stuck.
- Added a safety check that asks for confirmation before running dangerous shell commands like `rm -rf /`, `git reset --hard`, `docker prune`, `Format-Volume`, and similar. Can be turned off via the `kit-pilot.destructiveCommandGuard` setting.
- Added a safety check that asks for confirmation before any `git push --force` (and its variants like `--force-with-lease`, `-f`, `+refspec`). Can be turned off via the `kit-pilot.forcePushGuard` setting.

### Fixed

- Solved an issue where chat got stuck on "API request…" because KitPilot couldn't find the ripgrep binary on newer versions of VS Code. It now also looks in the new location VS Code ships it in.

## 0.1.18

### Added

- **Hook system — declarative shell guards around tool execution.** Three event types fire around every tool call: `PreToolUse` (before the handler runs — exit code `1` blocks it), `PostToolUse` (after the handler runs — exit `1` rewrites the tool result to an error so the model reacts), and `UserPromptSubmit` (when a fresh user prompt arrives — exit `1` aborts the prompt before any LLM call). Wire format is identical to Claude Code hooks (stdin JSON, `CLAUDE_*` env vars, exit-code semantics 0/1/2) so hook scripts are portable across Claude Code, code_puppy, and KitPilot. Config lives in `~/.kitpilot/hooks.json` (global) and `.kitpilot/hooks.json` (project); matcher syntax supports `*`, exact tool name, file extension (`.ts`), `A && B`, `A || B`, and regex. See `src/services/hooks/README.md` for a worked example (refuse `rm -rf`, scan prompts for AWS keys).
- **`verifyCommand` is now actually enforced.** The `kit-pilot.verifyCommand` setting was previously prompt text only — a polite instruction the model could ignore. It is now a synthetic `PreToolUse` hook on `attempt_completion`: the verify command literally runs before the model can declare a task complete, and non-zero exit blocks completion and feeds the failure back to the model. The prompt-text hint is kept so the model knows to expect verification (avoids a wasted round-trip).

### Changed

- **Complete Roo Code → KitPilot rename, hard switch (no back-compat).** All internal references — config directory (`~/.kitpilot/`, project `.kitpilot/`), ignore files (`.kitpilotignore`), modes file (`.kitpilotmodes`), env vars (`KITPILOT_*`), IPC socket name, event names — moved to the KitPilot brand. **Existing pre-release testers with `.roo`/`.rooignore`/`.roomodes`/stored-config setups will need to migrate manually — those paths are no longer read.** Upstream attribution to Roo Code (and Cline before it) preserved in `LICENSE`, `NOTICE`, and `README.md` per Apache-2.0 terms. (Pre-released as 0.1.17 — stable users see the rename + hooks together as one upgrade from 0.1.16.)

## 0.1.17

> Released to the marketplace pre-release channel only as `v0.1.17-pre.1` (the Roo→KitPilot rename). The same version number couldn't be re-published to stable, so stable users jump straight from 0.1.16 to 0.1.18 — which includes the rename plus the new hook system.

### Changed

- Internal bookkeeping and housekeeping. No new features.

## 0.1.16

### Fixed

- **Image attach button no longer shows a "not-allowed" cursor for vision-capable models.** When a vision model was selected (e.g. Claude Sonnet 4 via Copilot), hovering the image button showed a red not-allowed cursor and the button was disabled, even though the model accepts images. The webview decided image support by looking the model's `family` up in a static registry, but the family strings Copilot reports (e.g. `claude-sonnet-4`) don't match the registry keys (e.g. `claude-4-sonnet`) — and unlisted families like `claude-3.7-sonnet` and `claude-opus-4` missed entirely. A registry miss fell back to `supportsImages: false`. The webview now derives image support from the same substring rules the backend vscode-lm provider already uses, so the button is enabled for every vision model regardless of registry coverage. The vision-detection logic is now shared (`modelSupportsVision` in `@kit-pilot/types`) so the two code paths can't drift again.

## 0.1.15

> 0.1.12, 0.1.13, and 0.1.14 were all uploaded but rejected by the VS Code Marketplace virus scanner with no specific signature reported. After escalating to vsmarketplace@microsoft.com with both manifests and a diff summary, support asked us to re-upload under a new version — 0.1.15 is that retry. Content is byte-identical to those failed builds.

### Fixed

- **Image attach button no longer appears disabled at chat startup.** The button was computing its disabled state from `!model?.supportsImages`, which evaluated to `true` while `apiConfiguration` was still loading async from the extension. Users saw a grayed-out button, tried pasting an image instead, and observed the button enable a moment later — making it look like paste was the trigger. Now only disables when the model is fully loaded AND explicitly reports no image support.
- **Image button styling cleanup.** The button had two conflicting opacity classes (`opacity-0` AND `opacity-40`) when disabled, plus a 1.75-second transition (`duration-1000` + `delay-750`) that made state changes look sluggish. Replaced with a clean two-state pattern using a standard 150ms opacity transition.

## 0.1.11

### Fixed

- **"Provider Error: API request failed" after long idle (laptop sleep) now self-recovers.** The VS Code Language Model handle was cached for the lifetime of the provider — after 1-2 hours of idle the underlying Copilot token would expire, every subsequent request would fail against the dead handle, and the only fix was reloading the window. The cached handle is now dropped automatically when a request fails so the next attempt re-acquires a fresh one via `vscode.lm.selectChatModels()`. Also proactively invalidates on `vscode.lm.onDidChangeChatModels` so the failure is often avoided entirely (e.g. when Copilot re-registers its provider after re-authenticating on wake). User cancellation is exempt — the handle is fine in that case.

## 0.1.10

> Released to the marketplace pre-release channel only as `v0.1.10-pre.1`. The same version number couldn't be re-published to stable, so stable users jump straight from 0.1.9 to 0.1.11 — which includes everything below plus the 0.1.11 fix.

### Added

- **Marketplace pre-release channel.** Tags matching `v0.1.X-pre.N` now publish to the VS Code Marketplace pre-release channel (visible only to users who opt in via the extension page's "Switch to Pre-Release Version" button). Lets us validate risky changes against real installs without polluting the stable channel.
- **Roo Code → KitPilot migration scripts** in `scripts/` (`migrate-from-roo.sh` for macOS/Linux/Git Bash; `migrate-from-roo.ps1` for Windows). Both forks share the same `globalStorage` layout, so the scripts copy missing task directories and merge the master `_index.json` (dedupes by id; KitPilot wins on conflict). Backs up KitPilot storage before any write; idempotent on re-run. Not bundled with the extension — pull the file you need from the repo and run it.

### Changed

- **Memory write tools auto-approve.** `remember_this` and `forget_this` no longer prompt per call. Both write to `~/.kitpilot/memory/` (user's own home directory) and are low-risk, so the approval friction was hurting the feature more than it was protecting anyone.
- **Memory write hardening.** Names are validated against a strict pattern (kebab/snake case only, no path traversal). Content is scanned for credential-shaped strings (OpenAI/Anthropic/GitHub/Slack/AWS/GitLab tokens, password/api_key/private_key assignments) and the write is refused with a clear error if any are found — keeps the agent from quietly persisting a leaked secret to a plaintext file under your home directory.

## 0.1.9

### Added

- **Memory write tools — agent can now save and forget memories on its own.** Completes the persistent memory feature that started in 0.1.8 (which only auto-loaded files the user wrote by hand). Two new tools:
    - `remember_this(name, type, description, content)` — saves a memory to `~/.kitpilot/memory/{name}.md` and updates the `MEMORY.md` index. Reusing a name overwrites. Types: `user` (who you are), `feedback` (rules to follow), `project` (ongoing work), `reference` (external systems).
    - `forget_this(name)` — deletes the memory file and removes its index entry. No-op success if it doesn't exist.
    - Both tools require approval per call (respects existing auto-approval settings).
- **Memory guidance in every system prompt.** The `<user_memory>` section now always emits, even when memory is empty, with explicit instructions about when to save (user shares stable facts, corrects your approach, mentions external systems) and when not to save (code patterns, in-progress state). Without this nudge, agents wouldn't proactively use the tools.

### Changed

- **`<user_memory>` block format reorganized** — memory body files are now nested under `### Entries` (was `## Entries`), and the empty state shows a placeholder instead of omitting the block entirely. This keeps the section structure consistent so the agent always knows the tools exist.

## 0.1.8

### Added

- **Persistent user memory.** KitPilot now auto-loads memory files from `~/.kitpilot/memory/` and injects them into every system prompt, so the agent retains context about you across sessions. Create a `MEMORY.md` index file plus any number of body `.md` files (e.g. `user-role.md`, `project-conventions.md`, `feedback-on-tests.md`) and the agent will see them on every turn — no more re-explaining who you are or how you like to work at the start of each task. Total memory is capped at ~50KB to protect the context window; bodies are loaded alphabetically and truncated with a notice if the cap is exceeded. The feature is opt-in: if the directory doesn't exist, nothing changes. This is the first piece of the larger "compounding context" roadmap (subagents, model routing, hooks coming later).

## 0.1.7

### Added

- **Image / vision support.** Paste a screenshot or `@`-mention an image file and KitPilot now sends the actual image bytes to Copilot via the VS Code Language Model API's `LanguageModelDataPart` — instead of replacing it with `[Image not supported]` placeholder text. Works on vision-capable Copilot models (GPT-4o, GPT-4o mini, GPT-4.1, GPT-5, Claude 3.5/3.7/Sonnet 4/Opus 4, Gemini 1.5/2.x, o1/o3/o4). Text-only models (e.g. `o3-mini`, `gpt-3.5`) continue to receive a clean placeholder.
- **Image-rejection warning.** If a vision-bearing request fails with an image-shaped error (`unsupported content type`, `vision`, etc.), a one-shot toast suggests switching to a vision-capable model. The original error still propagates so existing flows are unchanged.
- **Image token accounting.** `countTokens` now adds a per-image estimate (300/1000/2000 tokens by decoded byte size) on top of the text-token count, so context-window math stays roughly accurate when images are in the conversation. Real per-image cost is model-dependent; this is a conservative byte-size tier.

### Changed

- **Engine bump.** Minimum VS Code is now 1.107 (was 1.84). Required to access the stable `LanguageModelDataPart` API for image input.
- **Webview no longer hardcodes `supportsImages: false` for the VS Code LM provider.** The per-model `supportsImages` flag from the model registry now flows through to the UI; `gpt-4o-mini`, `o1`, and `o4-mini` registry entries corrected to `true` (all three accept image input).
- **5MB per-image cap.** Images exceeding 5MB after base64 decode become a clear placeholder (`[Image (..., XXXKB): exceeds the 5MB VS Code LM API limit and was not sent]`) instead of being sent in a request that would 4xx at the API boundary.

## 0.1.6

### Added

- **Model picker in the chat input bar.** You can now switch VS Code LM models directly from the bottom of the chat pane — no more round-trip through Settings → API Configuration → Model. Click the model name next to the mode selector and pick from the list of models VS Code exposes (Copilot GPT-4o, Claude Sonnet, etc.). Models cluster by family in the list, and the selection is saved to your current API configuration.

### Changed

- **Chat home page polished.** Replaced the cluttered tip cards with a single faint panel — "Supercharge GitHub Copilot." heading, a one-line description, and a docs link. Less noise on a fresh task.
- **The API Configuration selector has been removed from the chat input bar.** Since KitPilot only supports VS Code LM, the "configuration" concept added little — what users actually need to switch is the model. Named API configurations still exist in Settings for users who want to keep per-profile preferences like rate limits.
- **Workspace files no longer carry the Roo Code name.** KitPilot now writes its workspace files under `.kitpilot*` instead of `.roo*`. Existing `.roo*` files keep working — no manual migration needed.

## 0.1.5

### Fixed

- "Check our docs to get started" link on the welcome screen now points to the KitPilot repo (was still pointing to Roo Code's repo).
- Error boundary "report a bug" link → KitPilot issues.
- Settings → About "Report a bug" and "Security issue" links → KitPilot issues / security policy.
- ChatRow unknown-error fallback link → KitPilot issues.

The Announcement dialog's "fork of Roo Code" link intentionally still points to the Roo Code repo as upstream attribution.

## 0.1.4

### Added — agentic improvements

- **Workspace context on task start.** The first user message of every new task is now prefixed with a `<workspace_context>` block containing the top-level directory listing, `package.json` metadata, README first 50 lines, and (for git repos) the current branch, the last 5 commits, and the list of uncommitted changes. The agent stops wasting turns on basic `list_files` / `read_file` orientation.
- **Tool-failure self-reflection.** Every tool error response now carries a `reflectionRequired` field nudging the agent to think before retrying. Soft enforcement — net positive on capable models.
- **Smarter condensation prompt.** Replaced the inherited KitPilot condense template with a tighter, continuity-focused version that requires verbatim user intent, exact file paths, exact error messages, tool outcomes, decisions, and open blockers. Post-condensation hand-off is now meaningfully better.
- **System-prompt nudge toward planning.** Multi-step tasks should call `update_todo_list` first. Trivial actions are explicitly exempted — no process tax on simple edits.

### Added — opt-in agentic improvements

These are disabled by default; turn them on in VS Code Settings (search "kit-pilot").

- **`kit-pilot.deepErrorAnalysis`** (default `false`). When enabled, if the same tool fails twice in a row, KitPilot fires a focused secondary LLM call to analyze why and what to try instead. The analysis is prepended to the next turn as a `<failure_analysis>` block. Costs an extra API call per stuck episode.
- **`kit-pilot.verifyCommand`** (default empty). When set to a shell command like `pnpm run check-types` or `npm test`, the agent is instructed to run it before calling `attempt_completion` and address any errors first. Catches the class of bugs where the agent declares success but the code doesn't compile or tests fail.

### Fixed

- Lint hygiene: removed an unused `eslint-disable` directive in the disabled GenerateImageTool stub.

## 0.1.3

### Fixed

- Version indicator on the chat home screen was stuck displaying `v0.1.0` even after subsequent releases. The webview UI bundle wasn't being rebuilt between releases, so the baked-in `Package.version` constant never updated. From this release onward the GitHub Actions release workflow rebuilds the webview UI as part of every tag-triggered publish, preventing recurrence.

## 0.1.2

### Changed

- Replaced inherited KitPilot marketplace description (_"A whole dev team of AI agents in your editor"_) with KitPilot-accurate copy: _"An agentic coding assistant powered exclusively by GitHub Copilot."_ Applied across all 18 locale files.
- Cleaned marketplace keywords — dropped stale `claude`, `troo pilot`, `troopilot` tags; added `github-copilot`, `agentic`, `code-assistant`, `chat`, `kit-pilot`, `kitpilot` for better discoverability.

## 0.1.1

### Changed

- Marketplace icon now uses a transparent background instead of a white card so it sits cleanly on light and dark surfaces.

## 0.1.0

Initial release. KitPilot is a fork of [Roo Code](https://github.com/RooCodeInc/Roo-Code) v3.53.0, narrowed for use with GitHub Copilot only.

### Changed

- **Single-provider build.** Removed all non-Copilot AI provider integrations (Anthropic, OpenAI, Bedrock, Vertex, Gemini, Mistral, OpenRouter, LiteLLM, Ollama chat, LM Studio, Requesty, Unbound, Poe, xAI, Z.ai, Fireworks, Vercel AI Gateway, MiniMax, Baseten, SambaNova, DeepSeek, Moonshot, Qwen Code, OpenAI Codex, fake-ai). VS Code Language Model API is the only supported provider.
- **Lower token cost.** Reworked environment-details injection to send only what changed between turns; historical `<environment_details>` blocks in sent history are now compact placeholders. Typical conversations use roughly 3× fewer tokens vs the upstream extension for the same workflow.
- **Code indexing.** Removed cloud embedders (OpenAI, Bedrock, Gemini, Mistral, OpenRouter, Vercel AI Gateway). Local [Ollama](https://ollama.ai/) is the only supported embedder; indexing is opt-in.
- **Image generation tool.** Disabled (`generate_image` is no longer registered).
- **Dependencies.** Removed ~50 npm packages tied to deleted providers (`@anthropic-ai/vertex-sdk`, `@aws-sdk/*`, `@google/genai`, `@lmstudio/sdk`, `@mistralai/mistralai`, all `@ai-sdk/*`, etc.).

### Renamed

- Extension display name, identifier, command IDs, view containers, configuration keys, and AI persona all rebranded from KitPilot to KitPilot.
