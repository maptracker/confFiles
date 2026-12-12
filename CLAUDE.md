# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with
code in this repository.

Project role, directory overview, and coding directives (open-source tooling
only, Ubuntu-repo availability, documentation standards: Google Shell Style
Guide for bash, JSDoc for JS, Google docstrings for Python) live in
[AGENTS.md](AGENTS.md). Read it first; follow
[docs/conventions.md](docs/conventions.md) as well. Neither is repeated here.

## Commands

There is no build or test suite. Tooling in use:

```bash
# Initialize the submodule
# (required: linkConfFiles.sh sources generalUtilities/_util_functions.sh)
git submodule update --init

# Link symlinks/ into $HOME. Pass any non-empty arg to force;
# existing targets are moved to <file>-BKUP
./linkConfFiles.sh
./linkConfFiles.sh 1

# Lint / format a user script
# (jshint is system-installed; .jshintrc sets esversion 6)
cd UserScript && jshint Reddit.user.js
cd UserScript && npx prettier --check Reddit.user.js

# Regenerate the Reddit subreddit blacklist CSS
# after editing UserCSS/MaskedSubreddits.txt
UserCSS/buildRedditCSS.sh
```

## Architecture notes

### symlinks/ → $HOME (linkConfFiles.sh)

- `symlinks/` mirrors `$HOME`; each file is symlinked to the same relative path
  under `$HOME`, creating intermediate dirs as needed.
- Skipped: editor backups (`~`, `#` prefix/suffix) and anything matching
  `readme` (case-insensitive).
- A subdirectory containing a `.asDir` file is linked as a whole directory
  instead of being recursed into.
- A `${TARGET}-NoLink` file at the destination blocks linking even with force
  on (checked before any backup is made).
- Before linking, the script also creates `stndProfile` → the detected Firefox
  profile (via `systemSetup/findFirefoxProfile.sh`) and normalizes the Tor
  Browser `profile.default` path. Files under
  `symlinks/.mozilla/.../stndProfile/` depend on that link.

### UserScript/ and UserCSS/

- Prefer a Stylus user style over a user script for layout changes or hiding
  elements; reach for JS only when a CSS selector can't reliably target the
  element (see [UserScript/README.md](UserScript/README.md)). A site with a
  user script almost always has a matching user style.
- Each file is self-contained and installed manually into ViolentMonkey
  (`*.user.js`) or Stylus (`*.user.css`). There is no bundling, no module
  system, and nothing is shared between scripts. Helpers like `logX` are
  duplicated per file.
- Metadata headers (`// ==UserScript==` and `/* ==UserStyle== */`) control
  installation and updates. **Bump `@version` whenever you change a script or
  style** so the extension picks up the update.
- `UserCSS/Reddit.user.css` is partly generated: everything between the
  `/* SUBREDDIT START */` and `/* SUBREDDIT END */` markers is rebuilt from
  `MaskedSubreddits.txt` by `buildRedditCSS.sh`, which also auto-increments
  `@version`. Do not hand-edit that region; edit the `.txt` file and rerun the
  script.
- `UserScript/node_modules/` exists only for prettier; it is not a runtime
  dependency.

### Legacy

- `gm_scripts/`, `stylish/`, `KDE/`, and much of `systemSetup/` are legacy (see
  AGENTS.md). Don't modernize them unless asked.
