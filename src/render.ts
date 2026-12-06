import type { ChatItem, ChatSession } from './model'
import { redactSecrets } from './redact'

export type ToolCallsMode = 'collapsed' | 'full' | 'off'
export type ExportPreset = 'digest' | 'clean' | 'standard' | 'full' | 'custom'

export const EXPORT_PRESETS: readonly ExportPreset[] = ['digest', 'clean', 'standard', 'full', 'custom']

export interface RenderOptions {
  projectName: string
  workspaceName?: string
  branch?: string
  preset?: ExportPreset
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

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return text.slice(0, maxChars) + `\n... [truncated ${text.length - maxChars} chars]`
}

interface EffectiveConfig {
  preset: ExportPreset
  toolCallsMode: ToolCallsMode
  includeThinking: boolean
  thinkingCollapsed: boolean
  includeSystem: boolean
  maxToolOutputChars: number
}

function resolveEffectiveConfig(opts: RenderOptions): EffectiveConfig {
  const preset = opts.preset ?? 'custom'
  switch (preset) {
    case 'digest':
      return {
        preset,
        toolCallsMode: 'off',
        includeThinking: false,
        thinkingCollapsed: true,
        includeSystem: false,
        maxToolOutputChars: 0
      }
    case 'clean':
      return {
        preset,
        toolCallsMode: 'off',
        includeThinking: false,
        thinkingCollapsed: true,
        includeSystem: false,
        maxToolOutputChars: 0
      }
    case 'standard':
      return {
        preset,
        toolCallsMode: 'collapsed',
        includeThinking: true,
        thinkingCollapsed: true,
        includeSystem: false,
        maxToolOutputChars: 4000
      }
    case 'full':
      return {
        preset,
        toolCallsMode: 'full',
        includeThinking: true,
        thinkingCollapsed: false,
        includeSystem: true,
        maxToolOutputChars: 50000
      }
    case 'custom':
    default:
      return {
        preset: 'custom',
        toolCallsMode: opts.toolCallsMode,
        includeThinking: opts.includeThinking,
        thinkingCollapsed: true,
        includeSystem: true,
        maxToolOutputChars: 12000
      }
  }
}

function summarizeToolCounts(tools: Extract<ChatItem, { kind: 'tool' }>[]): string {
  const counts = new Map<string, number>()
  for (const t of tools) {
    counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
  }
  return [...counts.entries()].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(', ')
}

function buildSummaryCard(
  session: ChatSession,
  opts: RenderOptions,
  cfg: EffectiveConfig,
  totalTokens: number | undefined
): string {
  const allTools = session.items.filter((i): i is Extract<ChatItem, { kind: 'tool' }> => i.kind === 'tool')
  const userTurns = session.items.filter((i) => i.kind === 'user').length
  const metaLines: string[] = [
    `- **Project:** ${opts.projectName}${opts.branch ? ` (\`${opts.branch}\`)` : ''}`,
    `- **Agent:** ${session.agent}${session.model ? ` · \`${session.model}\`` : ''} · **Preset:** \`${cfg.preset}\``,
    `- **Turns:** ${userTurns}${totalTokens !== undefined ? ` · **Tokens:** ${totalTokens.toLocaleString('en-US')}` : ''}`
  ]
  if (allTools.length > 0) {
    metaLines.push(`- **Tools (${allTools.length}):** ${summarizeToolCounts(allTools)}`)
  }
  return asCallout('summary', 'Session Digest', metaLines.join('\n'), false)
}

function renderDigestBody(
  session: ChatSession,
  clean: (s: string) => string
): string[] {
  const blocks: string[] = []

  // Partition into turns starting at each user message
  interface Turn {
    user?: Extract<ChatItem, { kind: 'user' }>
    assistants: Extract<ChatItem, { kind: 'assistant' }>[]
    tools: Extract<ChatItem, { kind: 'tool' }>[]
  }
  const turns: Turn[] = []
  let current: Turn = { assistants: [], tools: [] }

  for (const item of session.items) {
    if (item.kind === 'user') {
      if (current.user || current.assistants.length > 0 || current.tools.length > 0) {
        turns.push(current)
      }
      current = { user: item, assistants: [], tools: [] }
    } else if (item.kind === 'assistant') {
      current.assistants.push(item)
    } else if (item.kind === 'tool') {
      current.tools.push(item)
    }
  }
  if (current.user || current.assistants.length > 0 || current.tools.length > 0) {
    turns.push(current)
  }

  for (const turn of turns) {
    if (turn.user) {
      const uBody = truncateText(clean(turn.user.text).trim(), 1600)
      if (uBody) blocks.push(`## User${formatTime(turn.user.at)}\n\n${uBody}`)
    }
    if (turn.tools.length > 0) {
      const summary = summarizeToolCounts(turn.tools)
      const detailLines = turn.tools.slice(0, 15).map((t) => {
        const lbl = t.label ? ` — ${clean(t.label)}` : ''
        return `- \`${t.name}\`${lbl}${t.error ? ' *(error)*' : ''}`
      })
      if (turn.tools.length > 15) {
        detailLines.push(`- ... +${turn.tools.length - 15} more`)
      }
      blocks.push(asCallout('note', `Tools (${turn.tools.length}): ${summary}`, detailLines.join('\n'), true))
    }
    const finalAssistant = turn.assistants[turn.assistants.length - 1]
    if (finalAssistant) {
      const aBody = clean(finalAssistant.text).trim()
      if (aBody) blocks.push(`## Assistant${formatTime(finalAssistant.at)}\n\n${aBody}`)
    }
  }

  return blocks
}

function renderItem(
  item: ChatItem,
  cfg: EffectiveConfig,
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
      if (!cfg.includeThinking) return null
      const body = clean(item.text).trim()
      if (!body) return null
      return asCallout('abstract', 'Thinking', body, cfg.thinkingCollapsed)
    }
    case 'tool': {
      if (cfg.toolCallsMode === 'off') return null
      const collapsed = cfg.toolCallsMode === 'collapsed'
      const title = item.label ? `Tool: ${item.name} — ${clean(item.label)}` : `Tool: ${item.name}`
      const parts: string[] = []
      const input = clean(item.input).trim()
      if (input) {
        parts.push(safeFence(input, item.inputLang ?? ''))
      }
      if (item.output) {
        const out = truncateText(clean(item.output).trim(), cfg.maxToolOutputChars)
        if (out) {
          parts.push(`**${item.error ? 'Error' : 'Output'}:**\n${safeFence(out)}`)
        }
      }
      if (parts.length === 0) return null
      return asCallout(item.error ? 'warning' : 'example', title, parts.join('\n\n'), collapsed)
    }
    case 'system': {
      if (!cfg.includeSystem) return null
      const body = clean(item.text).trim()
      if (!body) return null
      return asCallout('info', 'System', body, true)
    }
  }
}

export function renderMarkdown(session: ChatSession, opts: RenderOptions): string {
  const cfg = resolveEffectiveConfig(opts)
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
    `project: ${yamlQuote(opts.projectName)}`,
    `preset: ${yamlQuote(cfg.preset)}`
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

  const blocks: string[] = [fm.join('\n'), `# ${title}`, buildSummaryCard(session, opts, cfg, totalTokens)]

  if (cfg.preset === 'digest') {
    blocks.push(...renderDigestBody(session, clean))
  } else {
    for (const item of session.items) {
      const rendered = renderItem(item, cfg, clean)
      if (rendered) blocks.push(rendered)
    }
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
