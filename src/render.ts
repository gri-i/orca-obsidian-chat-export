import type { ChatItem, ChatSession } from './model'
import { redactSecrets } from './redact'

export type ToolCallsMode = 'collapsed' | 'full' | 'off'

export interface RenderOptions {
  projectName: string
  workspaceName?: string
  branch?: string
  toolCallsMode: ToolCallsMode
  includeThinking: boolean
  redact: boolean
  /** Relative paths (from the note folder) of copied attachments. */
  attachmentLinks?: { name: string; relPath: string }[]
  /** Existing user notes preserved from below the end marker. */
  preservedTail?: string
}

export const END_MARKER = '%% orca-export:end %%'

function yamlQuote(v: string): string {
  return JSON.stringify(v)
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function formatTime(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return ` · ${hh}:${mm}`
}

/** Picks a backtick fence longer than any backtick run inside `body`. */
function safeFence(body: string, lang = ''): string {
  let maxRun = 2
  const matches = body.match(/`+/g)
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length
    }
  }
  const fence = '`'.repeat(maxRun + 1)
  return `${fence}${lang}\n${body}\n${fence}`
}

function asCallout(type: string, title: string, body: string, collapsed: boolean): string {
  const fold = collapsed ? '-' : '+'
  const lines = body.split(/\r?\n/).map((l) => (l.length > 0 ? `> ${l}` : '>'))
  return `> [!${type}]${fold} ${title}\n${lines.join('\n')}`
}

function truncateOutput(text: string, maxChars = 12000): string {
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars) + `\n... [truncated ${text.length - maxChars} chars]`
}

function renderItem(
  item: ChatItem,
  opts: RenderOptions,
  clean: (s: string) => string
): string | null {
  switch (item.kind) {
    case 'user': {
      const body = clean(item.text).trim()
      if (!body) return null
      return `## User${formatTime(item.at)}\n\n${body}`
    }
    case 'assistant': {
      const body = clean(item.text).trim()
      if (!body) return null
      return `## Assistant${formatTime(item.at)}\n\n${body}`
    }
    case 'thinking': {
      if (!opts.includeThinking) return null
      const body = clean(item.text).trim()
      if (!body) return null
      return asCallout('abstract', 'Thinking', body, true)
    }
    case 'tool': {
      if (opts.toolCallsMode === 'off') return null
      const collapsed = opts.toolCallsMode === 'collapsed'
      const title = item.label ? `Tool: ${item.name} — ${clean(item.label)}` : `Tool: ${item.name}`
      const parts: string[] = []
      const input = clean(item.input).trim()
      if (input) {
        parts.push(safeFence(input, item.inputLang ?? ''))
      }
      if (item.output) {
        const out = truncateOutput(clean(item.output).trim())
        if (out) {
          parts.push(`**${item.error ? 'Error' : 'Output'}:**\n${safeFence(out)}`)
        }
      }
      if (parts.length === 0) return null
      return asCallout(item.error ? 'warning' : 'example', title, parts.join('\n\n'), collapsed)
    }
    case 'system': {
      const body = clean(item.text).trim()
      if (!body) return null
      return asCallout('info', 'System', body, true)
    }
  }
}

export function renderMarkdown(session: ChatSession, opts: RenderOptions): string {
  const clean = (s: string): string => (opts.redact ? redactSecrets(s) : s)
  const title = clean(session.title).trim() || `${session.agent} ${session.id.slice(0, 8)}`
  const msgCount = session.items.filter((i) => i.kind === 'user' || i.kind === 'assistant').length
  const totalTokens = session.tokens
    ? session.tokens.input + session.tokens.output + (session.tokens.cacheRead ?? 0)
    : undefined

  const tagSlug = opts.projectName
    .toLowerCase()
    .replace(/[^a-z0-9а-яё_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')

  const fm: string[] = [
    '---',
    'source: orca',
    `agent: ${yamlQuote(session.agent)}`,
    `session_id: ${yamlQuote(session.id)}`,
    `project: ${yamlQuote(opts.projectName)}`
  ]
  if (opts.workspaceName) fm.push(`workspace: ${yamlQuote(opts.workspaceName)}`)
  if (opts.branch) fm.push(`branch: ${yamlQuote(opts.branch)}`)
  if (session.model) fm.push(`model: ${yamlQuote(session.model)}`)
  if (session.createdAt) fm.push(`created: ${iso(session.createdAt)}`)
  fm.push(`updated: ${iso(session.updatedAt)}`)
  fm.push(`messages: ${msgCount}`)
  if (totalTokens !== undefined) fm.push(`tokens: ${totalTokens}`)
  const tags = ['ai-chat', `orca/${session.agent}`]
  if (tagSlug) tags.push(`project/${tagSlug}`)
  fm.push(`tags: [${tags.map(yamlQuote).join(', ')}]`)
  fm.push('---')

  const blocks: string[] = [fm.join('\n'), `# ${title}`]

  for (const item of session.items) {
    const rendered = renderItem(item, opts, clean)
    if (rendered) blocks.push(rendered)
  }

  if (opts.attachmentLinks && opts.attachmentLinks.length > 0) {
    const lines = opts.attachmentLinks.map((a) => `- [[${a.relPath}|${a.name}]]`)
    blocks.push(`## Attachments\n\n${lines.join('\n')}`)
  }

  blocks.push(END_MARKER)

  const body = blocks.join('\n\n')
  if (opts.preservedTail !== undefined && opts.preservedTail.length > 0) {
    return `${body}\n${opts.preservedTail}`
  }
  return `${body}\n`
}

/** Extracts any user-written content after `%% orca-export:end %%` from an existing note. */
export function extractPreservedTail(existingContent: string): string | undefined {
  const idx = existingContent.indexOf(END_MARKER)
  if (idx === -1) return undefined
  const after = existingContent.slice(idx + END_MARKER.length)
  return after.replace(/^\r?\n/, '')
}
