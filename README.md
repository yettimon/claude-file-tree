# file-tree: project tree above the Claude Code message box

A Claude Code mod that shows your project's files in a band just above the message box, with git changes highlighted, so you can find, preview and copy a file without leaving the chat. Works in the Claude desktop app (Code tab) and in the terminal.

![Tree view](docs/screenshots/tree.png)

## Features

- **Tree view** of the project folder, folders first. Click a folder to open or close it.
- **Change colors** from `git status`: green added (or untracked), amber modified, red deleted (struck through), blue renamed. Folders holding changes get a colored dot.
- **Filters**: All files, Changed, Modified, Added, Deleted, Renamed, each with a count.
- **List view**: only the changed files, by name. Files that share a name show their folder.
- **Copy buttons** on every file row: `⧉` copies the file's contents, `//..` copies its path from the project root.
- **Preview**: click a file name to read it in the band, with Copy and Copy path.
- **Minimize** to a single summary line (`▸ project • 5 modified • 1 added`). `/files` toggles it.
- Without git, it highlights the files Claude wrote or edited this session.

![List view](docs/screenshots/list.png)

![Minimized](docs/screenshots/minimized.png)

## Install

This repository is a plugin marketplace. In a terminal session of Claude Code:

```
/plugin install file-tree --marketplace yettimon/claude-file-tree
```

Answer `y` to add the marketplace, then pick the user scope. From a shell instead:

```bash
claude plugin install file-tree --marketplace yettimon/claude-file-tree
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `yettimon/claude-file-tree`, then Add plugin. A mod installed from a terminal at the user scope also loads in the desktop app's Code tab.

The repository is private: installing needs read access on GitHub and a git credential for github.com on your machine (an SSH key, or `gh auth login` then `gh auth setup-git`).

### Run from a local folder instead

Clone the repository and point Claude Code at it in `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "~/path/to/claude-file-tree"
  }
}
```

New sessions then load the mod from that folder, and saving a file in it reloads the mod.

## Usage

| Do | How |
| --- | --- |
| Open or close a folder | Click it |
| Preview a file | Click its name; `← Files` goes back |
| Copy contents / path | `⧉` / `//..` at the right of the row |
| Show only changes | Pick a filter, or switch to List |
| Fold the band | Click the project name or Minimize, or run `/files` |

## Limits

- The band's width follows the chat; mods can't change it.
- The band grows with its content up to about half the window; past that the app scrolls it.
- The desktop app draws its own rounded hover highlight around clickable items.
