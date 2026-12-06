import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  derived,
  EmptyState,
  Field,
  Grid,
  Heading,
  IconButton,
  Input,
  KeyValue,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
   Switch,
  Tab,
  Table,
  Tabs,
  Text,
  update,
  type KeyValueItem,
  type PanelContext,
  type TableColumn,
  type TableRow,
  type Tone
} from 'orca'
import type { SessionRow, StatusPayload } from './protocol'
import type { ExportPreset } from './render'

const statusAtom = atom<StatusPayload | null>(null)
const busyAtom = atom<boolean>(false)
const noticeAtom = atom<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null)
const searchAtom = atom('search', '', { persist: 'plugin' })
const agentFilterAtom = atom('agentFilter', 'all', { persist: 'plugin' })
const viewTabAtom = atom('viewTab', 'all', { persist: 'plugin' })
const selectedKeyAtom = atom<string | null>(null)
const rowPresetAtom = atom<string>('__default__')

const showSettingsAtom = atom<boolean>(false)
const draftVaultAtom = atom<string>('')
const draftRootAtom = atom<string>('AI Chats')
const draftGroupAtom = atom<string>('project')

const PRESET_META: Record<ExportPreset, { short: string; badge: string; hint: string }> = {
  digest: {
    short: 'Digest',
    badge: '~15% vol',
    hint: 'Summary card + user prompts + final answers + compact tool list'
  },
  clean: {
    short: 'Clean',
    badge: '~40% vol',
    hint: 'Pure User & Assistant dialogue without thinking or tool logs'
  },
  standard: {
    short: 'Standard',
    badge: '~70% vol',
    hint: 'Full dialogue + collapsed thinking & tool callouts (4 KB cap)'
  },
  full: {
    short: 'Full',
    badge: '100% vol',
    hint: 'Expanded thinking & tool logs (up to 50 KB per tool) + system events'
  },
  custom: {
    short: 'Custom',
    badge: 'Manual',
    hint: 'Uses individual Tool Calls & Thinking toggles from Settings'
  }
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function vaultShortName(vaultPath: string | null): string {
  if (!vaultPath) return 'Not configured'
  const parts = vaultPath.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || vaultPath
}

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
  const tab = read(viewTabAtom)
  return data.sessions.filter((s) => {
    if (tab === 'todo' && s.status === 'exported') return false
    if (tab === 'done' && s.status !== 'exported') return false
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
  { key: 'status', label: 'State' },
  { key: 'updated', label: 'Updated', align: 'end' }
]

const STATUS_LABEL: Record<SessionRow['status'], string> = {
  exported: '✓ Synced',
  stale: '● Changed',
  pending: '+ New'
}

const STATUS_TONE: Record<SessionRow['status'], Tone> = {
  exported: 'success',
  stale: 'warning',
  pending: 'accent'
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

async function changePreset(nextPreset: ExportPreset): Promise<void> {
  set(busyAtom, true)
  try {
    const res = await plugin.request('obsidian.updateSettings', { exportPreset: nextPreset })
    set(statusAtom, res)
    syncDrafts(res)
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  } finally {
    set(busyAtom, false)
  }
}

async function toggleAutoExport(checked: boolean): Promise<void> {
  try {
    const res = await plugin.request('obsidian.updateSettings', { autoExport: checked })
    set(statusAtom, res)
  } catch (err) {
    set(noticeAtom, { tone: 'danger', text: String(err) })
  }
}

async function pickFolder(): Promise<void> {
  set(busyAtom, true)
  try {
    const res = await plugin.request(
      'obsidian.pickFolder',
      { initialDir: read(draftVaultAtom) || undefined },
      { timeoutMs: 120000 }
    )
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
    const override = read(rowPresetAtom)
    const preset = override !== '__default__' ? (override as ExportPreset) : undefined
    const res = await plugin.request('obsidian.exportOne', {
      agent: row.agent,
      id: row.id,
      ...(preset ? { preset } : {})
    })
    if (res.exported) {
      const sizeInfo = res.noteBytes ? ` (${formatBytes(res.noteBytes)})` : ''
      set(noticeAtom, { tone: 'success', text: `Exported "${row.title}"${sizeInfo}` })
    } else {
      set(noticeAtom, { tone: 'warning', text: res.reason || 'Unchanged' })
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
  const selectedRow = (data?.sessions ?? []).find((r) => r.key === selectedKey) ?? null
  const activePreset: ExportPreset = data?.exportPreset ?? 'standard'
  const presetInfo = PRESET_META[activePreset]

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

  const inspectorItems: KeyValueItem[] = selectedRow
    ? [
        {
          label: 'Project',
          value: selectedRow.branch
            ? `${selectedRow.projectName} (${selectedRow.branch})`
            : selectedRow.projectName,
          tone: 'accent'
        },
        { label: 'Agent', value: selectedRow.agent },
        {
          label: 'Status',
          value: STATUS_LABEL[selectedRow.status],
          tone: STATUS_TONE[selectedRow.status]
        },
        {
          label: 'Note',
          value: selectedRow.notePath
            ? `${PRESET_META[selectedRow.preset ?? activePreset].short} · ${formatBytes(selectedRow.noteBytes)}`
            : 'Not exported yet',
          code: Boolean(selectedRow.notePath)
        }
      ]
    : []

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Heading level={2}>Obsidian Export</Heading>
          <Badge tone={data?.autoExport ? 'success' : 'neutral'}>
            {data?.autoExport ? 'Auto' : 'Manual'}
          </Badge>
        </Row>
        <Row gap="xs">
          <IconButton
            icon="settings"
            label="Folder settings"
            tooltip="Configure Obsidian vault and folder"
            variant={read(showSettingsAtom) ? 'outline' : 'ghost'}
            tone={read(showSettingsAtom) ? 'accent' : 'neutral'}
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

      {data && (
        <Grid columns={3} gap="xs">
          <Box direction="column" padding="sm" radius="md" border background="card" gap="none">
            <Text size="xs" muted>
              Chats
            </Text>
            <Text size="md" weight="semibold">
              {data.totalSessions}
            </Text>
            <Text size="xs" muted truncate>
              {data.projectCount} projects
            </Text>
          </Box>
          <Box
            direction="column"
            padding="sm"
            radius="md"
            border="success"
            background="card"
            gap="none"
          >
            <Text size="xs" muted>
              Synced
            </Text>
            <Text size="md" weight="semibold" tone="success">
              {data.exportedCount}
            </Text>
            <Text size="xs" muted truncate>
              in Obsidian
            </Text>
          </Box>
          <Box
            direction="column"
            padding="sm"
            radius="md"
            border={data.pendingCount > 0 ? 'warning' : true}
            background="card"
            gap="none"
          >
            <Text size="xs" muted>
              Pending
            </Text>
            <Text
              size="md"
              weight="semibold"
              tone={data.pendingCount > 0 ? 'warning' : 'neutral'}
            >
              {data.pendingCount}
            </Text>
            <Text size="xs" muted truncate>
              new / changed
            </Text>
          </Box>
        </Grid>
      )}

      {data && !data.vaultPath && (
        <Callout tone="warning" title="Vault not configured" icon="warning">
          <Text size="xs">
            Choose an Obsidian vault folder below to enable chat exports.
          </Text>
        </Callout>
      )}

      {read(showSettingsAtom) && (
        <Card title="Obsidian Folder Settings" description="Target vault, subfolder and auto-sync">
          <Stack gap="xs">
            {data && data.vaults.length > 0 && (
              <Field label="Detected vaults">
                <Select
                  label="Detected vaults"
                  labelHidden
                  value={
                    data.vaults.some((v) => v.path === read(draftVaultAtom))
                      ? read(draftVaultAtom)
                      : '__custom__'
                  }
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
            {data && (
              <Switch
                label="Auto-export when an agent turn finishes"
                checked={data.autoExport}
                onChange={(checked) => void toggleAutoExport(checked)}
              />
            )}
            <Row justify="end" gap="xs">
              <Button size="sm" variant="ghost" onPress={() => set(showSettingsAtom, false)}>
                Close
              </Button>
              <Button
                size="sm"
                variant="solid"
                tone="accent"
                icon="check"
                disabled={busy}
                onPress={() => void saveFolderSettings()}
              >
                Save
              </Button>
            </Row>
          </Stack>
        </Card>
      )}

      {data && (
        <Box
          direction="column"
          padding="sm"
          radius="md"
          border="accent"
          background="muted"
          gap="xs"
        >
          <Row justify="between" align="center" gap="xs">
            <Row gap="xs" align="center">
              <Text size="xs" weight="semibold">
                {vaultShortName(data.vaultPath)} / {data.rootFolder}
              </Text>
              <Badge tone="accent">{presetInfo.badge}</Badge>
            </Row>
            <Select
              label="Volume template"
              labelHidden
              value={activePreset}
              options={[
                { value: 'digest', label: 'Digest (~15%)' },
                { value: 'clean', label: 'Clean (~40%)' },
                { value: 'standard', label: 'Standard (~70%)' },
                { value: 'full', label: 'Full (100%)' },
                { value: 'custom', label: 'Custom' }
              ]}
              onChange={(v) => void changePreset(v as ExportPreset)}
            />
          </Row>
          <Text size="xs" muted>
            {presetInfo.hint}
          </Text>
        </Box>
      )}

      <Row gap="xs" wrap>
        <Button
          variant="solid"
          tone="accent"
          size="sm"
          icon="upload"
          disabled={busy}
          onPress={() => void exportAll(false)}
        >
          {data && data.pendingCount > 0 ? `Export Pending (${data.pendingCount})` : 'Export All'}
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

      {notice && <Callout tone={notice.tone} title={notice.text} />}

      <Tabs
        label="Session filter"
        value={read(viewTabAtom)}
        onChange={(v) => set(viewTabAtom, v)}
      >
        <Tab
          value="all"
          label={data ? `All (${data.sessions.length})` : 'All'}
        />
        <Tab
          value="todo"
          label={data ? `Pending (${data.pendingCount})` : 'Pending'}
        />
        <Tab
          value="done"
          label={data ? `Synced (${data.exportedCount})` : 'Synced'}
        />
      </Tabs>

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
          <Text muted size="xs">
            Scanning agent sessions...
          </Text>
        </Row>
      )}

      {data && tableRows.length === 0 && (
        <EmptyState
          title="No matching chats"
          description="Try switching tabs or clearing your search filter."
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
        <Card title={selectedRow.title}>
          <Stack gap="xs">
            <KeyValue label="Session details" items={inspectorItems} />
            <Row gap="xs" justify="between" align="center" wrap>
              <Select
                label="Export preset override"
                labelHidden
                value={read(rowPresetAtom)}
                options={[
                  { value: '__default__', label: `Default (${presetInfo.short})` },
                  { value: 'digest', label: 'As Digest (~15%)' },
                  { value: 'clean', label: 'As Clean (~40%)' },
                  { value: 'standard', label: 'As Standard (~70%)' },
                  { value: 'full', label: 'As Full (100%)' }
                ]}
                onChange={(v) => set(rowPresetAtom, v)}
              />
              <Row gap="xs">
                <Button
                  size="xs"
                  variant="solid"
                  tone="accent"
                  icon="upload"
                  disabled={busy}
                  onPress={() => void exportSelected(selectedRow)}
                >
                  Export
                </Button>
                {selectedRow.notePath && (
                  <Button
                    size="xs"
                    variant="outline"
                    icon="open-external"
                    onPress={() => void openSelected(selectedRow)}
                  >
                    Open in Obsidian
                  </Button>
                )}
              </Row>
            </Row>
          </Stack>
        </Card>
      )}
    </Stack>
  )
}
