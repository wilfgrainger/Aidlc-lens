# Changelog

## 0.6.0

Checked against a second real AI-DLC workflow, taken through the design stages to an agreed target architecture, and corrected to match.

- **One question at a time.** When the AI asks a batch, presenter mode steps through them with the arrow keys, showing who each is for and its numbered choices. Before this, a batch showed only as "Q1-Q11".
- **The reviewer's doubts, at the moment you approve.** Now and presenter mode list the points the AI reviewer left open, worst first.
- **Decisions read like minutes.** Each answer in a batch is logged on its own, in words.
- The document a question points to, such as the comparison of options, is offered to read instead of being filed under supporting files.
- Outputs opens the architecture or overview document first, not simply the first in the list.
- Tailored plans show their own name rather than the ready-made plan they started from.
- The picture on Now is larger, and long requests no longer push everything down.

## 0.5.0

- **Honest time.** Lens no longer counts idle time as AI work. When the AI's session has ended, or nothing has been recorded for 30 minutes, it says so on every screen and leaves that time out. Before this, a project left untouched for 40 days showed "AI working 40d".
- A long step is not mistaken for a stopped one: Lens also reads the heartbeat AI-DLC's hooks leave.
- **Search everything.** Press **/** to search every document, decision and stage, then jump to the line.
- **Tokens and cost** by stage and by agent, where AI-DLC records them (Claude Code).
- **Before / Now** on diagrams survives closing or reloading VS Code, for a day.
- An approval left overnight no longer squashes the rest of the timeline.

## 0.4.0

- **Diagrams.** A new tab draws every Mermaid diagram the workflow has written. They also appear in the document preview, on the Now view and on the presenter screen.
- A full-screen viewer with pan, zoom, connection tracing, and a **Before / Now** comparison of what changed since the last review.
- **Journey** marks where you are. **Timeline** has a clock axis and names the longest wait. **Decisions** are grouped by stage and list the options that were not chosen.
- **Presenter mode** fits one screen at common sizes, including a 1280-wide projector.
- Better text contrast in light themes, more room for the sidebar's Now view, and clearer "parked" and "waiting for your answer" labels.

## 0.3.0

- **Now** leads with one thing: what is happening, a button to read the document that needs approval, and a live clock. Anything else outstanding is listed once, beside it.
- **Presenter mode** is its own full-screen layout, with the question and its options large enough for a room. Press Esc to leave.
- **Outputs** shows a preview beside a compact list, with finished stages closed until you open them.
- One bar for AI time against waiting time replaces the row of six tiles.
- The sidebar has the same "Read" button, and keyboard focus is kept when the page updates.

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
