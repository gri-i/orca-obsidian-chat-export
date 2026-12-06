// Minimal Node.js built-in declarations for the plugin worker, so `tsc -p .` type-checks
// strictly without @types/node or node_modules. Only what this plugin uses.

declare const process: {
  readonly platform: string
  readonly env: Record<string, string | undefined>
  readonly versions: Record<string, string | undefined>
}

interface NodeBuffer extends Uint8Array {
  toString(encoding?: 'utf8' | 'hex' | 'base64'): string
}

declare const Buffer: {
  byteLength(input: string, encoding?: 'utf8'): number
}

declare module 'node:fs' {
  export interface Stats {
    readonly size: number
    readonly mtimeMs: number
    isDirectory(): boolean
    isFile(): boolean
  }
  export interface Dirent {
    readonly name: string
    isDirectory(): boolean
    isFile(): boolean
  }
  export function existsSync(path: string): boolean
  export function statSync(path: string): Stats
  export function readdirSync(path: string): string[]
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[]
  export function readFileSync(path: string): NodeBuffer
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function writeFileSync(path: string, content: string | Uint8Array, encoding?: 'utf8'): void
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function renameSync(from: string, to: string): void
  export function copyFileSync(from: string, to: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
  export function mkdtempSync(prefix: string): string
  export function openSync(path: string, flags: 'r'): number
  export function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number
  export function closeSync(fd: number): void
  const fsDefault: {
    existsSync: typeof existsSync
    statSync: typeof statSync
    readdirSync: typeof readdirSync
    readFileSync: typeof readFileSync
    writeFileSync: typeof writeFileSync
    mkdirSync: typeof mkdirSync
    renameSync: typeof renameSync
    copyFileSync: typeof copyFileSync
    rmSync: typeof rmSync
    mkdtempSync: typeof mkdtempSync
    openSync: typeof openSync
    readSync: typeof readSync
    closeSync: typeof closeSync
  }
  export default fsDefault
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
  const osDefault: { homedir: typeof homedir; tmpdir: typeof tmpdir }
  export default osDefault
}

declare module 'node:path' {
  export const sep: string
  export function join(...paths: string[]): string
  export function resolve(...paths: string[]): string
  export function relative(from: string, to: string): string
  export function isAbsolute(path: string): boolean
  export function basename(path: string, suffix?: string): string
  export function extname(path: string): string
  export function dirname(path: string): string
  export function normalize(path: string): string
  const pathDefault: {
    sep: string
    join: typeof join
    resolve: typeof resolve
    relative: typeof relative
    isAbsolute: typeof isAbsolute
    basename: typeof basename
    extname: typeof extname
    dirname: typeof dirname
    normalize: typeof normalize
  }
  export default pathDefault
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: string): Hash
    digest(encoding: 'hex'): string
  }
  export function createHash(algorithm: 'sha1' | 'sha256'): Hash
  const cryptoDefault: { createHash: typeof createHash }
  export default cryptoDefault
}

declare module 'node:zlib' {
  export function gunzipSync(data: Uint8Array): NodeBuffer
  export function zstdDecompressSync(data: Uint8Array): NodeBuffer
  const zlibDefault: { gunzipSync: typeof gunzipSync; zstdDecompressSync: typeof zstdDecompressSync }
  export default zlibDefault
}

declare module 'node:module' {
  export function createRequire(filename: string | URL): (id: string) => unknown
}

declare module 'node:child_process' {
  export interface ChildProcess {
    unref(): void
    on(event: 'error', listener: (err: Error) => void): ChildProcess
  }
  export function spawn(
    command: string,
    args: readonly string[],
    options?: { detached?: boolean; stdio?: 'ignore'; windowsHide?: boolean; shell?: boolean }
  ): ChildProcess
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; windowsHide?: boolean; env?: Record<string, string | undefined> },
    callback: (error: Error | null, stdout: string, stderr: string) => void
  ): ChildProcess
}
