import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { redactSecrets } from './redact'
import { END_MARKER, extractPreservedTail, renderMarkdown } from './render'
import { antigravityAdapter } from './sources/antigravity'
import { claudeAdapter } from './sources/claude'
import { codexAdapter } from './sources/codex'
import { buildObsidianOpenUrl, resolveNotePath } from './vault'
import * as main from './worker'

test('redacts common secret tokens', () => {
  const input = 'token sk-ant-api03-abcdefghijklmnop12345 and ghp_1234567890abcdefghij1234'
  const out = redactSecrets(input)
  assert.equal(out.includes('abcdefghijklmnop12345'), false)
  assert.equal(out.includes('ghp_1234567890'), false)
  assert.equal(out.includes('[REDACTED]'), true)
})

test('renders all volume presets (digest, clean, standard, full) and preserves user tail', () => {
  const sampleSession = {
    agent: 'antigravity' as const,
    id: 'abc12345',
    title: 'Test Chat',
    updatedAt: 1796566000000,
    model: 'claude-opus',
    tokens: { input: 1200, output: 450 },
    items: [
      { kind: 'user' as const, text: 'Optimize query' },
      { kind: 'thinking' as const, text: 'Checking indexes first' },
      { kind: 'assistant' as const, text: 'Let me inspect the schema...' },
      { kind: 'tool' as const, name: 'run_command', label: 'Inspect DB', input: 'sqlite3 db .schema', inputLang: 'bash', output: 'CREATE TABLE items(id INT);' },
      { kind: 'assistant' as const, text: 'Added index idx_items_id; latency dropped from 180ms to 4ms.' }
    ]
  }

  const digestMd = renderMarkdown(sampleSession, {
    projectName: 'orca-obsidian',
    preset: 'digest',
    toolCallsMode: 'collapsed',
    includeThinking: true,
    redact: true
  })
  assert.equal(digestMd.includes('preset: "digest"'), true)
  assert.equal(digestMd.includes('> [!summary]+ Session Digest'), true)
  assert.equal(digestMd.includes('> [!note]- Tools (1): run_command'), true)
  // Digest keeps only final assistant response of the turn, omitting intermediate chatter & raw tool output
  assert.equal(digestMd.includes('Let me inspect the schema...'), false)
  assert.equal(digestMd.includes('CREATE TABLE items'), false)
  assert.equal(digestMd.includes('Added index idx_items_id'), true)

  const cleanMd = renderMarkdown(sampleSession, {
    projectName: 'orca-obsidian',
    preset: 'clean',
    toolCallsMode: 'collapsed',
    includeThinking: true,
    redact: true
  })
  assert.equal(cleanMd.includes('preset: "clean"'), true)
  assert.equal(cleanMd.includes('> [!summary]+ Session Digest'), true)
  assert.equal(cleanMd.includes('[!abstract]'), false)
  assert.equal(cleanMd.includes('[!example]'), false)
  assert.equal(cleanMd.includes('Let me inspect the schema...'), true)

  const standardMd = renderMarkdown(sampleSession, {
    projectName: 'orca-obsidian',
    preset: 'standard',
    toolCallsMode: 'collapsed',
    includeThinking: true,
    redact: true,
    preservedTail: '\nMy custom note\n'
  })
  assert.equal(standardMd.includes('project: "orca-obsidian"'), true)
  assert.equal(standardMd.includes('> [!summary]+ Session Digest'), true)
  assert.equal(standardMd.includes('> [!abstract]- Thinking'), true)
  assert.equal(standardMd.includes('> [!example]- Tool: run_command — Inspect DB'), true)
  assert.equal(standardMd.includes(END_MARKER), true)
  assert.equal(extractPreservedTail(standardMd), '\nMy custom note\n')

  const fullMd = renderMarkdown(sampleSession, {
    projectName: 'orca-obsidian',
    preset: 'full',
    toolCallsMode: 'collapsed',
    includeThinking: true,
    redact: true
  })
  assert.equal(fullMd.includes('> [!summary]+ Session Digest'), true)
  assert.equal(fullMd.includes('> [!abstract]+ Thinking'), true)
  assert.equal(fullMd.includes('> [!example]+ Tool: run_command — Inspect DB'), true)
  assert.equal(cleanMd.length < standardMd.length, true)
})

test('parses Antigravity, Codex, and Claude transcripts from fixtures', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oce-test-'))
  try {
    // Antigravity
    const agDir = path.join(tmp, 'ag', '.system_generated', 'logs')
    fs.mkdirSync(agDir, { recursive: true })
    const agFile = path.join(agDir, 'transcript_full.jsonl')
    fs.writeFileSync(
      agFile,
      [
        JSON.stringify({
          type: 'USER_INPUT',
          created_at: '2026-12-06T10:00:00Z',
          content: '<USER_REQUEST>\nBuild export\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nignore\n</ADDITIONAL_METADATA>'
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-06T10:00:05Z',
          model: 'claude-opus',
          thinking: 'Let me check',
          content: 'Checking now',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'dir', toolSummary: 'List files' } }],
          input_tokens: 10,
          output_tokens: 20
        }),
        JSON.stringify({
          type: 'GENERIC',
          status: 'DONE',
          content: 'Created At: 2026-12-06\nCompleted At: 2026-12-06\nok'
        })
      ].join('\n'),
      'utf8'
    )
    const ag = antigravityAdapter.load(
      { agent: 'antigravity', id: 's1', signature: '1', updatedAt: 1, location: agFile },
      { homeDir: tmp, orcaDir: tmp, log: () => {} }
    )
    assert.ok(ag)
    assert.equal(ag.title, 'Build export')
    assert.equal(ag.items.length, 4)
    assert.equal(ag.items[3].kind === 'tool' ? ag.items[3].output : '', 'ok')

    // Codex
    const codexFile = path.join(tmp, 'rollout-123.jsonl')
    fs.writeFileSync(
      codexFile,
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'c1', cwd: 'C:\\proj\\demo' } }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>skip</environment_context>' }] }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Real question' }] }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call', call_id: 'call_1', name: 'exec', input: 'ls' }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call_output', call_id: 'call_1', output: 'file.ts' }
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Answer' }] }
        })
      ].join('\n'),
      'utf8'
    )
    const codex = codexAdapter.load(
      { agent: 'codex', id: 'c1', signature: '1', updatedAt: 1, location: codexFile },
      { homeDir: tmp, orcaDir: tmp, log: () => {} }
    )
    assert.ok(codex)
    assert.equal(codex.cwd, 'C:\\proj\\demo')
    assert.equal(codex.title, 'Real question')
    assert.equal(codex.items.length, 3)

    // Claude
    const claudeFile = path.join(tmp, 'claude-1.jsonl')
    fs.writeFileSync(
      claudeFile,
      [
        JSON.stringify({
          type: 'user',
          cwd: 'C:\\proj\\demo',
          message: { role: 'user', content: 'Hi Claude' }
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            model: 'claude-sonnet',
            content: [
              { type: 'thinking', thinking: 'hmm' },
              { type: 'tool_use', id: 'tu1', name: 'Read', input: { path: 'a.ts' } },
              { type: 'text', text: 'Hello!' }
            ]
          }
        }),
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'const x = 1' }] }
        })
      ].join('\n'),
      'utf8'
    )
    const claude = claudeAdapter.load(
      { agent: 'claude', id: 'cl1', signature: '1', updatedAt: 1, location: claudeFile },
      { homeDir: tmp, orcaDir: tmp, log: () => {} }
    )
    assert.ok(claude)
    assert.equal(claude.items.length, 4)
    assert.equal(claude.items[2].kind === 'tool' ? claude.items[2].output : '', 'const x = 1')

    const notePath = resolveNotePath({
      vaultPath: path.join(tmp, 'vault'),
      rootFolder: 'AI Chats',
      groupBy: 'project',
      projectName: 'demo',
      session: codex
    })
    assert.equal(notePath.includes(path.join('AI Chats', 'demo')), true)
    const uri = buildObsidianOpenUrl(path.join(tmp, 'vault'), notePath)
    assert.equal(uri.startsWith('obsidian://open?vault=vault&file=AI%20Chats%2Fdemo%2F'), true)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('worker answers obsidian.status and obsidian.preview without failing', async () => {
  const host = mockHost({
    settings: { vaultPath: '', rootFolder: 'AI Chats', groupBy: 'project', exportPreset: 'standard' }
  })
  const worker = await mountWorker(main, { host })
  const status = await worker.request('obsidian.status')
  assert.equal(status.rootFolder, 'AI Chats')
  assert.equal(status.groupBy, 'project')
  assert.equal(status.exportPreset, 'standard')

  const preview = await worker.request('obsidian.preview', { preset: 'digest' })
  assert.equal(preview.preset, 'digest')
  assert.equal(preview.markdown.includes('> [!summary]+ Session Digest'), true)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
