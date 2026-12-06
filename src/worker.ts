import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AgentId, SessionRef, SourceContext } from './model'
import {
  normalizePathKey,
  readOrcaDomainRecords,
  resolveProjectContext,
  type OrcaSessionRecord,
  type ProjectInfo,
  type WorkspaceInfo
} from './orca-meta'
import type { ExportBatchResult, PreviewPayload, SessionRow, StatusPayload } from './protocol'
import {
  EXPORT_PRESETS,
  extractPreservedTail,
  renderMarkdown,
  type ExportPreset,
  type ToolCallsMode
} from './render'
import { ADAPTERS } from './sources'
import {
  buildObsidianOpenUrl,
  copySessionAttachments,
  detectObsidianVault,
  listObsidianVaults,
  resolveNotePath,
  writeFileAtomic,
  type GroupBy
} from './vault'

const INDEX_KEY = 'exportIndex'

interface IndexEntry {
  signature: string
  notePath: string
  exportedAt: number
  contentHash: string
  preset?: ExportPreset
  customPreset?: boolean
  noteBytes?: number
}

type ExportIndex = Record<string, IndexEntry>

interface ResolvedSettings {
  vaultPath: string | null
  rootFolder: string
  groupBy: GroupBy
  exportPreset: ExportPreset
  toolCallsMode: ToolCallsMode
  includeThinking: boolean
  autoExport: boolean
  redactSecrets: boolean
  enabledAgents: Set<AgentId>
}

function getOrcaDataDir(homeDir: string): string {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'orca')
  }
  if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'orca')
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'orca')
}

function isExportPreset(v: unknown): v is ExportPreset {
  return typeof v === 'string' && (EXPORT_PRESETS as readonly string[]).includes(v)
}

async function loadSettings(orca: OrcaWorkerApi): Promise<ResolvedSettings> {
  const raw = await orca.settings.get().catch(() => ({}) as Record<string, unknown>)
  const str = (k: string, d: string): string => (typeof raw[k] === 'string' ? (raw[k] as string) : d)
  const bool = (k: string, d: boolean): boolean => (typeof raw[k] === 'boolean' ? (raw[k] as boolean) : d)

  const configuredVault = str('vaultPath', '').trim()
  const vaultPath = configuredVault && fs.existsSync(configuredVault) ? configuredVault : detectObsidianVault()

  const groupRaw = str('groupBy', 'project')
  const groupBy: GroupBy = groupRaw === 'agent' || groupRaw === 'flat' ? groupRaw : 'project'

  const presetRaw = str('exportPreset', 'standard')
  const exportPreset: ExportPreset = isExportPreset(presetRaw) ? presetRaw : 'standard'

  const toolRaw = str('toolCallsMode', 'collapsed')
  const toolCallsMode: ToolCallsMode = toolRaw === 'full' || toolRaw === 'off' ? toolRaw : 'collapsed'

  const enabledAgents = new Set<AgentId>()
  if (bool('enableAntigravity', true)) enabledAgents.add('antigravity')
  if (bool('enableCodex', true)) enabledAgents.add('codex')
  if (bool('enableOpencode', true)) enabledAgents.add('opencode')
  if (bool('enableClaude', true)) enabledAgents.add('claude')

  return {
    vaultPath,
    rootFolder: str('rootFolder', 'AI Chats').trim() || 'AI Chats',
    groupBy,
    exportPreset,
    toolCallsMode,
    includeThinking: bool('includeThinking', true),
    autoExport: bool('autoExport', true),
    redactSecrets: bool('redactSecrets', true),
    enabledAgents
  }
}

async function loadIndex(orca: OrcaWorkerApi): Promise<ExportIndex> {
  const raw = await orca.storage.get(INDEX_KEY).catch(() => null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as unknown as ExportIndex
}

async function saveIndex(orca: OrcaWorkerApi, index: ExportIndex): Promise<void> {
  await orca.storage.set(INDEX_KEY, index as unknown as Record<string, never>)
}

async function fetchOrcaMeta(orca: OrcaWorkerApi, orcaDir: string): Promise<{
  domainRecords: Map<string, OrcaSessionRecord>
  workspaces: WorkspaceInfo[]
  projects: ProjectInfo[]
}> {
  const domainRecords = readOrcaDomainRecords(orcaDir)
  let workspaces: WorkspaceInfo[] = []
  let projects: ProjectInfo[] = []
  try {
    const wsRes = await orca.host.call('workspace.list')
    workspaces = wsRes.workspaces
  } catch {
    // ignore if capability unavailable
  }
  try {
    const pRes = await orca.host.call('project.list')
    projects = pRes.projects
  } catch {
    // ignore
  }
  return { domainRecords, workspaces, projects }
}

function collectRefs(ctx: SourceContext, enabledAgents: Set<AgentId>): SessionRef[] {
  const all: SessionRef[] = []
  for (const agent of enabledAgents) {
    const adapter = ADAPTERS[agent]
    try {
      all.push(...adapter.list(ctx))
    } catch (err) {
      ctx.log(`list(${agent}) failed: ${String(err)}`)
    }
  }
  all.sort((a, b) => b.updatedAt - a.updatedAt)
  return all
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function exportSessionRef(params: {
  ref: SessionRef
  ctx: SourceContext
  settings: ResolvedSettings
  meta: Awaited<ReturnType<typeof fetchOrcaMeta>>
  index: ExportIndex
  presetOverride?: ExportPreset
  force?: boolean
}): { exported: boolean; notePath?: string; reason?: string; noteBytes?: number } {
  const { ref, ctx, settings, meta, index, presetOverride, force } = params
  if (!settings.vaultPath) {
    return { exported: false, reason: 'Obsidian vault not found. Set Vault Path in plugin settings.' }
  }
  const key = `${ref.agent}:${ref.id}`
  const prev = index[key]
  const activePreset =
    presetOverride ?? (prev?.customPreset && prev.preset ? prev.preset : settings.exportPreset)
  const isCustomPreset = Boolean(presetOverride && presetOverride !== settings.exportPreset)
  if (
    !force &&
    prev &&
    prev.signature === ref.signature &&
    (prev.preset ?? settings.exportPreset) === activePreset &&
    fs.existsSync(prev.notePath)
  ) {
    return {
      exported: false,
      notePath: prev.notePath,
      reason: 'unchanged',
      ...(prev.noteBytes !== undefined ? { noteBytes: prev.noteBytes } : {})
    }
  }

  const adapter = ADAPTERS[ref.agent]
  const session = adapter.load(ref, ctx)
  if (!session || session.items.length === 0) {
    return { exported: false, reason: 'empty' }
  }

  const resolved = resolveProjectContext({
    agent: session.agent,
    sessionId: session.id,
    cwd: session.cwd,
    domainRecords: meta.domainRecords,
    workspaces: meta.workspaces,
    projects: meta.projects
  })
  if (resolved.title && (!ref.title || session.agent === 'antigravity')) {
    session.title = resolved.title
  }

  const expectedPath = resolveNotePath({
    vaultPath: settings.vaultPath,
    rootFolder: settings.rootFolder,
    groupBy: settings.groupBy,
    projectName: resolved.projectName,
    session
  })
  const sameVault =
    prev?.notePath &&
    path.resolve(prev.notePath).toLowerCase().startsWith(path.resolve(settings.vaultPath).toLowerCase())
  const notePath = sameVault && fs.existsSync(prev!.notePath) ? prev!.notePath : expectedPath

  let preservedTail: string | undefined
  if (fs.existsSync(notePath)) {
    try {
      preservedTail = extractPreservedTail(fs.readFileSync(notePath, 'utf8'))
    } catch {
      // ignore
    }
  }

  const attachmentLinks = copySessionAttachments(settings.vaultPath, notePath, session)
  const markdown = renderMarkdown(session, {
    projectName: resolved.projectName,
    workspaceName: resolved.workspaceName,
    branch: resolved.branch,
    preset: activePreset,
    toolCallsMode: settings.toolCallsMode,
    includeThinking: settings.includeThinking,
    redact: settings.redactSecrets,
    attachmentLinks,
    preservedTail
  })

  const contentHash = sha256(markdown)
  const keepCustom = presetOverride ? isCustomPreset : Boolean(prev?.customPreset && !force)
  if (prev && prev.contentHash === contentHash && fs.existsSync(notePath)) {
    index[key] = { ...prev, signature: ref.signature, preset: activePreset, customPreset: keepCustom }
    return {
      exported: false,
      notePath,
      reason: 'unchanged',
      ...(prev.noteBytes !== undefined ? { noteBytes: prev.noteBytes } : {})
    }
  }

  writeFileAtomic(notePath, markdown)
  let noteBytes = markdown.length
  try {
    noteBytes = fs.statSync(notePath).size
  } catch {
    // ignore
  }
  index[key] = {
    signature: ref.signature,
    notePath,
    exportedAt: Date.now(),
    contentHash,
    preset: activePreset,
    customPreset: keepCustom,
    noteBytes
  }
  return { exported: true, notePath, noteBytes }
}

const WIN_FOLDER_PICKER_SCRIPT = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$f = New-Object System.Windows.Forms.Form',
  '$f.TopMost = $true',
  '$f.ShowInTaskbar = $false',
  '$f.Opacity = 0',
  '$f.Show()',
  '$f.Activate()',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  '$d.Description = "Select Obsidian Vault Folder"',
  '$d.ShowNewFolderButton = $true',
  'if ($env:OCE_INIT_DIR -and (Test-Path -LiteralPath $env:OCE_INIT_DIR)) { $d.SelectedPath = $env:OCE_INIT_DIR }',
  'if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
  '$f.Close()'
].join('; ')

function pickFolderDialog(initialDir?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const env = initialDir ? { ...process.env, OCE_INIT_DIR: initialDir } : process.env
    if (process.platform === 'win32') {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', WIN_FOLDER_PICKER_SCRIPT],
        { timeout: 120000, windowsHide: true, env },
        (err, stdout) => {
          if (err) return resolve(null)
          const p = stdout.trim()
          resolve(p || null)
        }
      )
      return
    }
    if (process.platform === 'darwin') {
      execFile(
        '/usr/bin/osascript',
        ['-e', 'POSIX path of (choose folder with prompt "Select Obsidian Vault Folder")'],
        { timeout: 120000, env },
        (err, stdout) => resolve(err ? null : stdout.trim() || null)
      )
      return
    }
    execFile(
      '/usr/bin/zenity',
      ['--file-selection', '--directory', '--title=Select Obsidian Vault Folder'],
      { timeout: 120000, env },
      (err, stdout) => resolve(err ? null : stdout.trim() || null)
    )
  })
}

function openObsidianUrl(vaultPath: string | null, notePath: string): void {
  const url = buildObsidianOpenUrl(vaultPath, notePath)
  if (process.platform === 'win32') {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref()
  } else if (process.platform === 'darwin') {
    const child = spawn('/usr/bin/open', [url], { detached: true, stdio: 'ignore' })
    child.unref()
  } else {
    const child = spawn('/usr/bin/xdg-open', [url], { detached: true, stdio: 'ignore' })
    child.unref()
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const homeDir = os.homedir()
  const orcaDir = getOrcaDataDir(homeDir)
  const ctx: SourceContext = {
    homeDir,
    orcaDir,
    log: (msg) => orca.log(msg)
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const pendingAutoSessionIds = new Set<string>()
  let exportQueue: Promise<unknown> = Promise.resolve()

  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = exportQueue.then(fn, fn)
    exportQueue = next.catch(() => {})
    return next
  }

  async function updateStatusBar(exportedCount: number): Promise<void> {
    try {
      await orca.host.call('statusBar.update', {
        id: 'obsidian-export',
        text: exportedCount > 0 ? `Obsidian: ${exportedCount}` : 'Obsidian',
        tone: 'neutral',
        tooltip: `Obsidian Chat Export (${exportedCount} notes indexed)`
      })
    } catch {
      // ignore on non-desktop hosts
    }
  }

  async function buildStatus(): Promise<StatusPayload> {
    const settings = await loadSettings(orca)
    const index = await loadIndex(orca)
    const meta = await fetchOrcaMeta(orca, orcaDir)
    const refs = collectRefs(ctx, settings.enabledAgents)

    const projectSet = new Set<string>()
    let pendingCount = 0
    let syncedCount = 0
    let presetMismatchCount = 0

    const allMapped: SessionRow[] = refs.map((ref) => {
      const key = `${ref.agent}:${ref.id}`
      const resolved = resolveProjectContext({
        agent: ref.agent,
        sessionId: ref.id,
        cwd: ref.cwd,
        domainRecords: meta.domainRecords,
        workspaces: meta.workspaces,
        projects: meta.projects
      })
      projectSet.add(resolved.projectName)
      const entry = index[key]
      const exists = Boolean(entry && fs.existsSync(entry.notePath))
      let status: SessionRow['status']
      if (!exists) {
        status = 'pending'
      } else if (entry!.signature !== ref.signature) {
        status = 'stale'
      } else if (!entry!.customPreset && entry!.preset !== settings.exportPreset) {
        status = 'preset_changed'
        presetMismatchCount++
      } else {
        status = 'exported'
      }
      if (status === 'exported') syncedCount++
      else pendingCount++

      let noteBytes = entry?.noteBytes
      if (exists && noteBytes === undefined && entry?.notePath) {
        try {
          noteBytes = fs.statSync(entry.notePath).size
        } catch {
          // ignore
        }
      }

      return {
        key,
        agent: ref.agent,
        id: ref.id,
        title: resolved.title || ref.title || `${ref.agent} ${ref.id.slice(0, 8)}`,
        projectName: resolved.projectName,
        ...(resolved.workspaceName ? { workspaceName: resolved.workspaceName } : {}),
        ...(resolved.branch ? { branch: resolved.branch } : {}),
        updatedAt: ref.updatedAt,
        status,
        ...(exists && entry?.notePath ? { notePath: entry.notePath } : {}),
        ...(exists && entry?.preset ? { preset: entry.preset } : {}),
        ...(exists && entry?.customPreset ? { customPreset: true } : {}),
        ...(exists && noteBytes !== undefined ? { noteBytes } : {}),
        ...(exists && entry?.exportedAt ? { exportedAt: entry.exportedAt } : {})
      }
    })

    const exportedCount = Object.keys(index).length
    void updateStatusBar(exportedCount)

    return {
      vaultPath: settings.vaultPath,
      vaults: listObsidianVaults(homeDir),
      rootFolder: settings.rootFolder,
      groupBy: settings.groupBy,
      exportPreset: settings.exportPreset,
      autoExport: settings.autoExport,
      sessions: allMapped.slice(0, 150),
      totalSessions: allMapped.length,
      exportedCount,
      syncedCount,
      pendingCount,
      presetMismatchCount,
      projectCount: projectSet.size
    }
  }

  async function runBatchExport(options?: {
    workspaceOnly?: boolean
    filterIds?: Set<string>
    preset?: ExportPreset
    force?: boolean
    onlyExported?: boolean
  }): Promise<ExportBatchResult> {
    return serialized(async () => {
      const settings = await loadSettings(orca)
      if (!settings.vaultPath) {
        return {
          exported: 0,
          skipped: 0,
          failed: 1,
          errors: ['Obsidian vault not found. Set Vault Path in plugin settings.']
        }
      }

      const index = await loadIndex(orca)
      const meta = await fetchOrcaMeta(orca, orcaDir)
      let refs = collectRefs(ctx, settings.enabledAgents)

      if (options?.onlyExported) {
        refs = refs.filter((r) => Boolean(index[`${r.agent}:${r.id}`]))
      }

      if (options?.workspaceOnly) {
        const focused = await orca.host.call('workspace.readContext').catch(() => null)
        const ws = focused?.workspaceId
          ? meta.workspaces.find((w) => w.id === focused.workspaceId)
          : undefined
        if (ws) {
          const wsKey = normalizePathKey(ws.path)
          refs = refs.filter((r) => {
            const dom = meta.domainRecords.get(`${r.agent}:${r.id}`) ?? meta.domainRecords.get(r.id)
            if (dom?.workspaceId === ws.id) return true
            if (r.cwd && normalizePathKey(r.cwd).startsWith(wsKey)) return true
            return false
          })
        }
      }

      if (options?.filterIds && options.filterIds.size > 0) {
        const matched = refs.filter((r) => {
          if (options.filterIds!.has(r.id)) return true
          const dom = meta.domainRecords.get(`${r.agent}:${r.id}`) ?? meta.domainRecords.get(r.id)
          return Boolean(dom && options.filterIds!.has(dom.orcaSessionId))
        })
        if (matched.length > 0) {
          refs = matched
        } else {
          const cutoff = Date.now() - 5 * 60 * 1000
          refs = refs.filter((r) => r.updatedAt >= cutoff)
        }
      }

      if (options?.force) {
        for (const ref of refs) {
          const k = `${ref.agent}:${ref.id}`
          if (index[k]) index[k].customPreset = false
        }
      }

      let exported = 0
      let skipped = 0
      let failed = 0
      const errors: string[] = []
      let lastTitle: string | undefined

      for (const ref of refs) {
        try {
          const res = exportSessionRef({
            ref,
            ctx,
            settings,
            meta,
            index,
            presetOverride: options?.preset,
            force: options?.force
          })
          if (res.exported) {
            exported++
            lastTitle = ref.title ?? ref.id
          } else {
            skipped++
          }
        } catch (err) {
          failed++
          const msg = `${ref.agent}:${ref.id}: ${String(err)}`
          errors.push(msg)
          orca.log(msg)
        }
      }

      if (exported > 0) {
        await saveIndex(orca, index)
        const exportedCount = Object.keys(index).length
        await updateStatusBar(exportedCount)
        orca.panels.post('obsidian.updated', { exportedCount, lastSessionTitle: lastTitle })
      }

      return { exported, skipped, failed, errors }
    })
  }

  orca.panels.handle('obsidian.status', () => buildStatus())

  orca.panels.handle('obsidian.updateSettings', async (input) => {
    if (typeof input.vaultPath === 'string') {
      await orca.settings.set('vaultPath', input.vaultPath.trim())
    }
    if (typeof input.rootFolder === 'string') {
      await orca.settings.set('rootFolder', input.rootFolder.trim() || 'AI Chats')
    }
    if (input.groupBy === 'project' || input.groupBy === 'agent' || input.groupBy === 'flat') {
      await orca.settings.set('groupBy', input.groupBy)
    }
    if (isExportPreset(input.exportPreset)) {
      await orca.settings.set('exportPreset', input.exportPreset)
    }
    if (typeof input.autoExport === 'boolean') {
      await orca.settings.set('autoExport', input.autoExport)
    }
    return buildStatus()
  })

  orca.panels.handle('obsidian.pickFolder', async (input) => {
    const settings = await loadSettings(orca)
    const chosen = await pickFolderDialog(input?.initialDir || settings.vaultPath || undefined)
    if (chosen) {
      await orca.settings.set('vaultPath', chosen)
    }
    return { path: chosen }
  })

  orca.panels.handle('obsidian.preview', async ({ agent, id, preset }): Promise<PreviewPayload> => {
    const settings = await loadSettings(orca)
    const meta = await fetchOrcaMeta(orca, orcaDir)
    const refs = collectRefs(ctx, settings.enabledAgents)
    const targetRef =
      (agent && id ? refs.find((r) => r.agent === agent && r.id === id) : undefined) ?? refs[0]

    if (targetRef) {
      const session = ADAPTERS[targetRef.agent].load(targetRef, ctx)
      if (session && session.items.length > 0) {
        const resolved = resolveProjectContext({
          agent: session.agent,
          sessionId: session.id,
          cwd: session.cwd,
          domainRecords: meta.domainRecords,
          workspaces: meta.workspaces,
          projects: meta.projects
        })
        if (resolved.title && (!targetRef.title || session.agent === 'antigravity')) {
          session.title = resolved.title
        }
        const markdown = renderMarkdown(session, {
          projectName: resolved.projectName,
          workspaceName: resolved.workspaceName,
          branch: resolved.branch,
          preset,
          toolCallsMode: settings.toolCallsMode,
          includeThinking: settings.includeThinking,
          redact: settings.redactSecrets
        })
        return {
          title: session.title,
          preset,
          markdown,
          bytes: Buffer.byteLength(markdown, 'utf8'),
          isSample: false
        }
      }
    }

    const sampleMd = renderMarkdown(
      {
        agent: 'antigravity',
        id: 'sample-demo',
        title: 'Ускорение SQL индекса',
        updatedAt: Date.now(),
        model: 'claude-opus',
        tokens: { input: 12000, output: 2820 },
        items: [
          { kind: 'user', text: 'Запрос списка сессий тормозит на 180 мс, давай ускорим.' },
          { kind: 'thinking', text: 'Проверим индексы на таблице sessions по project_id и updated_at.' },
          { kind: 'assistant', text: 'Сейчас проверю схему таблиц и план запроса в `src/db.ts`.' },
          { kind: 'tool', name: 'edit_file', label: 'src/db.ts', input: '{"Path": "src/db.ts"}', inputLang: 'json', output: 'Made 1 replacement in src/db.ts (+3/-0 lines).' },
          { kind: 'assistant', text: 'Добавил составной индекс `idx_sessions_project_updated` в `src/db.ts`. Время выборки снизилось со 180 мс до 3.4 мс.' }
        ]
      },
      {
        projectName: 'demo-project',
        branch: 'main',
        preset,
        toolCallsMode: settings.toolCallsMode,
        includeThinking: settings.includeThinking,
        redact: settings.redactSecrets
      }
    )
    return {
      title: 'Ускорение SQL индекса',
      preset,
      markdown: sampleMd,
      bytes: Buffer.byteLength(sampleMd, 'utf8'),
      isSample: true
    }
  })

  orca.panels.handle('obsidian.exportOne', async ({ agent, id, preset }) => {
    return serialized(async () => {
      const settings = await loadSettings(orca)
      const index = await loadIndex(orca)
      const meta = await fetchOrcaMeta(orca, orcaDir)
      const refs = ADAPTERS[agent].list(ctx)
      const ref = refs.find((r) => r.id === id)
      if (!ref) return { exported: false, reason: 'Session not found on disk' }
      const res = exportSessionRef({
        ref,
        ctx,
        settings,
        meta,
        index,
        presetOverride: preset,
        force: true
      })
      if (res.exported) {
        await saveIndex(orca, index)
        const exportedCount = Object.keys(index).length
        await updateStatusBar(exportedCount)
        orca.panels.post('obsidian.updated', { exportedCount, lastSessionTitle: ref.title })
      }
      return res
    })
  })

  orca.panels.handle('obsidian.exportAll', (input) =>
    runBatchExport({
      workspaceOnly: input?.workspaceOnly,
      preset: input?.preset,
      force: input?.force,
      onlyExported: input?.onlyExported
    })
  )

  orca.panels.handle('obsidian.openInObsidian', async ({ notePath }) => {
    if (!notePath || !fs.existsSync(notePath)) return { opened: false }
    const settings = await loadSettings(orca)
    openObsidianUrl(settings.vaultPath, notePath)
    return { opened: true }
  })

  orca.commands.register('obsidianExport.exportAll', async () => {
    const res = await runBatchExport()
    return `Exported ${res.exported}, skipped ${res.skipped}, failed ${res.failed}`
  })

  orca.commands.register('obsidianExport.exportCurrent', async () => {
    const res = await runBatchExport({ workspaceOnly: true })
    return `Exported ${res.exported} workspace chat(s) (skipped ${res.skipped})`
  })

  orca.events.on('agent.status.changed', async (payload) => {
    if (payload.state !== 'done') return
    const settings = await loadSettings(orca)
    if (!settings.autoExport) return
    if (payload.sessionId) pendingAutoSessionIds.add(payload.sessionId)
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      const ids = new Set(pendingAutoSessionIds)
      pendingAutoSessionIds.clear()
      debounceTimer = null
      void runBatchExport({ filterIds: ids })
    }, 1500)
  })

  void loadIndex(orca).then((idx) => updateStatusBar(Object.keys(idx).length))
}
