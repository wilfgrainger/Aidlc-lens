# AI-DLC Lens

A live, strictly read-only window onto an [AI-DLC](https://github.com/awslabs/aidlc-workflows) workflow, inside VS Code.

AI-DLC runs in your AI chat. Lens sits beside it and answers five questions at a glance:

- **What is happening now?** The current stage, in plain English, and which agent is working.
- **What needs me?** Approvals that are waiting (and for how long), what the AI reviewer still doubts, the questions the AI is asking, and work that was sent back.
- **What has been written?** Every output, with the one to read first marked.
- **What does it look like?** The diagrams the AI has drawn, big enough for a room, and what has changed in them.
- **What did we decide?** Every answer, choice, approval and rejection, in order, with a search across everything.

![AI-DLC Lens in VS Code](docs/in-vscode.png)

![A target architecture diagram, with what changed since the last review highlighted](docs/diagrams.png)

*The first picture is a real AI-DLC run, defining the target architecture for a sample app. The others use the built-in demo data.*

Lens is an independent project. It is not made or endorsed by AWS.

## Install

Download the `.vsix` from [Releases](https://github.com/wilfgrainger/Aidlc-lens/releases). If nothing is listed there yet, build it yourself (see below). Then in VS Code run **Extensions: Install from VSIX…** from the Command Palette.

Needs VS Code 1.85 or later.

## Using it

1. Open a project that has AI-DLC set up (`aidlc config --harness claude`).
2. Click the magnifying-glass icon in the activity bar.
3. Start or resume a workflow in your AI chat with `/aidlc`. Lens updates by itself.

No AI-DLC project to hand? Run **AI-DLC Lens: Show Demo Data** from the Command Palette.

## What you get

| Where | What it shows |
|---|---|
| **Sidebar: Now** | Progress, the current stage, and what needs you |
| **Sidebar: Stages / Outputs / Intents / Setup** | Native lists. Click any file to open it |
| **Status bar** | The current stage. Turns amber when an approval is waiting; click to open the output |
| **Dashboard: Now** | The big picture on one screen |
| **Dashboard: Diagrams** | Every diagram the AI has written, drawn. Zoom, trace what connects to what, and compare with the version last reviewed |
| **Dashboard: Journey** | Every stage in every phase. Click a stage for its outputs, timings and history |
| **Dashboard: Timeline** | Time the AI spent working against time spent waiting on people, on a clock axis, with the longest wait. Below it, tokens used by stage and agent, and AI-DLC's cost estimate |
| **Dashboard: Decisions** | The decision log. **Copy as Markdown** puts it on your clipboard for meeting notes |
| **Dashboard: Outputs** | Every document, searchable, with a preview beside the list and diagrams drawn in it |
| **Search** (press **/**) | Finds text in every document, decision and stage, and takes you to the line |
| **Dashboard: Guide** | AI-DLC explained in plain English, for people new to it |
| **Presenter mode** | One full screen for the room: what is happening, the question and its options, the reviewer's open points, how long it has been waiting, and the architecture. **←** and **→** step through a batch of questions. **D** enlarges the diagram |

| Journey | Timeline |
|---|---|
| ![Journey](docs/journey.png) | ![Timeline](docs/timeline.png) |

| Decisions | Presenter mode |
|---|---|
| ![Decisions](docs/decisions.png) | ![Presenter mode](docs/presenter.png) |

A notification appears when a stage starts waiting for approval. Turn it off with `aidlcLens.notifyOnApproval`.

## Diagrams

AI-DLC writes its architecture and design diagrams as Mermaid text inside Markdown. Lens draws them.

- Click a diagram to fill the screen. Drag to pan, scroll or pinch to zoom, and click a box to trace its connections.
- When a diagram changes after a stage has stopped for review, **Before / Now** shows what was added and removed. This lasts for a day, and survives closing VS Code. It is kept in VS Code's own storage, not in your project.
- If a diagram has a small punctuation slip, Lens tidies it on screen so it can be drawn, and says so. The file is not changed. If it cannot be drawn, you see why, and the source.
- Diagrams are drawn on your computer by the bundled [Mermaid](https://mermaid.js.org) library. Lens makes no network requests. Licences are in `dist/THIRD-PARTY-NOTICES.txt` inside the extension.

## Read-only, and what that means

Lens only reads the files AI-DLC keeps under `aidlc/`. It never creates, edits or deletes anything in your workspace, and it never runs the framework for you. You approve, reject and switch intents in the AI chat, as usual.

- Viewing another intent in Lens does not change which intent the framework is working on.
- The one thing Lens can start is **Run Health Check in Terminal**, which asks first and then types `aidlc doctor` into a terminal. The framework may add a line to its own audit log when it runs.
- An automated test opens a project in real VS Code, uses every feature, and checks that no file changed.

## Good to know

- Lens reads the `aidlc/spaces/…` records that AI-DLC 2.x writes. It does not read an `aidlc-docs/` folder.
- Timings and the decision log come from the audit trail (`aidlc/spaces/<space>/intents/<intent>/audit/`).
- Time does not count as AI work once the AI's session has ended, or when nothing has been recorded for more than 30 minutes. Lens says "The AI has stopped" or "No sign of activity" instead, and shows how much time it left out. An approval left overnight still counts as waiting on people.
- Token use comes from the ledger AI-DLC keeps when it runs under Claude Code. Other harnesses don't write one. Costs are AI-DLC's own estimates at list prices, and no cost is shown for a model it has no price for.
- The stage list is read from the project's own `stage-graph.json`, so plugins and custom plans show correctly. If that file is missing, Lens falls back to a built-in list for AI-DLC 2.12.
- Works with any AI-DLC harness that keeps the standard `aidlc/` records (Claude Code, Kiro, Codex, Cursor, Copilot, opencode). Tested against a real AI-DLC 2.12 workflow in Claude Code; the other harnesses share the same record format but have not been tried.
- The plain-English stage descriptions are Lens's own summaries, written for people new to AI-DLC.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `aidlcLens.notifyOnApproval` | `true` | Notify when a stage starts waiting for approval |
| `aidlcLens.openMarkdownAs` | `preview` | Open Markdown outputs as a preview or in the editor |
| `aidlcLens.showStatusBar` | `true` | Show the current stage in the status bar |

## Building from source

```bash
npm install
npm test            # unit tests
npm run test:e2e    # runs inside a real VS Code (downloads it the first time)
npm run package     # writes aidlc-lens-<version>.vsix
```
