import fs from 'node:fs'
import path from 'node:path'
import type { ChatItem, ChatSession, SessionRef, SourceAdapter, SourceContext } from '../model'

function walkJsonl(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walkJsonl(full, out)
    else if (ent.isFile() && ent.name.endsWith('.jsonl') && !ent.name.startsWith('agent-')) out.push(full)
  }
}

function parseTimestamp(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  return undefined
}

export const claudeAdapter: SourceAdapter = {
  agent: 'claude',

  list(ctx: SourceContext): SessionRef[] {
    const roots = [
      process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, 'projects') : '',
      path.join(ctx.homeDir, '.claude', 'projects')
    ].filter(Boolean)

    const files: string[] = []
    const seen = new Set<string>()
    for (const r of roots) {
      const norm = path.resolve(r).toLowerCase()
      if (seen.has(norm) || !fs.existsSync(r)) continue
      seen.add(norm)
      walkJsonl(r, files)
    }

    const refs: SessionRef[] = []
    for (const file of files) {
      let st: fs.Stats
      try {
        st = fs.statSync(file)
      } catch {
        continue
      }
      if (st.size === 0) continue
      const id = path.basename(file, '.jsonl')
      refs.push({
        agent: 'claude',
        id,
        signature: `${Math.round(st.mtimeMs)}:${st.size}`,
        updatedAt: st.mtimeMs,
        location: file
      })
    }
    return refs
  },

  load(ref: SessionRef): ChatSession | null {
    if (!fs.existsSync(ref.location)) return null
    const lines = fs.readFileSync(ref.location, 'utf8').split(/\r?\n/)

    let cwd = ref.cwd
    let model: string | undefined
    let createdAt: number | undefined
    let updatedAt = ref.updatedAt
    let firstUser = ''
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens = 0

    const items: ChatItem[] = []
    const toolById = new Map<string, Extract<ChatItem, { kind: 'tool' }>>()

    for (const line of lines) {
      if (!line.trim()) continue
      let row: Record<string, unknown>
      try {
        row = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (row.isSidechain === true) continue
      if (!cwd && typeof row.cwd === 'string' && row.cwd) cwd = row.cwd

      const ts = parseTimestamp(row.timestamp)
      if (ts !== undefined) {
        if (createdAt === undefined) createdAt = ts
        if (ts > updatedAt) updatedAt = ts
      }

      const type = row.type
      if (type !== 'user' && type !== 'assistant') continue
      const msg = row.message as Record<string, unknown> | undefined
      if (!msg) continue

      if (typeof msg.model === 'string' && msg.model) model = msg.model
      const usage = msg.usage as Record<string, unknown> | undefined
      if (usage) {
        if (typeof usage.input_tokens === 'number') inputTokens += usage.input_tokens
        if (typeof usage.output_tokens === 'number') outputTokens += usage.output_tokens
        if (typeof usage.cache_read_input_tokens === 'number') cacheReadTokens += usage.cache_read_input_tokens
      }

      const content = msg.content
      if (typeof content === 'string') {
        const text = content.trim()
        if (text && type === 'user') {
          if (!firstUser) firstUser = text
          items.push({ kind: 'user', text, at: ts })
        } else if (text && type === 'assistant') {
          items.push({ kind: 'assistant', text, at: ts })
        }
        continue
      }

      if (!Array.isArray(content)) continue

      const textParts: string[] = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          textParts.push(b.text.trim())
        } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
          items.push({ kind: 'thinking', text: b.thinking.trim(), at: ts })
        } else if (b.type === 'tool_use') {
          const name = typeof b.name === 'string' ? b.name : 'tool'
          const toolItem: Extract<ChatItem, { kind: 'tool' }> = {
            kind: 'tool',
            name,
            input: JSON.stringify(b.input ?? {}, null, 2),
            inputLang: 'json',
            at: ts
          }
          items.push(toolItem)
          if (typeof b.id === 'string' && b.id) toolById.set(b.id, toolItem)
        } else if (b.type === 'tool_result') {
          const toolId = typeof b.tool_use_id === 'string' ? b.tool_use_id : ''
          const out =
            typeof b.content === 'string'
              ? b.content
              : Array.isArray(b.content)
                ? b.content
                    .map((x) => (x && typeof x === 'object' ? String((x as Record<string, unknown>).text ?? '') : ''))
                    .filter(Boolean)
                    .join('\n')
                : ''
          const target = toolId ? toolById.get(toolId) : undefined
          if (target && out.trim()) {
            target.output = out.trim()
            if (b.is_error === true) target.error = true
          }
        }
      }

      const joined = textParts.join('\n\n')
      if (joined) {
        if (type === 'user') {
          if (!firstUser) firstUser = joined
          items.push({ kind: 'user', text: joined, at: ts })
        } else {
          items.push({ kind: 'assistant', text: joined, at: ts })
        }
      }
    }

    const firstLine = firstUser.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? ''
    const title = ref.title || (firstLine ? (firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : firstLine) : `Claude ${ref.id.slice(0, 8)}`)

    return {
      agent: 'claude',
      id: ref.id,
      title,
      cwd,
      createdAt,
      updatedAt,
      model,
      tokens:
        inputTokens + outputTokens > 0
          ? { input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens || undefined }
          : undefined,
      items
    }
  }
}
