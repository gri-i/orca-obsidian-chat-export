import fs from 'node:fs'
import path from 'node:path'
import type { ChatItem, ChatSession, SessionRef, SourceAdapter, SourceContext } from '../model'

function collectBrainDirs(ctx: SourceContext): string[] {
  const candidates = [
    path.join(ctx.homeDir, '.gemini', 'antigravity-cli', 'brain'),
    path.join(ctx.homeDir, '.gemini', 'antigravity', 'brain'),
    path.join(ctx.orcaDir, 'antigravity-chat', 'antigravity-cli', 'brain'),
    path.join(ctx.orcaDir, 'antigravity-chat', 'antigravity-acp', 'brain')
  ]
  const accs = path.join(ctx.orcaDir, 'antigravity-accounts')
  if (fs.existsSync(accs)) {
    try {
      for (const ent of fs.readdirSync(accs, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        candidates.push(
          path.join(accs, ent.name, 'brain'),
          path.join(accs, ent.name, 'antigravity-cli', 'brain'),
          path.join(accs, ent.name, 'antigravity-acp', 'brain')
        )
      }
    } catch {
      // ignore
    }
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const dir of candidates) {
    const norm = path.resolve(dir).toLowerCase()
    if (seen.has(norm)) continue
    seen.add(norm)
    if (fs.existsSync(dir)) out.push(dir)
  }
  return out
}

function findTranscriptFile(sessionDir: string): string | null {
  const logs = path.join(sessionDir, '.system_generated', 'logs')
  const full = path.join(logs, 'transcript_full.jsonl')
  if (fs.existsSync(full)) return full
  const compact = path.join(logs, 'transcript.jsonl')
  if (fs.existsSync(compact)) return compact
  return null
}

function parseTimestamp(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  return undefined
}

export function extractUserRequestText(raw: string): string {
  const blocks: string[] = []
  const re = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    const body = m[1].trim()
    if (body) blocks.push(body)
  }
  if (blocks.length > 0) return blocks.join('\n\n')
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim()
}

function formatToolCall(name: string, args: unknown): { label?: string; input: string; inputLang?: string } {
  if (!args || typeof args !== 'object') {
    return { input: typeof args === 'string' ? args : JSON.stringify(args ?? {}, null, 2), inputLang: 'json' }
  }
  const a = args as Record<string, unknown>
  if (name === 'run_command' && typeof a.CommandLine === 'string') {
    return {
      label: typeof a.toolSummary === 'string' ? a.toolSummary : undefined,
      input: a.CommandLine,
      inputLang: 'powershell'
    }
  }
  if ((name === 'read_file' || name === 'write_file' || name === 'edit_file') && typeof a.Path === 'string') {
    const range =
      typeof a.StartLine === 'number' || typeof a.EndLine === 'number'
        ? ` (L${a.StartLine ?? 1}-${a.EndLine ?? 'end'})`
        : ''
    return { label: `${a.Path}${range}`, input: JSON.stringify(a, null, 2), inputLang: 'json' }
  }
  if (name === 'search_web' && typeof a.query === 'string') {
    return { label: a.query, input: JSON.stringify(a, null, 2), inputLang: 'json' }
  }
  return { input: JSON.stringify(a, null, 2), inputLang: 'json' }
}

function cleanGenericToolOutput(raw: string): string {
  // Strip noisy Created At / Completed At headers emitted by Antigravity tool logs
  return raw
    .replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?/m, '')
    .trim()
}

function collectAttachments(sessionDir: string): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = []
  try {
    for (const ent of fs.readdirSync(sessionDir, { withFileTypes: true })) {
      if (!ent.isFile()) continue
      if (ent.name.startsWith('.') || ent.name.endsWith('.metadata.json')) continue
      out.push({ name: ent.name, path: path.join(sessionDir, ent.name) })
    }
  } catch {
    // ignore
  }
  return out
}

function titleFromText(text: string, fallback: string): string {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? ''
  if (!firstLine) return fallback
  return firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : firstLine
}

export const antigravityAdapter: SourceAdapter = {
  agent: 'antigravity',

  list(ctx: SourceContext): SessionRef[] {
    const refs = new Map<string, SessionRef>()
    for (const root of collectBrainDirs(ctx)) {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        continue
      }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue
        const sessionDir = path.join(root, ent.name)
        const file = findTranscriptFile(sessionDir)
        if (!file) continue
        let st: fs.Stats
        try {
          st = fs.statSync(file)
        } catch {
          continue
        }
        if (st.size === 0) continue
        const existing = refs.get(ent.name)
        // Prefer the larger / newer transcript if the same id appears in multiple roots
        if (existing && existing.updatedAt >= st.mtimeMs) continue
        refs.set(ent.name, {
          agent: 'antigravity',
          id: ent.name,
          signature: `${Math.round(st.mtimeMs)}:${st.size}`,
          updatedAt: st.mtimeMs,
          location: file
        })
      }
    }
    return [...refs.values()]
  },

  load(ref: SessionRef): ChatSession | null {
    if (!fs.existsSync(ref.location)) return null
    const raw = fs.readFileSync(ref.location, 'utf8')
    const lines = raw.split(/\r?\n/)

    const items: ChatItem[] = []
    let model: string | undefined
    let createdAt: number | undefined
    let updatedAt = ref.updatedAt
    let firstUserText = ''
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens = 0

    // Pending tool items from the latest PLANNER_RESPONSE waiting for GENERIC outputs
    let pendingTools: Extract<ChatItem, { kind: 'tool' }>[] = []
    let pendingIdx = 0

    for (const line of lines) {
      if (!line.trim()) continue
      let step: Record<string, unknown>
      try {
        step = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }

      const ts = parseTimestamp(step.created_at)
      if (ts !== undefined) {
        if (createdAt === undefined) createdAt = ts
        if (ts > updatedAt) updatedAt = ts
      }

      const type = step.type
      if (type === 'USER_INPUT') {
        pendingTools = []
        pendingIdx = 0
        const text = extractUserRequestText(String(step.content ?? ''))
        if (text) {
          if (!firstUserText) firstUserText = text
          items.push({ kind: 'user', text, at: ts })
        }
        continue
      }

      if (type === 'PLANNER_RESPONSE') {
        pendingTools = []
        pendingIdx = 0
        if (typeof step.model === 'string' && step.model) model = step.model
        if (typeof step.input_tokens === 'number') inputTokens += step.input_tokens
        if (typeof step.output_tokens === 'number') outputTokens += step.output_tokens
        if (typeof step.cache_read_tokens === 'number') cacheReadTokens += step.cache_read_tokens

        const thinking = typeof step.thinking === 'string' ? step.thinking.trim() : ''
        if (thinking) {
          items.push({ kind: 'thinking', text: thinking, at: ts })
        }

        const content = typeof step.content === 'string' ? step.content.trim() : ''
        if (content) {
          items.push({ kind: 'assistant', text: content, at: ts })
        }

        const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
        for (const c of calls) {
          if (!c || typeof c !== 'object') continue
          const call = c as Record<string, unknown>
          const name = typeof call.name === 'string' ? call.name : 'tool'
          const formatted = formatToolCall(name, call.args)
          const toolItem: Extract<ChatItem, { kind: 'tool' }> = {
            kind: 'tool',
            name,
            label: formatted.label,
            input: formatted.input,
            inputLang: formatted.inputLang,
            at: ts
          }
          items.push(toolItem)
          pendingTools.push(toolItem)
        }
        continue
      }

      if (type === 'GENERIC') {
        const out = cleanGenericToolOutput(String(step.content ?? ''))
        const isErr = step.status === 'ERROR'
        if (pendingIdx < pendingTools.length) {
          const target = pendingTools[pendingIdx++]
          if (out) target.output = out
          if (isErr) target.error = true
        } else if (out) {
          items.push({
            kind: 'tool',
            name: 'tool_output',
            input: '',
            output: out,
            error: isErr,
            at: ts
          })
        }
        continue
      }

      if (type === 'ERROR_MESSAGE') {
        const msg = String(step.content ?? '').trim()
        if (msg) items.push({ kind: 'system', text: msg, at: ts })
      }
      // SYSTEM_MESSAGE reminders are skipped to keep notes readable.
    }

    const sessionDir = path.resolve(path.dirname(ref.location), '..', '..')
    const attachments = collectAttachments(sessionDir)

    return {
      agent: 'antigravity',
      id: ref.id,
      title: ref.title || titleFromText(firstUserText, `Antigravity ${ref.id.slice(0, 8)}`),
      cwd: ref.cwd,
      createdAt,
      updatedAt,
      model,
      tokens:
        inputTokens + outputTokens > 0
          ? { input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens || undefined }
          : undefined,
      items,
      attachments: attachments.length > 0 ? attachments : undefined
    }
  }
}
