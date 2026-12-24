# Changelog

## 0.2.0

Checked against a real AI-DLC 2.12 workflow run in Claude Code, and corrected to match what the framework actually records.

- Shows the question the AI has stopped on ("Waiting for your answer"), with its options, in the Now view, the status bar and a notification.
- Pairs each answer with the question it answers in the Decisions log, and expands letter answers ("B") into the option that was chosen.
- Counts time spent waiting for an answer as waiting on people, not as AI work.
- Shows unit checkpoints as approvals, and the stage a unit is working on as in progress.
- Jumps and redos are no longer counted as work sent back.
- New Guide tab and a getting-started walkthrough.
- Shows the result of the framework's automatic checks on each stage.
- Fixes: request text, archived-only projects, code-knowledge files shown on the wrong intent, focus lost while filtering.

## 0.1.0

First version: Now, Journey, Timeline, Decisions and Outputs views, presenter mode, sidebar, status bar, approval notifications and demo data.
