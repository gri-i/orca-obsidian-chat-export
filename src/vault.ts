import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { ChatSession } from './model'

export type GroupBy = 'project' | 'agent' | 'flat'

export interface DetectedVault {
  name: string
  path: string
  open?: boolean
}

/** Lists all existing Obsidian vaults from Obsidian's config file, open/recent first. */
export function listObsidianVaults(homeDir = os.homedir(), appData = process.env.APPDATA): DetectedVault[] {
  const candidates: string[] = []
  if (appData) candidates.push(path.join(appData, 'obsidian', 'obsidian.json'))
  candidates.push(
    path.join(homeDir, 'AppData', 'Roaming', 'obsidian', 'obsidian.json'),
    path.join(homeDir, 'Library', 'Application Support', 'obsidian', 'obsidian.json'),
    path.join(homeDir, '.config', 'obsidian', 'obsidian.json')
  )
  const seen = new Set<string>()
  const result: DetectedVault[] = []
  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        vaults?: Record<string, { path?: string; ts?: number; open?: boolean }>
      }
      const list = Object.values(parsed.vaults ?? {}).filter(
        (v): v is { path: string; ts?: number; open?: boolean } => typeof v?.path === 'string' && v.path.length > 0
      )
      list.sort((a, b) => Number(Boolean(b.open)) - Number(Boolean(a.open)) || (b.ts ?? 0) - (a.ts ?? 0))
      for (const v of list) {
        const key = path.resolve(v.path).toLowerCase()
        if (seen.has(key) || !fs.existsSync(v.path)) continue
        seen.add(key)
        result.push({
          name: path.basename(v.path) || v.path,
          path: v.path,
          ...(v.open ? { open: true } : {})
        })
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return result
}

/** Auto-detects the most recently used Obsidian vault from Obsidian's config file. */
export function detectObsidianVault(homeDir = os.homedir(), appData = process.env.APPDATA): string | null {
  return listObsidianVaults(homeDir, appData)[0]?.path ?? null
}

export function sanitizeFilePart(raw: string, maxLen = 72): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  if (!cleaned) return 'Untitled'
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned
}

function formatDatePrefix(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function resolveNotePath(params: {
  vaultPath: string
  rootFolder: string
  groupBy: GroupBy
  projectName: string
  session: ChatSession
}): string {
  const root = params.rootFolder.trim() || 'AI Chats'
  const baseDir =
    params.groupBy === 'project'
      ? path.join(params.vaultPath, root, sanitizeFilePart(params.projectName, 60))
      : params.groupBy === 'agent'
        ? path.join(params.vaultPath, root, params.session.agent)
        : path.join(params.vaultPath, root)

  const date = formatDatePrefix(params.session.createdAt ?? params.session.updatedAt)
  const title = sanitizeFilePart(params.session.title, 64)
  const shortId = params.session.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || 'chat'
  return path.join(baseDir, `${date} ${title} (${shortId}).md`)
}

/** Builds an `obsidian://open` URI using `vault` + relative `file` when inside `vaultPath`. */
export function buildObsidianOpenUrl(vaultPath: string | null, notePath: string): string {
  if (vaultPath) {
    const root = path.resolve(vaultPath).replace(/[\\/]+$/, '')
    const full = path.resolve(notePath)
    if (full.toLowerCase().startsWith((root + path.sep).toLowerCase())) {
      const vaultName = path.basename(root)
      const rel = full
        .slice(root.length + 1)
        .replace(/\\/g, '/')
        .replace(/\.md$/i, '')
      if (vaultName && rel) {
        return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(rel)}`
      }
    }
  }
  return `obsidian://open?path=${encodeURIComponent(notePath)}`
}

/** Writes `content` atomically via a temp file + rename so Google Drive / Obsidian never reads a partial file. */
export function writeFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(targetPath)}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, targetPath)
}

export function copySessionAttachments(
  vaultPath: string,
  notePath: string,
  session: ChatSession
): { name: string; relPath: string }[] {
  if (!session.attachments || session.attachments.length === 0) return []
  const shortId = session.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'chat'
  const noteDir = path.dirname(notePath)
  const attDir = path.join(noteDir, 'attachments', shortId)
  const links: { name: string; relPath: string }[] = []

  for (const att of session.attachments) {
    if (!fs.existsSync(att.path)) continue
    try {
      const st = fs.statSync(att.path)
      if (!st.isFile() || st.size > 10 * 1024 * 1024) continue
      fs.mkdirSync(attDir, { recursive: true })
      const dest = path.join(attDir, att.name)
      fs.copyFileSync(att.path, dest)
      const rel = path.relative(vaultPath, dest).replace(/\\/g, '/')
      links.push({ name: att.name, relPath: rel })
    } catch {
      // ignore single attachment failure
    }
  }
  return links
}
