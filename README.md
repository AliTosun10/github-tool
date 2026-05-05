# ght — Git Worktree & Branch Manager

Interactive CLI tool to clean up stale branches and worktrees, with fuzzy search, PR status checks, and color-coded merge info.

## Install

```bash
# from GitHub
npm install -g github:<user>/<repo>

# or clone and link
git clone https://github.com/<user>/<repo>.git
cd <repo>
npm link
```

Requires **Node >= 18** and **Git**.

## Usage

```bash
ght              # interactive menu
ght --ci         # non-interactive: auto-delete merged branches
ght --ci --force # also delete unmerged branches
ght --dry-run    # preview only, no changes
ght --json       # JSON output (with --ci)
ght --workspace  # run on all git repos in subdirectories
ght --pattern feature/  # filter branches
ght --stale-days 60     # override stale threshold
ght --no-prune          # skip git fetch --prune
```

## Interactive menu

```
What do you want to do?
  Clean Branches     — checkbox select, with merge/PR/stale info per branch
  Clean Worktrees    — checkbox select, shows branch + HEAD per worktree
  List Branches      — color-coded groups: merged / unmerged / protected
  List Worktrees     — path, branch, HEAD hash
  Search & Delete    — fuzzy type-to-search, single branch delete
```

## Config

Create `github-tool.config.json` in your repo root:

```json
{
  "protectedBranches": ["main", "develop"],
  "defaultMergeTarget": "develop",
  "staleDays": 90,
  "autoFetch": true,
  "autoPrune": true,
  "confirmForceDelete": true,
  "showPRStatus": true,
  "allowRemoteDelete": false
}
```

## Shell aliases

Run `install.sh` (macOS/Linux) or `install.ps1` (Windows) to add:

| Alias | Command |
|-------|---------|
| `ghtw` | `ght` |
| `ghtw-clean` | `ght --ci` |
| `ghtw-list` | `ght` |

## GitHub PR status

Set `GITHUB_TOKEN` (or `GH_TOKEN`) environment variable to see open PR numbers next to branches. Without it, PR checks are skipped.
