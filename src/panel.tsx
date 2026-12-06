import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  derived,
  EmptyState,
  Field,
  Heading,
  IconButton,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Table,
  Text,
  update,
  type PanelContext,
  type TableColumn,
  type TableRow
} from 'orca'
import type { SessionRow, StatusPayload } from './protocol'

const statusAtom = atom<StatusPayload | null>(null)
const busyAtom = atom<boolean>(false)
const noticeAtom = atom<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null)
const searchAtom = atom('search', '', { persist: 'plugin' })
const agentFilterAtom = atom('agentFilter', 'all', { persist: 'plugin' })
const selectedKeyAtom = atom<string | null>(null)
const showSettingsAtom = atom<boolean>(false)
const draftVaultAtom = atom<string>('')
const draftRootAtom = atom<string>('AI Chats')
const draftGroupAtom = atom<string>('project')

function syncDrafts(res: StatusPayload): void {
  set(draftVaultAtom, res.vaultPath ?? '')
  set(draftRootAtom, res.rootFolder)
  set(draftGroupAtom, res.groupBy)
  if (!res.vaultPath) set(showSettingsAtom, true)
}

const filteredSessions = derived<SessionRow[]>(() => {
  const data = read(statusAtom)
  if (!data) return []
  const q = read(searchAtom).trim().toLowerCase()
  const agent = read(agentFilterAtom)
  return data.sessions.filter((s) => {
    if (agent !== 'all' && s.agent !== agent) return false
    if (!q) return true
    return (
      s.title.toLowerCase().includes(q) ||
      s.projectName.toLowerCase().includes(q) ||
      s.agent.toLowerCase().includes(q)
    )
  })
})

const COLUMNS: TableColumn[] = [
  { key: 'title', label: 'Chat' },
  { key: 'project', label: 'Project' },
  { key: 'agent', label: 'Agent' },
  { key: 'status', label: 'Status' },
  { key: 'updated', label: 'Updated', align: 'end' }
]

const STATUS_LABEL: Record<SessionRow['status'], string> = {
  exported: 'Exported',
  stale: 'Changed',
  pending: 'New'
}

async function refresh(): Promise<void> {
  set(busyAtom, true)
  try {
    const res = await plugin.request('obsidian.status')
    set(statusAtom, res)
    syncDrafts(res)
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  } finally {
    set(busyAtom, false)
  }
}

async function pickFolder(): Promise<void> {
  set(busyAtom, true)
  try {
    const res = await plugin.request('obsidian.pickFolder', { initialDir: read(draftVaultAtom) || undefined }, { timeoutMs: 120000 })
    if (res.path) {
      set(draftVaultAtom, res.path)
      const next = await plugin.request('obsidian.status')
      set(statusAtom, next)
      syncDrafts(next)
      set(noticeAtom, { tone: 'success', text: `Vault set to ${res.path}` })
    }
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  } finally {
    set(busyAtom, false)
  }
}

async function saveFolderSettings(): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const res = await plugin.request('obsidian.updateSettings', {
      vaultPath: read(draftVaultAtom),
      rootFolder: read(draftRootAtom),
      groupBy: read(draftGroupAtom)
    })
    set(statusAtom, res)
    syncDrafts(res)
    set(noticeAtom, { tone: 'success', text: 'Folder settings saved' })
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  } finally {
    set(busyAtom, false)
  }
}

async function exportAll(workspaceOnly = false): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const res = await plugin.request('obsidian.exportAll', { workspaceOnly })
    const tone = res.failed > 0 ? 'warning' : 'success'
    set(noticeAtom, {
      tone,
      text: `Exported ${res.exported}, skipped ${res.skipped}${res.failed > 0 ? `, failed ${res.failed}` : ''}`
    })
    const next = await plugin.request('obsidian.status')
    set(statusAtom, next)
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  } finally {
    set(busyAtom, false)
  }
}

async function exportSelected(row: SessionRow): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const res = await plugin.request('obsidian.exportOne', { agent: row.agent, id: row.id })
    if (res.exported) {
      set(noticeAtom, { tone: 'success', text: `Exported "${row.title}"` })
    } else {
      set(noticeAtom, { tone: 'warning', text: res.reason || 'Nothing to export' })
    }
    const next = await plugin.request('obsidian.status')
    set(statusAtom, next)
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  } finally {
    set(busyAtom, false)
  }
}

async function openSelected(row: SessionRow): Promise<void> {
  if (!row.notePath) return
  try {
    await plugin.request('obsidian.openInObsidian', { notePath: row.notePath })
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('obsidian.updated', () => {
      void refresh()
    })
  )
  void refresh()
}

export default function Panel() {
  const data = read(statusAtom)
  const busy = read(busyAtom)
  const notice = read(noticeAtom)
  const rowsData = read(filteredSessions)
  const selectedKey = read(selectedKeyAtom)
  const selectedRow = rowsData.find((r) => r.key === selectedKey) ?? null

  const tableRows: TableRow[] = rowsData.map((s) => ({
    key: s.key,
    cells: {
      title: s.title,
      project: s.projectName,
      agent: s.agent,
      status: STATUS_LABEL[s.status],
      updated: { type: 'relative', at: s.updatedAt }
    }
  }))

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Obsidian Export</Heading>
          <Badge tone="accent">{data ? data.exportedCount : '-'}</Badge>
        </Row>
        <Row gap="xs">
          <IconButton
            icon="settings"
            label="Folder settings"
            tooltip="Configure Obsidian vault and folder"
            variant={read(showSettingsAtom) ? 'outline' : 'ghost'}
            size="sm"
            onPress={() => update(showSettingsAtom, (v) => !v)}
          />
          <IconButton
            icon="refresh"
            label="Refresh"
            tooltip="Refresh sessions"
            variant="ghost"
            size="sm"
            disabled={busy}
            onPress={() => void refresh()}
          />
        </Row>
      </Row>

      {read(showSettingsAtom) && (
        <Card title="Obsidian Folder Settings">
          <Stack gap="xs">
            {data && data.vaults.length > 0 && (
              <Field label="Detected vaults">
                <Select
                  label="Detected vaults"
                  labelHidden
                  value={data.vaults.some((v) => v.path === read(draftVaultAtom)) ? read(draftVaultAtom) : '__custom__'}
                  options={[
                    ...data.vaults.map((v) => ({ value: v.path, label: `${v.name} (${v.path})` })),
                    { value: '__custom__', label: 'Custom folder...' }
                  ]}
                  onChange={(v) => {
                    if (v !== '__custom__') set(draftVaultAtom, v)
                  }}
                />
              </Field>
            )}
            <Field label="Vault folder">
              <Row gap="xs">
                <Input
                  label="Vault folder"
                  labelHidden
                  placeholder="C:\Path\To\ObsidianVault"
                  value={read(draftVaultAtom)}
                  onChange={(v) => set(draftVaultAtom, v)}
                />
                <Button
                  size="sm"
                  variant="outline"
                  icon="folder"
                  disabled={busy}
                  onPress={() => void pickFolder()}
                >
                  Browse...
                </Button>
              </Row>
            </Field>
            <Row gap="xs">
              <Field label="Subfolder in vault">
                <Input
                  label="Subfolder in vault"
                  labelHidden
                  placeholder="AI Chats"
                  value={read(draftRootAtom)}
                  onChange={(v) => set(draftRootAtom, v)}
                />
              </Field>
              <Field label="Grouping">
                <Select
                  label="Grouping"
                  labelHidden
                  value={read(draftGroupAtom)}
                  options={[
                    { value: 'project', label: 'By project' },
                    { value: 'agent', label: 'By agent' },
                    { value: 'flat', label: 'Flat' }
                  ]}
                  onChange={(v) => set(draftGroupAtom, v)}
                />
              </Field>
            </Row>
            <Row justify="end" gap="xs">
              <Button size="sm" variant="ghost" onPress={() => set(showSettingsAtom, false)}>
                Close
              </Button>
              <Button size="sm" variant="solid" icon="check" disabled={busy} onPress={() => void saveFolderSettings()}>
                Save
              </Button>
            </Row>
          </Stack>
        </Card>
      )}

      {data && !data.vaultPath && (
        <Callout tone="warning" title="Vault not configured" icon="warning">
          <Text size="xs">
            Could not auto-detect an Obsidian vault. Set Vault Path in Settings → Plugins → Obsidian Chat Export.
          </Text>
        </Callout>
      )}

      {data && data.vaultPath && (
        <Text muted size="xs" truncate>
          Vault: {data.vaultPath} ({data.rootFolder}/{data.groupBy})
        </Text>
      )}

      <Row gap="xs" wrap>
        <Button
          variant="solid"
          size="sm"
          icon="upload"
          disabled={busy}
          onPress={() => void exportAll(false)}
        >
          Export All
        </Button>
        <Button
          variant="outline"
          size="sm"
          icon="folder"
          disabled={busy}
          onPress={() => void exportAll(true)}
        >
          Current Workspace
        </Button>
      </Row>

      {notice && (
        <Callout tone={notice.tone} title={notice.text} />
      )}

      <Row gap="xs">
        <Input
          label="Search chats"
          labelHidden
          type="search"
          placeholder="Filter by title or project..."
          value={read(searchAtom)}
          onChange={(v) => set(searchAtom, v)}
        />
        <Select
          label="Agent"
          labelHidden
          value={read(agentFilterAtom)}
          options={[
            { value: 'all', label: 'All agents' },
            { value: 'antigravity', label: 'Antigravity' },
            { value: 'codex', label: 'Codex' },
            { value: 'opencode', label: 'OpenCode' },
            { value: 'claude', label: 'Claude Code' }
          ]}
          onChange={(v) => set(agentFilterAtom, v)}
        />
      </Row>

      {!data && busy && (
        <Row gap="xs" align="center">
          <Spinner label="Loading sessions" />
          <Text muted size="xs">Scanning agent sessions...</Text>
        </Row>
      )}

      {data && tableRows.length === 0 && (
        <EmptyState
          title="No matching chats"
          description="No agent sessions matched your filter."
          icon="book"
        />
      )}

      {tableRows.length > 0 && (
        <Table
          label="Agent sessions"
          columns={COLUMNS}
          rows={tableRows}
          selectionMode="single"
          selected={selectedKey ? [selectedKey] : []}
          maxHeight="md"
          onSelectionChange={(sel) => set(selectedKeyAtom, sel.keys[0] ?? null)}
          onRowAction={(row) => {
            const target = rowsData.find((r) => r.key === row.key)
            if (target) void exportSelected(target)
          }}
        />
      )}

      {selectedRow && (
        <Row gap="xs" justify="between" align="center">
          <Text size="xs" muted truncate>
            {selectedRow.title}
          </Text>
          <Row gap="xs">
            <Button
              size="xs"
              variant="outline"
              icon="upload"
              disabled={busy}
              onPress={() => void exportSelected(selectedRow)}
            >
              Export
            </Button>
            {selectedRow.notePath && (
              <Button
                size="xs"
                variant="ghost"
                icon="open-external"
                onPress={() => void openSelected(selectedRow)}
              >
                Open
              </Button>
            )}
          </Row>
        </Row>
      )}
    </Stack>
  )
}
