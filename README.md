# herdr-config

My [Herdr](https://herdr.dev) app config. Clone it into `~/.config/herdr-app` on a new Mac to get the same window.

| Path | What it is |
|---|---|
| `layouts/main-custom.json` | the window layout: sidebar, tabs, side panel with **File** and **Changes** |
| `keys.json`, `settings.json` | key bindings (cmd-r toggles the side panel, cmd-n opens Claude Code), zoom and sounds |
| `themes/` | Herdr's two themes as installed; kept for completeness, not used by the layout |
| `mods/` | my mods: `pretty-diff` (the Changes diff view), `markdown-viewer` (the File view), `zed-opener` (cmd-click opens text files in Zed), `panel-resize` (cmd-alt-= / cmd-alt-- resize the side panel), `tabs-custom`, `pane-custom`, `spaces-custom`, `github-dashboard`, `github-notifications` and a few menu clones |
| `bin/git-pretty-diff` | `git pretty-diff`: shows a commit, branch, refs or two files in the Changes panel |
| `skills/pretty-diff/` | Claude Code skill that tells agents to use `git pretty-diff` |
| `install.sh` | links `bin/` and `skills/` into place |

Everything else in `~/.config/herdr-app` is written by Herdr (shipped mods, `AGENTS.md`, `*.d.ts`, window and tab state) and kept out by `.gitignore`.

## Install on a new Mac

Built on Herdr 0.1.21, on an Apple Silicon Mac (Herdr's macOS releases need one). Run the commands in Terminal.

### 1. Install the tools

Homebrew first, if the Mac doesn't have it: run the install command from [brew.sh](https://brew.sh), then the `eval "$(/opt/homebrew/bin/brew shellenv)"` line it prints (it also installs Apple's command line tools, which include `git`). Then:

```sh
brew install jq gh
```

- **Herdr**: download it from [herdr.dev](https://herdr.dev), drag it into `/Applications`, open it from there once, then quit it (cmd-q). Opened from `/Applications`, it links its commands `herdr-app`, `hc` and `herdr-core` into `~/.local/bin`; opened straight from the disk image or Downloads, it doesn't.
- **Zed**: install it from [zed.dev](https://zed.dev), then in Zed run `cli: install` from the command palette (cmd-shift-p) so the `zed` command exists. Both Open in Zed buttons use it.
- **Claude Code**: see [claude.com/claude-code](https://claude.com/claude-code). Needed for cmd-n and the tab bar's `+` (both open Claude Code in a new tab) and for the skill.

Put `~/.local/bin` on your `PATH` if it isn't already (`git pretty-diff` and `herdr-app` live there):

```sh
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
```

Log `gh` in: the GitHub mods read your PRs and notifications through it, and it lets you push changes back:

```sh
gh auth login        # GitHub.com → HTTPS → your account
gh auth setup-git    # lets plain `git` push to github.com with that login
```

Check:

```sh
command -v herdr-app hc zed jq gh claude   # six paths, no blanks
```

### 2. Put the repo at `~/.config/herdr-app`

Quit Herdr first (cmd-q). Your terminals keep running in the background and come back when Herdr reopens.

Herdr created `~/.config/herdr-app` when you opened it in step 1. Turn it into this repo; repo files replace Herdr's defaults, and Herdr's own files stay:

```sh
cd ~/.config/herdr-app
git init -b main
git remote add origin https://github.com/MorganDavidInf/herdr-config.git
git fetch origin
git checkout -f -B main --track origin/main
```

If you skipped opening Herdr and the folder doesn't exist, clone instead (then open Herdr from `/Applications` before step 4):

```sh
git clone https://github.com/MorganDavidInf/herdr-config.git ~/.config/herdr-app
```

### 3. Link the command and the skill

```sh
~/.config/herdr-app/install.sh
```

It links `~/.local/bin/git-pretty-diff` and `~/.claude/skills/pretty-diff` to this repo, so a `git pull` updates them. It prints `missing on PATH: …` for any tool from step 1 that's still missing.

### 4. Start Herdr on the custom layout

Open Herdr. Which layout is active isn't versioned (Herdr keeps it with its window state), so switch once:

```sh
herdr-app do layout.switch --name main-custom
```

### 5. Check it works

- `herdr-app status` shows `"layout": "main-custom"` and `"errors": []`.
- The top right of the tab bar shows **File** and **Changes**; cmd-r opens and closes the side panel.
- In a terminal inside a git repo, `git pretty-diff commit` shows the last commit in the Changes panel.
- Cmd-clicking a `.md` path in a terminal opens it in the File view.
- `git -C ~/.config/herdr-app status` is clean.

If Herdr is newer than 0.1.21 and something looks off (a missing icon, an error in `herdr-app status`): the custom mods use icons and mods that ship with Herdr (`mods/files/file.svg`, `mods/changes/changes.svg`, `mods/pane/close.svg`, `mods/workspace-chrome/`, the `agents`, `workspace-status` and `picker` mods). `herdr-app check mods/<name>` names what's missing.

## Claude Code

The skill lists `git pretty-diff` for agents. The command talks to the Herdr window over the local socket `~/.config/herdr-app/herdr-app.sock` and writes its request to `~/.local/state/git-pretty-diff/`; Claude Code's sandbox blocks both, so agents ask to run it outside the sandbox each time. To stop the prompts, allow that socket and writes to that folder in Claude Code's sandbox settings (`/sandbox`).

Outside Herdr, the command still works while Herdr is open (the diff shows in Herdr's window). With Herdr closed it exits with `Herdr isn't running`.

## Day to day

- **Changing things**: edit files here; Herdr reloads them live. `herdr-app check mods/<name>` validates a mod, and `herdr-app status` lists errors.
- **Saving**: `git -C ~/.config/herdr-app add -A && git -C ~/.config/herdr-app commit -m "…" && git -C ~/.config/herdr-app push`.
- **Another Mac**: `git -C ~/.config/herdr-app pull`.
- **Broken layout**: ctrl-alt-shift-escape always resets to Herdr's default layout; switch back with step 4.
- **Not versioned**: spaces, tabs and other window state, including the side panel's and sidebar's dragged sizes (`layouts/.state/`; a new Mac starts from the sizes in `layouts/main-custom.json`); Herdr's shipped mods and layouts (Herdr installs and updates those itself).
