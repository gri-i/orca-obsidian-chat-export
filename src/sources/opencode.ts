import fs from 'node:fs'
import path from 'node:path'
import type { ChatItem, ChatSession, SessionRef, SourceAdapter, SourceContext } from '../model'
import { loadSqliteCtor } from '../sqlite'

function resolveOpencodeDbPath(ctx: SourceContext): string | null {
  const xdg = process.env.XDG_DATA_HOME || path.join(ctx.homeDir, '.local', 'share')
  const candidates = [
    path.join(xdg, 'opencode', 'opencode.db'),
    path.join(ctx.homeDir, '.local', 'share', 'opencode', 'opencode.db')
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return null
}

function parseJson(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function formatPartContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((c) => {
      if (typeof c === 'string') return c
      if (c && typeof c === 'object' && typeof (c as Record<string, unknown>).text === 'string') {
        return (c as Record<string, unknown>).text as string
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

export const opencodeAdapter: SourceAdapter = {
  agent: 'opencode',

  list(ctx: SourceContext): SessionRef[] {
    const dbPath = resolveOpencodeDbPath(ctx)
    if (!dbPath) return []
    const Sqlite = loadSqliteCtor()
    if (!Sqlite) return []

    let db: InstanceType<typeof Sqlite> | null = null
    try {
      db = new Sqlite(dbPath, { readOnly: true })
      const rows = db
        .prepare('SELECT id, directory, title, time_created, time_updated FROM session_v2 ORDER BY time_updated DESC')
        .all()
      return rows.map((r) => ({
        agent: 'opencode' as const,
        id: String(r.id),
        signature: `${Number(r.time_updated ?? 0)}`,
        updatedAt: Number(r.time_updated ?? 0),
        createdAt: typeof r.time_created === 'number' ? r.time_created : undefined,
        title: typeof r.title === 'string' && r.title ? r.title : undefined,
        cwd: typeof r.directory === 'string' && r.directory ? r.directory : undefined,
        location: `${dbPath}#${String(r.id)}`
      }))
    } catch (err) {
      ctx.log(`opencode list error: ${String(err)}`)
      return []
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  },

  load(ref: SessionRef, ctx: SourceContext): ChatSession | null {
    const dbPath = ref.location.split('#')[0] || resolveOpencodeDbPath(ctx)
    if (!dbPath || !fs.existsSync(dbPath)) return null
    const Sqlite = loadSqliteCtor()
    if (!Sqlite) return null

    let db: InstanceType<typeof Sqlite> | null = null
    try {
      db = new Sqlite(dbPath, { readOnly: true })
      const sRow = db
        .prepare('SELECT id, directory, title, time_created, time_updated FROM session_v2 WHERE id = ?')
        .get(ref.id)
      if (!sRow) return null

      const msgs = db
        .prepare('SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? ORDER BY seq ASC')
        .all(ref.id)
      const parts = db
        .prepare('SELECT message_id, ordinal, type, data FROM session_part WHERE session_id = ? ORDER BY message_id, ordinal ASC')
        .all(ref.id)

      const partsByMsg = new Map<string, Record<string, unknown>[]>()
      for (const p of parts) {
        const msgId = String(p.message_id)
        const arr = partsByMsg.get(msgId) ?? []
        arr.push(p)
        partsByMsg.set(msgId, arr)
      }

      const items: ChatItem[] = []
      let model: string | undefined
      let firstUser = ''

      for (const m of msgs) {
        const mType = String(m.type)
        const data = parseJson(m.data)
        const ts = typeof m.time_created === 'number' ? m.time_created : undefined
        const modelObj = data.model as Record<string, unknown> | undefined
        if (typeof modelObj?.id === 'string' && modelObj.id) {
          model = typeof modelObj.providerID === 'string' ? `${modelObj.providerID}/${modelObj.id}` : modelObj.id
        }

        if (mType === 'user') {
          const text = (typeof data.text === 'string' ? data.text : formatPartContent(data.content)).trim()
          if (text) {
            if (!firstUser) firstUser = text
            items.push({ kind: 'user', text, at: ts })
          }
          continue
        }

        if (mType !== 'assistant') continue

        const msgParts = partsByMsg.get(String(m.id)) ?? []
        const textParts: string[] = []
        for (const p of msgParts) {
          const pType = String(p.type)
          const pData = parseJson(p.data)
          if (pType === 'reasoning') {
            const t = typeof pData.text === 'string' ? pData.text.trim() : ''
            if (t) items.push({ kind: 'thinking', text: t, at: ts })
          } else if (pType === 'text') {
            const t = typeof pData.text === 'string' ? pData.text.trim() : ''
            if (t) textParts.push(t)
          } else if (pType === 'tool') {
            const name = typeof pData.name === 'string' ? pData.name : 'tool'
            const state = (pData.state && typeof pData.state === 'object' ? pData.state : {}) as Record<
              string,
              unknown
            >
            const inputObj = state.input
            const input =
              typeof inputObj === 'string'
                ? inputObj
                : inputObj !== undefined
                  ? JSON.stringify(inputObj, null, 2)
                  : ''
            const output =
              (typeof state.output === 'string' && state.output) ||
              formatPartContent(state.content) ||
              (typeof state.error === 'string' ? state.error : undefined)
            items.push({
              kind: 'tool',
              name,
              label:
                inputObj && typeof inputObj === 'object' && typeof (inputObj as Record<string, unknown>).command === 'string'
                  ? ((inputObj as Record<string, unknown>).command as string).slice(0, 80)
                  : undefined,
              input,
              inputLang: 'json',
              output: output?.trim() || undefined,
              error: state.status === 'error' || Boolean(state.error),
              at: ts
            })
          }
        }

        const directText = typeof data.text === 'string' ? data.text.trim() : ''
        const combined = textParts.join('\n\n') || directText
        if (combined) {
          items.push({ kind: 'assistant', text: combined, at: ts })
        }
      }

      const fallbackTitle = firstUser ? firstUser.split(/\r?\n/)[0].slice(0, 80) : `OpenCode ${ref.id.slice(0, 10)}`
      return {
        agent: 'opencode',
        id: ref.id,
        title: (typeof sRow.title === 'string' && sRow.title) || ref.title || fallbackTitle,
        cwd: typeof sRow.directory === 'string' && sRow.directory ? sRow.directory : ref.cwd,
        createdAt: typeof sRow.time_created === 'number' ? sRow.time_created : ref.createdAt,
        updatedAt: typeof sRow.time_updated === 'number' ? sRow.time_updated : ref.updatedAt,
        model,
        items
      }
    } catch (err) {
      ctx.log(`opencode load error (${ref.id}): ${String(err)}`)
      return null
    } finally {
      try {
        db?.close()
      } catch {
        // ignore
      }
    }
  }
}
