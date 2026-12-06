# Obsidian Chat Export for Orca

Automatically export your Orca and coding agent conversations (**Antigravity**, **Codex**, **OpenCode**, and **Claude Code**) into clean, structured Markdown notes inside your **Obsidian** vault.

## Features

- **Multi-agent support**: Reads local transcripts from Antigravity (`.jsonl`), Codex (`.jsonl` & `.jsonl.zst`), OpenCode (`opencode.db`), and Claude Code (`.jsonl`).
- **Project-aware organization**: Enriches sessions with Orca project, workspace, and branch metadata (`AI Chats/<Project>/<YYYY-MM-DD> <Title> (<id>).md`), or groups by agent / flat folder.
- **Detail presets (volume control)**: Choose between **Digest** (~15%, summary card + final answers), **Clean** (~40%, dialogue only), **Standard** (~70%, collapsed thinking & tools), **Full** (100%, expanded logs), or **Custom** — globally or per-chat override from the sidebar.
- **Obsidian-native Markdown**:
  - YAML frontmatter (`source`, `agent`, `session_id`, `project`, `workspace`, `branch`, `model`, `created`, `updated`, `messages`, `tokens`, `tags`).
  - Collapsed Obsidian callouts (`> [!abstract]- Thinking` and `> [!example]- Tool: ...`) with safe nested code fences.
  - Copies session artifacts next to the note and links them with `[[wikilinks]]`.
- **Idempotent & safe updates**:
  - Skips unchanged sessions (`signature` + SHA-256 content hash).
  - Updates existing notes in place without creating duplicates, preserving any personal notes written below `%% orca-export:end %%`.
  - Atomic writes (`.tmp` + rename) safe for Obsidian Sync, Google Drive, and iCloud.
- **Secret redaction**: Masks common API keys, bearer tokens, GitHub PATs, and private keys before writing to disk (enabled by default).
- **Auto-export & sidebar panel**: Exports automatically when an agent finishes a turn (`agent.status.changed`), or manually from the **Obsidian Export** sidebar panel, status bar item, and command palette.
- **Built-in folder picker**: Auto-detects registered Obsidian vaults from `obsidian.json` or lets you browse for any folder directly from the sidebar panel.

## Privacy & Permissions

Everything runs **100% locally** on your machine. This plugin makes **zero network requests**.

Because Orca's Host API (`agent.listSessions`) intentionally omits raw conversation text and transcript paths, this plugin uses the `trusted-worker` execution profile to read local agent transcript files in your home directory and write `.md` files into your chosen Obsidian vault folder.

## Commands

- `Obsidian: Export All Changed Chats`
- `Obsidian: Export Current Workspace Chats`

## License

MIT
