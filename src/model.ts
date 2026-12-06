// The agent-neutral shape every source adapter produces and the renderer consumes.

export type AgentId = 'antigravity' | 'codex' | 'opencode' | 'claude'

export const AGENTS: readonly AgentId[] = ['antigravity', 'codex', 'opencode', 'claude']

/** A session found on disk, cheap to list: enough to decide whether it changed. */
export interface SessionRef {
  agent: AgentId
  /** The agent's own session id (Antigravity conversation id, Codex thread id, ...). */
  id: string
  /** Changes whenever the transcript changes: mtime+size of the file, a row's update time, ... */
  signature: string
  /** Epoch ms of the last change. */
  updatedAt: number
  createdAt?: number
  /** Best title known without parsing the transcript. */
  title?: string
  /** Working directory the agent ran in, when the source records it. */
  cwd?: string
  /** Where the transcript lives (a file path, or `<db>#<id>`), shown in frontmatter. */
  location: string
}

export type ChatItem =
  | { kind: 'user'; text: string; at?: number }
  | { kind: 'assistant'; text: string; at?: number }
  | { kind: 'thinking'; text: string; at?: number }
  | {
      kind: 'tool'
      name: string
      /** Short human label (a tool summary or description), when the agent gives one. */
      label?: string
      /** Tool input, already formatted as text (JSON or a command line). */
      input: string
      /** Language hint for the input fence (`json`, `powershell`, `bash`, ...). */
      inputLang?: string
      output?: string
      error?: boolean
      at?: number
    }
  | { kind: 'system'; text: string; at?: number }

export interface ChatSession {
  agent: AgentId
  id: string
  title: string
  cwd?: string
  createdAt?: number
  updatedAt: number
  model?: string
  tokens?: { input: number; output: number; cacheRead?: number }
  items: ChatItem[]
  /** Extra files that belong to the session (Antigravity artifacts), copied next to the note. */
  attachments?: { name: string; path: string }[]
}

export interface SourceAdapter {
  agent: AgentId
  /** Lists sessions on this machine; must be cheap (stat/list only, no transcript parsing). */
  list(ctx: SourceContext): SessionRef[]
  /** Parses one session's transcript. */
  load(ref: SessionRef, ctx: SourceContext): ChatSession | null
}

export interface SourceContext {
  homeDir: string
  /** Orca's user data folder (`%APPDATA%/orca` on Windows). */
  orcaDir: string
  log(message: string): void
}
