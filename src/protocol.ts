import type { AgentId } from './model'

export interface SessionRow {
  key: string
  agent: AgentId
  id: string
  title: string
  projectName: string
  workspaceName?: string
  updatedAt: number
  status: 'exported' | 'stale' | 'pending'
  notePath?: string
}

export interface VaultOption {
  name: string
  path: string
  open?: boolean
}

export interface StatusPayload {
  vaultPath: string | null
  vaults: VaultOption[]
  rootFolder: string
  groupBy: string
  autoExport: boolean
  sessions: SessionRow[]
  exportedCount: number
}

export interface ExportBatchResult {
  exported: number
  skipped: number
  failed: number
  errors: string[]
}

declare module 'orca' {
  interface PluginRequests {
    'obsidian.status': { output: StatusPayload }
    'obsidian.updateSettings': {
      input: { vaultPath?: string; rootFolder?: string; groupBy?: string }
      output: StatusPayload
    }
    'obsidian.pickFolder': {
      input?: { initialDir?: string }
      output: { path: string | null }
    }
    'obsidian.exportOne': {
      input: { agent: AgentId; id: string }
      output: { exported: boolean; notePath?: string; reason?: string }
    }
    'obsidian.exportAll': {
      input?: { workspaceOnly?: boolean }
      output: ExportBatchResult
    }
    'obsidian.openInObsidian': {
      input: { notePath: string }
      output: { opened: boolean }
    }
  }
  interface PluginPanelEvents {
    'obsidian.updated': { exportedCount: number; lastSessionTitle?: string }
  }
}
