import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const SAMPLE_STATUS = {
  vaultPath: 'G:\\My Drive\\My Drive\\Gri-obsidian',
  vaults: [{ name: 'Gri-obsidian', path: 'G:\\My Drive\\My Drive\\Gri-obsidian', open: true }],
  rootFolder: 'AI Chats',
  groupBy: 'project',
  autoExport: true,
  exportedCount: 1,
  sessions: [
    {
      key: 'antigravity:s1',
      agent: 'antigravity' as const,
      id: 's1',
      title: 'Export chats to Obsidian',
      projectName: 'orca-obsidian',
      updatedAt: 1796566000000,
      status: 'pending' as const
    }
  ]
}

test('panel renders sessions, toggles folder settings, and runs Export All', async () => {
  const host = mockHost({
    requests: {
      'obsidian.status': () => SAMPLE_STATUS,
      'obsidian.exportAll': () => ({ exported: 1, skipped: 0, failed: 0, errors: [] }),
      'obsidian.updateSettings': ({ rootFolder }) => ({
        ...SAMPLE_STATUS,
        rootFolder: rootFolder || 'AI Chats'
      })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Obsidian Export' }))
  assert.ok(view.find({ text: '1' }))

  await view.press({ label: 'Folder settings' })
  assert.ok(view.find({ text: 'Save' }))
  await view.press({ text: 'Save' })
  assert.ok(view.find({ text: 'Folder settings saved' }))

  await view.press({ text: 'Export All' })
  assert.ok(view.find({ text: 'Exported 1, skipped 0' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
