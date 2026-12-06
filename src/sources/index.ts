import type { AgentId, SourceAdapter } from '../model'
import { antigravityAdapter } from './antigravity'
import { codexAdapter } from './codex'
import { opencodeAdapter } from './opencode'
import { claudeAdapter } from './claude'

export const ADAPTERS: Record<AgentId, SourceAdapter> = {
  antigravity: antigravityAdapter,
  codex: codexAdapter,
  opencode: opencodeAdapter,
  claude: claudeAdapter
}
