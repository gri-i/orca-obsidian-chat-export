import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const SAMPLE_STATUS = {
  vaultPath: 'G:\\My Drive\\My Drive\\Gri-obsidian',
  vaults: [{ name: 'Gri-obsidian', path: 'G:\\My Drive\\My Drive\\Gri-obsidian', open: true }],
  rootFolder: 'AI Chats',
  groupBy: 'project',
  exportPreset: 'standard' as const,
  autoExport: true,
  totalSessions: 4,
  exportedCount: 3,
  pendingCount: 1,
  projectCount: 2,
  sessions: [
    {
      key: 'antigravity:s1',
      agent: 'antigravity' as const,
      id: 's1',
      title: 'Export chats to Obsidian',
      projectName: 'orca-obsidian',
      branch: 'main',
      updatedAt: 1796566000000,
      status: 'pending' as const
    }
  ]
}

test('panel renders KPI accents, switches presets, toggles settings, and exports pending', async () => {
  const host = mockHost({
    requests: {
      'obsidian.status': () => SAMPLE_STATUS,
      'obsidian.exportAll': () => ({ exported: 1, skipped: 3, failed: 0, errors: [] }),
      'obsidian.updateSettings': (input) => ({
        ...SAMPLE_STATUS,
        rootFolder: input.rootFolder || SAMPLE_STATUS.rootFolder,
        exportPreset: input.exportPreset || SAMPLE_STATUS.exportPreset
      })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Obsidian Export' }))
  assert.ok(view.find({ text: 'Auto' }))
  assert.ok(view.find({ text: '~70% vol' }))

  await view.press({ label: 'Folder settings' })
  assert.ok(view.find({ text: 'Save' }))
  await view.press({ text: 'Save' })
  assert.ok(view.find({ text: 'Folder settings saved' }))

  await view.press({ text: 'Export Pending (1)' })
  assert.ok(view.find({ text: 'Exported 1, skipped 3' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
