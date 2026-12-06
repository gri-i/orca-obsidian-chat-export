import type {} from 'orca/frame'
import type { PreviewPayload, SessionRow, SessionSyncStatus, StatusPayload } from '../protocol'
import type { ExportPreset } from '../render'

interface PresetMeta {
  short: string
  vol: string
  pct: number
  desc: string
  chips: readonly [string, boolean][]
}

const PRESET_META: Record<ExportPreset, PresetMeta> = {
  digest: {
    short: 'Digest',
    vol: '~15%',
    pct: 15,
    desc: 'Session Digest card + prompts + final answers + compact tool summary',
    chips: [
      ['Digest header', true],
      ['Final answers', true],
      ['Thinking', false],
      ['Raw tool logs', false]
    ]
  },
  clean: {
    short: 'Clean',
    vol: '~40%',
    pct: 40,
    desc: 'Digest card + clean User & Assistant dialogue without thinking or tools',
    chips: [
      ['Digest header', true],
      ['All dialogue', true],
      ['Thinking', false],
      ['Tools', false]
    ]
  },
  standard: {
    short: 'Standard',
    vol: '~70%',
    pct: 70,
    desc: 'Digest card + full dialogue + collapsed Thinking & Tools (4 KB cap)',
    chips: [
      ['Digest header', true],
      ['All dialogue', true],
      ['Thinking (-)', true],
      ['Tools (-)', true]
    ]
  },
  full: {
    short: 'Full',
    vol: '100%',
    pct: 100,
    desc: 'Digest card + expanded Thinking & Tools (50 KB cap) + system logs',
    chips: [
      ['Digest header', true],
      ['All dialogue', true],
      ['Thinking (+)', true],
      ['Tools (+, 50KB)', true]
    ]
  },
  custom: {
    short: 'Custom',
    vol: 'Manual',
    pct: 65,
    desc: 'Uses custom Tool Calls & Thinking toggles from Orca Settings',
    chips: [
      ['Digest header', true],
      ['Custom flags', true]
    ]
  }
}

const STATE_LABEL: Record<SessionSyncStatus, string> = {
  exported: '✓ Synced',
  stale: '● Changed',
  preset_changed: '↻ Template',
  pending: '+ New'
}

interface PanelState {
  status: StatusPayload | null
  preview: PreviewPayload | null
  previewMode: 'obsidian' | 'markdown'
  showPreview: boolean
  showSettings: boolean
  busy: boolean
  notice: { tone: 'success' | 'warning' | 'danger'; text: string } | null
  viewTab: 'all' | 'todo' | 'done'
  search: string
  agentFilter: string
  selectedKey: string | null
  rowPresetOverride: string
  draftVault: string
  draftRoot: string
  draftGroup: string
}

const state: PanelState = {
  status: null,
  preview: null,
  previewMode: 'obsidian',
  showPreview: false,
  showSettings: false,
  busy: false,
  notice: null,
  viewTab: 'all',
  search: '',
  agentFilter: 'all',
  selectedKey: null,
  rowPresetOverride: '__default__',
  draftVault: '',
  draftRoot: 'AI Chats',
  draftGroup: 'project'
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function relativeTime(ms: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return `${Math.floor(diff / 86400)}d ago`
}

function vaultShort(p: string | null): string {
  if (!p) return 'Not configured'
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

function syncDrafts(s: StatusPayload): void {
  state.draftVault = s.vaultPath ?? ''
  state.draftRoot = s.rootFolder
  state.draftGroup = s.groupBy
  if (!s.vaultPath) state.showSettings = true
}

function getFilteredRows(): SessionRow[] {
  const s = state.status
  if (!s) return []
  const q = state.search.trim().toLowerCase()
  return s.sessions.filter((r) => {
    if (state.viewTab === 'todo' && r.status === 'exported') return false
    if (state.viewTab === 'done' && r.status !== 'exported') return false
    if (state.agentFilter !== 'all' && r.agent !== state.agentFilter) return false
    if (!q) return true
    return (
      r.title.toLowerCase().includes(q) ||
      r.projectName.toLowerCase().includes(q) ||
      r.agent.toLowerCase().includes(q)
    )
  })
}

function renderMarkdownAsObsidianPreview(md: string): string {
  const lines = md.split(/\r?\n/)
  let i = 0
  const out: string[] = []

  if (lines[0] === '---') {
    const fm: string[] = ['---']
    i = 1
    while (i < lines.length && lines[i] !== '---') {
      fm.push(lines[i])
      i++
    }
    fm.push('---')
    i++
    out.push(
      `<details class="obs-fm-fold"><summary>Properties (YAML)</summary><div class="obs-fm">${esc(fm.join('\n'))}</div></details>`
    )
  }

  let linesRendered = 0
  while (i < lines.length && linesRendered < 120) {
    const line = lines[i]
    if (line === '%% orca-export:end %%') {
      i++
      continue
    }
    if (line.startsWith('# ')) {
      out.push(`<div class="obs-h1">${esc(line.slice(2))}</div>`)
      i++
      linesRendered++
      continue
    }
    if (line.startsWith('## ')) {
      out.push(`<div class="obs-h2">${esc(line.slice(3))}</div>`)
      i++
      linesRendered++
      continue
    }
    if (line.startsWith('> [!')) {
      const m = line.match(/^> \[!([a-z]+)\]([+-]?)\s*(.*)$/i)
      const kind = m?.[1]?.toLowerCase() ?? 'note'
      const open = m?.[2] !== '-'
      const title = m?.[3] ?? 'Details'
      const bodyLines: string[] = []
      i++
      while (i < lines.length && lines[i].startsWith('>')) {
        bodyLines.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      const cls = kind === 'summary' ? 'summary' : kind === 'example' || kind === 'warning' ? 'tool' : ''
      const bodyText = bodyLines.join('\n').trim()
      const truncated = bodyText.length > 500 ? bodyText.slice(0, 500) + '\n…' : bodyText
      out.push(
        `<details class="obs-callout ${cls}"${open ? ' open' : ''}>` +
          `<summary>${esc(title)}</summary>` +
          `<pre class="obs-pre">${esc(truncated)}</pre>` +
        `</details>`
      )
      linesRendered += 4
      continue
    }
    if (!line.trim()) {
      i++
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('#') &&
      !lines[i].startsWith('> [!') &&
      lines[i] !== '%% orca-export:end %%'
    ) {
      para.push(lines[i])
      i++
    }
    const pText = para.join('\n')
    const clipped = pText.length > 420 ? pText.slice(0, 420) + '…' : pText
    out.push(`<p class="obs-p">${esc(clipped)}</p>`)
    linesRendered += 2
  }
  return out.join('')
}

function render(): void {
  const root = document.getElementById('app')
  if (!root) return

  const s = state.status
  if (!s) {
    root.innerHTML = state.notice
      ? `<div class="notice ${state.notice.tone}">${esc(state.notice.text)}</div>`
      : `<div class="loading">Scanning agent sessions...</div>`
    return
  }

  const preset = s.exportPreset
  const pMeta = PRESET_META[preset]
  const rows = getFilteredRows()
  const selectedRow = s.sessions.find((r) => r.key === state.selectedKey) ?? rows[0] ?? null
  const previewPreset: ExportPreset =
    state.rowPresetOverride !== '__default__' ? (state.rowPresetOverride as ExportPreset) : preset

  const presetsHtml = (['digest', 'clean', 'standard', 'full'] as const)
    .map((p) => {
      const m = PRESET_META[p]
      const active = preset === p ? ' active' : ''
      return `<button class="preset-btn${active}" data-preset="${p}">
        <span class="preset-name">${m.short}</span>
        <span class="preset-vol">${m.vol}</span>
      </button>`
    })
    .join('')

  const chipsHtml = pMeta.chips
    .map(([label, on]) => `<span class="chip ${on ? 'on' : 'off'}">${on ? '✓ ' : ''}${esc(label)}</span>`)
    .join('')

  const settingsHtml = state.showSettings
    ? `<div class="card">
        <div class="card-hdr">
          <span class="card-title">Obsidian Folder Settings</span>
          <button class="btn sm" data-action="close-settings">Close</button>
        </div>
        ${
          s.vaults.length > 0
            ? `<div class="field">
                <label>Detected Obsidian vaults</label>
                <select class="select" id="selVault">
                  ${s.vaults
                    .map(
                      (v) =>
                        `<option value="${esc(v.path)}"${
                          v.path === state.draftVault ? ' selected' : ''
                        }>${esc(v.name)} (${esc(v.path)})</option>`
                    )
                    .join('')}
                  <option value="__custom__"${
                    s.vaults.some((v) => v.path === state.draftVault) ? '' : ' selected'
                  }>Custom folder...</option>
                </select>
              </div>`
            : ''
        }
        <div class="field">
          <label>Vault folder</label>
          <div class="btn-row">
            <input class="input" id="inVault" style="flex:1" value="${esc(state.draftVault)}" placeholder="C:\\Path\\To\\ObsidianVault" />
            <button class="btn sm" data-action="browse"${state.busy ? ' disabled' : ''}>Browse...</button>
          </div>
        </div>
        <div class="btn-row">
          <div class="field">
            <label>Subfolder</label>
            <input class="input" id="inRoot" value="${esc(state.draftRoot)}" />
          </div>
          <div class="field">
            <label>Grouping</label>
            <select class="select" id="selGroup">
              <option value="project"${state.draftGroup === 'project' ? ' selected' : ''}>By project</option>
              <option value="agent"${state.draftGroup === 'agent' ? ' selected' : ''}>By agent</option>
              <option value="flat"${state.draftGroup === 'flat' ? ' selected' : ''}>Flat</option>
            </select>
          </div>
        </div>
        <div class="card-hdr">
          <span style="font-size:11px;color:var(--orca-muted-foreground)">Auto-export on turn end</span>
          <button class="btn sm primary" data-action="save-settings"${state.busy ? ' disabled' : ''}>Save</button>
        </div>
      </div>`
    : ''

  const rowsHtml =
    rows.length === 0
      ? `<div class="empty">No matching chats. Try switching tabs or clearing your filter.</div>`
      : `<div class="tbl-wrap">
          <table class="tbl">
            <thead>
              <tr>
                <th>Chat</th>
                <th>Project</th>
                <th>Agent</th>
                <th>State</th>
                <th style="text-align:right">Updated</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map((r) => {
                  const sel = selectedRow?.key === r.key ? ' selected' : ''
                  return `<tr class="${sel}" data-key="${esc(r.key)}">
                    <td class="cell-title" title="${esc(r.title)}">${esc(r.title)}</td>
                    <td class="cell-muted" title="${esc(r.projectName)}">${esc(r.projectName)}</td>
                    <td class="cell-muted">${esc(r.agent)}</td>
                    <td><span class="state-pill ${r.status}">${STATE_LABEL[r.status]}</span></td>
                    <td style="text-align:right;white-space:nowrap;color:var(--orca-muted-foreground)">${relativeTime(r.updatedAt)}</td>
                  </tr>`
                })
                .join('')}
            </tbody>
          </table>
        </div>`

  const previewContent = state.preview
    ? state.previewMode === 'obsidian'
      ? renderMarkdownAsObsidianPreview(state.preview.markdown)
      : `<pre class="preview-raw">${esc(state.preview.markdown.slice(0, 6000))}</pre>`
    : `<div class="empty">Loading preview...</div>`

  const inspectorHtml = selectedRow
    ? `<div class="card">
        <div class="card-hdr">
          <span class="card-title" title="${esc(selectedRow.title)}">${esc(selectedRow.title)}</span>
          <span class="state-pill ${selectedRow.status}">${STATE_LABEL[selectedRow.status]}</span>
        </div>
        <div class="kv">
          <span class="kv-k">Project</span>
          <span class="kv-v" style="color:var(--oce-purple)">${esc(
            selectedRow.branch ? `${selectedRow.projectName} (${selectedRow.branch})` : selectedRow.projectName
          )}</span>
          <span class="kv-k">Agent</span>
          <span class="kv-v">${esc(selectedRow.agent)}</span>
          <span class="kv-k">Saved</span>
          <span class="kv-v mono">${
            selectedRow.notePath
              ? `${PRESET_META[selectedRow.preset ?? 'standard'].short}${
                  selectedRow.customPreset ? ' (pinned)' : ''
                } · ${formatBytes(selectedRow.noteBytes)}`
              : 'Not exported yet'
          }</span>
        </div>
        <div class="btn-row" style="justify-content:space-between">
          <select class="select" id="selRowPreset" style="width:auto">
            <option value="__default__"${state.rowPresetOverride === '__default__' ? ' selected' : ''}>Default (${pMeta.short})</option>
            <option value="digest"${state.rowPresetOverride === 'digest' ? ' selected' : ''}>Digest (~15%)</option>
            <option value="clean"${state.rowPresetOverride === 'clean' ? ' selected' : ''}>Clean (~40%)</option>
            <option value="standard"${state.rowPresetOverride === 'standard' ? ' selected' : ''}>Standard (~70%)</option>
            <option value="full"${state.rowPresetOverride === 'full' ? ' selected' : ''}>Full (100%)</option>
          </select>
          <div class="btn-row">
            <button class="btn sm primary" data-action="export-one"${state.busy ? ' disabled' : ''}>${
              selectedRow.notePath
                ? `Re-save as ${PRESET_META[previewPreset].short}`
                : `Export as ${PRESET_META[previewPreset].short}`
            }</button>
            ${
              selectedRow.notePath
                ? `<button class="btn sm" data-action="open-note">Open</button>`
                : ''
            }
          </div>
        </div>
      </div>`
    : ''

  root.innerHTML = `
    <div class="hdr">
      <div class="hdr-left">
        <h2 class="hdr-title">Obsidian Export</h2>
        <button class="pill-toggle${s.autoExport ? ' on' : ''}" data-action="toggle-auto" title="Toggle auto-export when an agent finishes a turn">
          <span class="dot"></span>${s.autoExport ? 'Auto' : 'Manual'}
        </button>
      </div>
      <div class="hdr-actions">
        <button class="icon-btn${state.showSettings ? ' active' : ''}" data-action="toggle-settings" title="Obsidian Folder Settings">⚙</button>
        <button class="icon-btn" data-action="refresh" title="Refresh"${state.busy ? ' disabled' : ''}>↻</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-lbl">Chats</div>
        <div class="kpi-val">${s.totalSessions}</div>
        <div class="kpi-sub">${s.projectCount} projects</div>
      </div>
      <div class="kpi ok">
        <div class="kpi-lbl">Synced</div>
        <div class="kpi-val">${s.syncedCount}</div>
        <div class="kpi-sub">match template</div>
      </div>
      <div class="kpi${s.pendingCount > 0 ? ' warn' : ''}">
        <div class="kpi-lbl">Pending</div>
        <div class="kpi-val">${s.pendingCount}</div>
        <div class="kpi-sub">${
          s.presetMismatchCount > 0 ? `${s.presetMismatchCount} template diff` : 'new / changed'
        }</div>
      </div>
    </div>

    ${
      !s.vaultPath
        ? `<div class="notice warning">Choose your Obsidian vault folder below to start exporting.</div>`
        : ''
    }

    ${settingsHtml}

    <div class="card accent">
      <div class="card-hdr">
        <span class="card-title">${esc(vaultShort(s.vaultPath))} / ${esc(s.rootFolder)} (${esc(s.groupBy)})</span>
        <span class="mono" style="font-size:11px;color:var(--oce-purple);font-weight:700">${pMeta.short} · ${pMeta.vol}</span>
      </div>
      <div class="preset-grid">${presetsHtml}</div>
      <div class="meter-top">
        <span>${esc(pMeta.desc)}</span>
        <span class="meter-size">${state.preview ? formatBytes(state.preview.bytes) : pMeta.vol}</span>
      </div>
      <div class="meter-bar"><div class="meter-fill" style="width:${pMeta.pct}%"></div></div>
      <div class="card-hdr">
        <div class="chips">${chipsHtml}</div>
        <button class="btn sm${state.showPreview ? ' primary' : ''}" data-action="toggle-preview">
          ${state.showPreview ? 'Hide preview' : 'Preview'}
        </button>
      </div>
      ${
        state.showPreview
          ? `<div class="card-hdr" style="padding-top:4px;border-top:1px solid var(--orca-border)">
              <span style="font-size:11px;font-weight:600;color:var(--orca-muted-foreground)">
                Preview: ${esc(selectedRow ? selectedRow.title : 'Sample')} (${PRESET_META[previewPreset].short} · ${
                  state.preview ? formatBytes(state.preview.bytes) : '…'
                })
              </span>
              <div class="btn-row">
                <button class="btn sm${state.previewMode === 'obsidian' ? ' primary' : ''}" data-pmode="obsidian">Obsidian</button>
                <button class="btn sm${state.previewMode === 'markdown' ? ' primary' : ''}" data-pmode="markdown">Markdown</button>
              </div>
            </div>
            <div class="preview-box">${previewContent}</div>`
          : ''
      }
    </div>

    <div class="btn-row">
      <button class="btn primary" data-action="export-pending"${state.busy ? ' disabled' : ''}>
        ${s.pendingCount > 0 ? `Export Pending (${s.pendingCount})` : 'Export All'}
      </button>
      <button class="btn resave" data-action="resave-all"${state.busy ? ' disabled' : ''} title="Replace template on all exported notes using ${pMeta.short}">
        ${
          s.exportedCount > 0
            ? `Apply ${pMeta.short} to Exported (${s.exportedCount})`
            : `Export All as ${pMeta.short}`
        }
      </button>
      <button class="btn" data-action="export-ws"${state.busy ? ' disabled' : ''}>Workspace</button>
    </div>

    ${state.notice ? `<div class="notice ${state.notice.tone}">${esc(state.notice.text)}</div>` : ''}

    <div class="tabs">
      <button class="tab-btn${state.viewTab === 'all' ? ' active' : ''}" data-tab="all">All (${s.sessions.length})</button>
      <button class="tab-btn${state.viewTab === 'todo' ? ' active' : ''}" data-tab="todo">Pending (${s.pendingCount})</button>
      <button class="tab-btn${state.viewTab === 'done' ? ' active' : ''}" data-tab="done">Synced (${s.syncedCount})</button>
    </div>

    <div class="filter-row">
      <input class="input" id="inSearch" type="search" placeholder="Filter by title or project..." value="${esc(state.search)}" />
      <select class="select" id="selAgent">
        <option value="all"${state.agentFilter === 'all' ? ' selected' : ''}>All agents</option>
        <option value="antigravity"${state.agentFilter === 'antigravity' ? ' selected' : ''}>Antigravity</option>
        <option value="codex"${state.agentFilter === 'codex' ? ' selected' : ''}>Codex</option>
        <option value="opencode"${state.agentFilter === 'opencode' ? ' selected' : ''}>OpenCode</option>
        <option value="claude"${state.agentFilter === 'claude' ? ' selected' : ''}>Claude Code</option>
      </select>
    </div>

    ${rowsHtml}
    ${inspectorHtml}
  `

  bindEvents(root, selectedRow)
}

function bindEvents(root: HTMLElement, selectedRow: SessionRow | null): void {
  root.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.dataset.preset as ExportPreset
      void changePreset(p)
    })
  })

  root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewTab = btn.dataset.tab as PanelState['viewTab']
      render()
    })
  })

  root.querySelectorAll<HTMLButtonElement>('[data-pmode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.previewMode = btn.dataset.pmode as 'obsidian' | 'markdown'
      render()
    })
  })

  root.querySelectorAll<HTMLTableRowElement>('tr[data-key]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const nextKey = tr.dataset.key ?? null
      state.selectedKey = nextKey
      const clicked = state.status?.sessions.find((r) => r.key === nextKey)
      state.rowPresetOverride = clicked?.customPreset && clicked.preset ? clicked.preset : '__default__'
      render()
      void loadPreview()
    })
  })

  const on = (sel: string, fn: () => void) => {
    root.querySelector(sel)?.addEventListener('click', fn)
  }

  on('[data-action="toggle-auto"]', () => void toggleAuto())
  on('[data-action="toggle-settings"]', () => {
    state.showSettings = !state.showSettings
    render()
  })
  on('[data-action="close-settings"]', () => {
    state.showSettings = false
    render()
  })
  on('[data-action="refresh"]', () => void refresh())
  on('[data-action="browse"]', () => void browseFolder())
  on('[data-action="save-settings"]', () => void saveSettings())
  on('[data-action="export-pending"]', () => void exportAll(false, false, false))
  on('[data-action="resave-all"]', () =>
    void exportAll(false, true, (state.status?.exportedCount ?? 0) > 0)
  )
  on('[data-action="export-ws"]', () => void exportAll(true, false, false))
  on('[data-action="toggle-preview"]', () => {
    state.showPreview = !state.showPreview
    render()
    if (state.showPreview && !state.preview) void loadPreview()
  })

  if (selectedRow) {
    on('[data-action="export-one"]', () => void exportOne(selectedRow))
    on('[data-action="open-note"]', () => void openNote(selectedRow))
  }

  const inSearch = root.querySelector<HTMLInputElement>('#inSearch')
  inSearch?.addEventListener('input', () => {
    const pos = inSearch.selectionStart
    state.search = inSearch.value
    render()
    const next = root.querySelector<HTMLInputElement>('#inSearch')
    if (next) {
      next.focus()
      if (pos !== null) next.setSelectionRange(pos, pos)
    }
  })

  const selAgent = root.querySelector<HTMLSelectElement>('#selAgent')
  selAgent?.addEventListener('change', () => {
    state.agentFilter = selAgent.value
    render()
  })

  const selVault = root.querySelector<HTMLSelectElement>('#selVault')
  selVault?.addEventListener('change', () => {
    if (selVault.value !== '__custom__') {
      state.draftVault = selVault.value
      render()
    }
  })

  const inVault = root.querySelector<HTMLInputElement>('#inVault')
  inVault?.addEventListener('input', () => {
    state.draftVault = inVault.value
  })

  const inRoot = root.querySelector<HTMLInputElement>('#inRoot')
  inRoot?.addEventListener('input', () => {
    state.draftRoot = inRoot.value
  })

  const selGroup = root.querySelector<HTMLSelectElement>('#selGroup')
  selGroup?.addEventListener('change', () => {
    state.draftGroup = selGroup.value
  })

  const selRowPreset = root.querySelector<HTMLSelectElement>('#selRowPreset')
  selRowPreset?.addEventListener('change', () => {
    state.rowPresetOverride = selRowPreset.value
    render()
    void loadPreview()
  })
}

async function loadPreview(): Promise<void> {
  const s = state.status
  if (!s || !state.showPreview) return
  const rows = getFilteredRows()
  const target = s.sessions.find((r) => r.key === state.selectedKey) ?? rows[0] ?? null
  const preset: ExportPreset =
    state.rowPresetOverride !== '__default__' ? (state.rowPresetOverride as ExportPreset) : s.exportPreset
  try {
    state.preview = await window.orca.plugin.request('obsidian.preview', {
      ...(target ? { agent: target.agent, id: target.id } : {}),
      preset
    })
    render()
  } catch {
    // ignore preview errors
  }
}

async function refresh(): Promise<void> {
  state.busy = true
  render()
  try {
    const res = await window.orca.plugin.request('obsidian.status')
    state.status = res
    syncDrafts(res)
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
  } finally {
    state.busy = false
    render()
    void loadPreview()
  }
}

async function changePreset(preset: ExportPreset): Promise<void> {
  state.busy = true
  state.notice = null
  render()
  try {
    const res = await window.orca.plugin.request('obsidian.updateSettings', { exportPreset: preset })
    state.status = res
    syncDrafts(res)
    if (res.presetMismatchCount > 0) {
      state.notice = {
        tone: 'warning',
        text: `Template switched to ${PRESET_META[preset].short}. Click "Apply ${PRESET_META[preset].short} to Exported" to update ${res.presetMismatchCount} note(s).`
      }
    }
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
  } finally {
    state.busy = false
    render()
    void loadPreview()
  }
}

async function toggleAuto(): Promise<void> {
  if (!state.status) return
  try {
    state.status = await window.orca.plugin.request('obsidian.updateSettings', {
      autoExport: !state.status.autoExport
    })
    render()
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
    render()
  }
}

async function browseFolder(): Promise<void> {
  state.busy = true
  render()
  try {
    const res = await window.orca.plugin.request(
      'obsidian.pickFolder',
      { initialDir: state.draftVault || undefined },
      { timeoutMs: 120000 }
    )
    if (res.path) {
      state.draftVault = res.path
      state.status = await window.orca.plugin.request('obsidian.status')
      syncDrafts(state.status)
      state.notice = { tone: 'success', text: `Vault set to ${res.path}` }
    }
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
  } finally {
    state.busy = false
    render()
  }
}

async function saveSettings(): Promise<void> {
  state.busy = true
  state.notice = null
  render()
  try {
    state.status = await window.orca.plugin.request('obsidian.updateSettings', {
      vaultPath: state.draftVault,
      rootFolder: state.draftRoot,
      groupBy: state.draftGroup
    })
    syncDrafts(state.status)
    state.notice = { tone: 'success', text: 'Folder settings saved' }
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
  } finally {
    state.busy = false
    render()
  }
}

async function exportAll(workspaceOnly: boolean, force: boolean, onlyExported: boolean): Promise<void> {
  state.busy = true
  state.notice = null
  render()
  try {
    const res = await window.orca.plugin.request('obsidian.exportAll', {
      workspaceOnly,
      force,
      onlyExported
    })
    state.notice = {
      tone: res.failed > 0 ? 'warning' : 'success',
      text: `${force ? 'Re-saved' : 'Exported'} ${res.exported}, unchanged ${res.skipped}${
        res.failed > 0 ? `, failed ${res.failed}` : ''
      }`
    }
    state.status = await window.orca.plugin.request('obsidian.status')
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
  } finally {
    state.busy = false
    render()
  }
}

async function exportOne(row: SessionRow): Promise<void> {
  state.busy = true
  state.notice = null
  render()
  try {
    const chosen =
      state.rowPresetOverride !== '__default__' ? (state.rowPresetOverride as ExportPreset) : undefined
    const res = await window.orca.plugin.request('obsidian.exportOne', {
      agent: row.agent,
      id: row.id,
      ...(chosen ? { preset: chosen } : {})
    })
    state.notice = res.exported
      ? { tone: 'success', text: `Saved "${row.title}" (${formatBytes(res.noteBytes)})` }
      : { tone: 'warning', text: res.reason || 'Unchanged' }
    state.status = await window.orca.plugin.request('obsidian.status')
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
  } finally {
    state.busy = false
    render()
  }
}

async function openNote(row: SessionRow): Promise<void> {
  if (!row.notePath) return
  try {
    await window.orca.plugin.request('obsidian.openInObsidian', { notePath: row.notePath })
  } catch (err) {
    state.notice = { tone: 'danger', text: String(err) }
    render()
  }
}

window.orca.plugin.on('obsidian.updated', () => {
  void refresh()
})

void refresh()
