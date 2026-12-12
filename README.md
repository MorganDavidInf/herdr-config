# herdr-config

My Herdr app config: layout, keys, settings, themes, personal mods, the `git pretty-diff` command and its Claude skill.

## New laptop

1. Install Herdr, Zed (with its `zed` CLI) and `jq` (`brew install jq`).
2. Quit Herdr, then put this repo at `~/.config/herdr-app`:
   - Never started Herdr: `git clone git@github.com:MorganDavidInf/herdr-config.git ~/.config/herdr-app`
   - Herdr already made the folder: `cd ~/.config/herdr-app && git init && git remote add origin git@github.com:MorganDavidInf/herdr-config.git && git fetch && git checkout -f main`
3. `~/.config/herdr-app/install.sh` links `git pretty-diff` into `~/.local/bin` and the skill into `~/.claude/skills`.
4. Start Herdr. It writes its own files (shipped mods, `AGENTS.md`, state) beside these; `.gitignore` keeps them out.
