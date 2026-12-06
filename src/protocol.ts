import type { AgentId } from './model'
import type { ExportPreset } from './render'

export interface SessionRow {
  key: string
  agent: AgentId
  id: string
  title: string
  projectName: string
  workspaceName?: string
  branch?: string
  updatedAt: number
  status: 'exported' | 'stale' | 'pending'
  notePath?: string
  preset?: ExportPreset
  noteBytes?: number
  exportedAt?: number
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
  exportPreset: ExportPreset
  autoExport: boolean
  sessions: SessionRow[]
  totalSessions: number
  exportedCount: number
  pendingCount: number
  projectCount: number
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
      input: {
        vaultPath?: string
        rootFolder?: string
        groupBy?: string
        exportPreset?: ExportPreset
        autoExport?: boolean
      }
      output: StatusPayload
    }
    'obsidian.pickFolder': {
      input?: { initialDir?: string }
      output: { path: string | null }
    }
    'obsidian.exportOne': {
      input: { agent: AgentId; id: string; preset?: ExportPreset }
      output: { exported: boolean; notePath?: string; reason?: string; noteBytes?: number }
    }
    'obsidian.exportAll': {
      input?: { workspaceOnly?: boolean; preset?: ExportPreset; force?: boolean }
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
