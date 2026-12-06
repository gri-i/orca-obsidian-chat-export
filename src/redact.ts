const SECRET_PATTERNS: readonly { re: RegExp; replace: string }[] = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, replace: '[REDACTED PRIVATE KEY]' },
  { re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, replace: 'sk-ant-[REDACTED]' },
  { re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g, replace: 'sk-[REDACTED]' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: 'gh_[REDACTED]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: 'github_pat_[REDACTED]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: 'AKIA[REDACTED]' },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, replace: 'AIza[REDACTED]' },
  { re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g, replace: 'xox-[REDACTED]' },
  { re: /(Bearer\s+)[A-Za-z0-9._-]{20,}/gi, replace: '$1[REDACTED]' },
  {
    re: /((?:api[_-]?key|secret|password|token|authorization)\s*[:=]\s*["']?)([A-Za-z0-9._-]{16,})(["']?)/gi,
    replace: '$1[REDACTED]$3'
  }
]

export function redactSecrets(text: string): string {
  let out = text
  for (const { re, replace } of SECRET_PATTERNS) {
    out = out.replace(re, replace)
  }
  return out
}
