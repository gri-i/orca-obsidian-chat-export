import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import type { ChatItem, ChatSession, SessionRef, SourceAdapter, SourceContext } from '../model'

function walkSessionFiles(dir: string, out: string[]): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      walkSessionFiles(full, out)
    } else if (ent.isFile() && (ent.name.endsWith('.jsonl') || ent.name.endsWith('.jsonl.zst'))) {
      out.push(full)
    }
  }
}

function readCodexLines(filePath: string): string[] {
  const raw = fs.readFileSync(filePath)
  const text = filePath.endsWith('.zst')
    ? zlib.zstdDecompressSync(raw).toString('utf8')
    : raw.toString('utf8')
  return text.split(/\r?\n/)
}

function parseTimestamp(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  return undefined
}

function extractCodexMessageText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const p = part as Record<string, unknown>
    if (typeof p.text === 'string' && p.text.trim()) {
      parts.push(p.text)
    }
  }
  return parts.join('\n\n')
}

function isAmbientUserPreamble(text: string): boolean {
  const t = text.trim()
  return (
    t.startsWith('<environment_context>') ||
    t.startsWith('<permissions instructions>') ||
    t.startsWith('<INSTRUCTIONS>') ||
    t.startsWith('<app-context>') ||
    t.startsWith('<collaboration_mode>')
  )
}

function extractIdFromFileName(filePath: string): string {
  const base = path.basename(filePath).replace(/\.jsonl(?:\.zst)?$/, '')
  const m = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
  return m ? m[1] : base
}

function formatToolOutput(output: unknown): string {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return JSON.stringify(output ?? '')
  const parts: string[] = []
  for (const item of output) {
    if (typeof item === 'string') parts.push(item)
    else if (item && typeof item === 'object') {
      const t = (item as Record<string, unknown>).text
      if (typeof t === 'string') parts.push(t)
    }
  }
  return parts.join('\n')
}

export const codexAdapter: SourceAdapter = {
  agent: 'codex',

  list(ctx: SourceContext): SessionRef[] {
    const roots = [
      process.env.CODEX_HOME ? path.join(process.env.CODEX_HOME, 'sessions') : '',
      path.join(ctx.homeDir, '.codex', 'sessions')
    ].filter(Boolean)

    const files: string[] = []
    const seenRoots = new Set<string>()
    for (const r of roots) {
      const norm = path.resolve(r).toLowerCase()
      if (seenRoots.has(norm) || !fs.existsSync(r)) continue
      seenRoots.add(norm)
      walkSessionFiles(r, files)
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
      refs.push({
        agent: 'codex',
        id: extractIdFromFileName(file),
        signature: `${Math.round(st.mtimeMs)}:${st.size}`,
        updatedAt: st.mtimeMs,
        location: file
      })
    }
    return refs
  },

  load(ref: SessionRef): ChatSession | null {
    if (!fs.existsSync(ref.location)) return null
    const lines = readCodexLines(ref.location)

    let id = ref.id
    let cwd = ref.cwd
    let model: string | undefined
    let createdAt: number | undefined
    let updatedAt = ref.updatedAt
    let firstUserText = ''
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens = 0

    const items: ChatItem[] = []
    const toolByCallId = new Map<string, Extract<ChatItem, { kind: 'tool' }>>()

    for (const line of lines) {
      if (!line.trim()) continue
      let row: Record<string, unknown>
      try {
        row = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }

      const ts = parseTimestamp(row.timestamp)
      if (ts !== undefined) {
        if (createdAt === undefined) createdAt = ts
        if (ts > updatedAt) updatedAt = ts
      }

      const rowType = row.type
      const payload = (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<
        string,
        unknown
      >

      if (rowType === 'session_meta') {
        if (typeof payload.id === 'string' && payload.id) id = payload.id
        else if (typeof payload.session_id === 'string' && payload.session_id) id = payload.session_id
        if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd
        continue
      }

      if (rowType === 'turn_context') {
        if (!cwd && typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd
        if (typeof payload.model === 'string' && payload.model) model = payload.model
        continue
      }

      if (rowType === 'event_msg') {
        if (payload.type === 'thread_settings_applied') {
          const tsObj = payload.thread_settings as Record<string, unknown> | undefined
          if (typeof tsObj?.model === 'string' && tsObj.model) model = tsObj.model
        } else if (payload.type === 'token_count') {
          const info = payload.info as Record<string, unknown> | undefined
          const total = info?.total_token_usage as Record<string, unknown> | undefined
          if (total) {
            if (typeof total.input_tokens === 'number') inputTokens = total.input_tokens
            if (typeof total.output_tokens === 'number') outputTokens = total.output_tokens
            if (typeof total.cached_input_tokens === 'number') cacheReadTokens = total.cached_input_tokens
          }
        }
        continue
      }

      if (rowType !== 'response_item') continue

      const pType = payload.type
      if (pType === 'message') {
        const role = payload.role
        if (role !== 'user' && role !== 'assistant') continue
        const text = extractCodexMessageText(payload.content).trim()
        if (!text) continue
        if (role === 'user') {
          if (isAmbientUserPreamble(text)) continue
          if (!firstUserText) firstUserText = text
          items.push({ kind: 'user', text, at: ts })
        } else {
          items.push({ kind: 'assistant', text, at: ts })
        }
        continue
      }

      if (pType === 'reasoning') {
        const summary = Array.isArray(payload.summary)
          ? payload.summary
              .map((s) => (s && typeof s === 'object' ? (s as Record<string, unknown>).text : ''))
              .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
              .join('\n')
          : ''
        const text = summary || (typeof payload.text === 'string' ? payload.text.trim() : '')
        if (text) items.push({ kind: 'thinking', text, at: ts })
        continue
      }

      if (pType === 'custom_tool_call' || pType === 'function_call') {
        const name = typeof payload.name === 'string' ? payload.name : 'tool'
        const rawIn = payload.input ?? payload.arguments ?? ''
        const input = typeof rawIn === 'string' ? rawIn : JSON.stringify(rawIn, null, 2)
        const toolItem: Extract<ChatItem, { kind: 'tool' }> = {
          kind: 'tool',
          name,
          input,
          inputLang: name === 'exec' ? 'javascript' : 'json',
          at: ts
        }
        items.push(toolItem)
        if (typeof payload.call_id === 'string' && payload.call_id) {
          toolByCallId.set(payload.call_id, toolItem)
        }
        continue
      }

      if (pType === 'custom_tool_call_output' || pType === 'function_call_output') {
        const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
        const outText = formatToolOutput(payload.output).trim()
        if (!outText) continue
        const target = callId ? toolByCallId.get(callId) : undefined
        if (target) {
          target.output = outText
        } else if (payload.name !== 'browser_tabs') {
          items.push({ kind: 'tool', name: 'tool_output', input: '', output: outText, at: ts })
        }
      }
    }

    const firstLine = firstUserText.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? ''
    const title = ref.title || (firstLine ? (firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : firstLine) : `Codex ${id.slice(0, 8)}`)

    return {
      agent: 'codex',
      id,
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
