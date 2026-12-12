---
name: pretty-diff
description: Show the user a diff in Herdr's Changes panel. Use when they ask to see changes or a diff — uncommitted work, a commit, a branch, two refs or two files. Not for reviewing code yourself.
---

Run from inside the repo, with the sandbox disabled (it talks to the Herdr window):

| Show | Command |
|---|---|
| uncommitted changes | `git pretty-diff` |
| a commit | `git pretty-diff commit [<sha>]` |
| a branch's changes | `git pretty-diff branch [<branch>] [--base <ref>]` (base: `origin/main`; stacked: parent branch) |
| two refs as they are | `git pretty-diff compare <a> <b>` |
| two files | `git pretty-diff files <old> <new>` |

Changes you already committed this session: `commit <sha>`, or `compare <before-sha> HEAD` for several. `--split` opens a wider separate pane; use it only if asked.

Reply with one line saying what's shown.
