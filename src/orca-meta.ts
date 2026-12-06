import fs from 'node:fs'
import path from 'node:path'
import type { AgentId } from './model'
import { loadSqliteCtor } from './sqlite'

export interface OrcaSessionRecord {
  orcaSessionId: string
  nativeId: string
  provider: string
  title?: string
  workspaceId?: string
  createdAt?: number
  updatedAt?: number
}

export interface ProjectInfo {
  id: string
  name: string
  path: string
}

export interface WorkspaceInfo {
  id: string
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
}

/** Reads Orca's `agent-session-domain.db` to map native session IDs (Antigravity brain IDs, OpenCode ses_*, etc.) to titles and workspaces. */
export function readOrcaDomainRecords(orcaDir: string): Map<string, OrcaSessionRecord> {
  const out = new Map<string, OrcaSessionRecord>()
  const dbPath = path.join(orcaDir, 'agent-session-domain.db')
  if (!fs.existsSync(dbPath)) return out
  const Sqlite = loadSqliteCtor()
  if (!Sqlite) return out

  let db: ReturnType<Sqlite['prototype']['close']> extends void ? InstanceType<typeof Sqlite> | null : never = null
  try {
    db = new Sqlite(dbPath, { readOnly: true })
    const rows = db.prepare('SELECT session_id, record_json FROM agent_session_records').all()
    for (const row of rows) {
      if (typeof row.record_json !== 'string') continue
      let rec: Record<string, unknown>
      try {
        rec = JSON.parse(row.record_json) as Record<string, unknown>
      } catch {
        continue
      }
      const chain = Array.isArray(rec.providerHandleChain) ? rec.providerHandleChain : []
      const last = chain.length > 0 ? (chain[chain.length - 1] as Record<string, unknown>) : undefined
      const handle = last?.handle as Record<string, unknown> | undefined
      const nativeId =
        (typeof handle?.nativeId === 'string' && handle.nativeId) ||
        (typeof handle?.sessionId === 'string' && handle.sessionId) ||
        undefined
      if (!nativeId) continue

      const location = rec.location as Record<string, unknown> | undefined
      const provider = typeof rec.provider === 'string' ? rec.provider : ''
      const info: OrcaSessionRecord = {
        orcaSessionId: String(row.session_id),
        nativeId,
        provider,
        title: typeof rec.conversationName === 'string' ? rec.conversationName : undefined,
        workspaceId: typeof location?.workspaceId === 'string' ? location.workspaceId : undefined,
        createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : undefined,
        updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : undefined
      }
      out.set(nativeId, info)
      if (provider) out.set(`${provider}:${nativeId}`, info)
    }
  } catch {
    // Ignore locked/unreadable DB; adapters still work from raw files.
  } finally {
    try {
      db?.close()
    } catch {
      // ignore
    }
  }
  return out
}

export function normalizePathKey(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** Extracts a clean project name from Orca workspace/project metadata or a filesystem cwd. */
export function resolveProjectContext(params: {
  agent: AgentId
  sessionId: string
  cwd?: string
  domainRecords: Map<string, OrcaSessionRecord>
  workspaces: WorkspaceInfo[]
  projects: ProjectInfo[]
}): { projectName: string; workspaceName?: string; branch?: string; title?: string } {
  const { agent, sessionId, cwd, domainRecords, workspaces, projects } = params
  const dom = domainRecords.get(`${agent}:${sessionId}`) ?? domainRecords.get(sessionId)

  let matchedWs: WorkspaceInfo | undefined
  if (dom?.workspaceId) {
    matchedWs = workspaces.find((w) => w.id === dom.workspaceId)
    if (!matchedWs) {
      // Orca structured workspaceId often looks like `<projectId>::<path>` or `<projectId>::<path>::workspace:<id>`.
      const parts = dom.workspaceId.split('::')
      const wsPath = parts[1]
      if (wsPath) {
        const key = normalizePathKey(wsPath)
        matchedWs = workspaces.find((w) => normalizePathKey(w.path) === key)
      }
      if (!matchedWs && parts[0]) {
        const proj = projects.find((p) => p.id === parts[0])
        if (proj) {
          return {
            projectName: proj.name,
            title: dom.title
          }
        }
      }
    }
  }

  if (!matchedWs && cwd) {
    const cwdKey = normalizePathKey(cwd)
    // Exact or prefix match (longest workspace path wins)
    let bestLen = -1
    for (const w of workspaces) {
      const wKey = normalizePathKey(w.path)
      if (!wKey) continue
      if (cwdKey === wKey || cwdKey.startsWith(wKey + '/')) {
        if (wKey.length > bestLen) {
          bestLen = wKey.length
          matchedWs = w
        }
      }
    }
  }

  if (matchedWs) {
    const proj =
      (matchedWs.projectId && projects.find((p) => p.id === matchedWs!.projectId)) || undefined
    const projectName = matchedWs.project || proj?.name || path.basename(matchedWs.path) || matchedWs.name
    return {
      projectName,
      workspaceName: matchedWs.name,
      branch: matchedWs.branch ?? undefined,
      title: dom?.title
    }
  }

  if (cwd) {
    // Check projects directly
    const cwdKey = normalizePathKey(cwd)
    let bestProj: ProjectInfo | undefined
    let bestLen = -1
    for (const p of projects) {
      const pKey = normalizePathKey(p.path)
      if (pKey && (cwdKey === pKey || cwdKey.startsWith(pKey + '/'))) {
        if (pKey.length > bestLen) {
          bestLen = pKey.length
          bestProj = p
        }
      }
    }
    if (bestProj) {
      return { projectName: bestProj.name, title: dom?.title }
    }
    const base = path.basename(cwd)
    if (base) return { projectName: base, title: dom?.title }
  }

  if (dom?.workspaceId) {
    const parts = dom.workspaceId.split('::')
    if (parts[1]) {
      const base = path.basename(parts[1])
      if (base) return { projectName: base, title: dom.title }
    }
  }

  return { projectName: 'General', title: dom?.title }
}
