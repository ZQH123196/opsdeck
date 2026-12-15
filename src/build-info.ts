/**
 * opsdeck 自身的构建信息。
 *
 * 写入控制文件的 commit 必须能追到具体一次提交。口径与 trans_app 一致：
 * 运行时只读构建期固化的 `build-info.json`，不运行期读 `.git`。
 * `pnpm build` 在 tsc 之后运行 `scripts/write-build-info.mjs`，把完整 commit SHA、
 * 提交时间与构建时间写进 `dist/build-info.json`。
 *
 * 从源码直接运行（`pnpm dev` / vitest）时没有这份文件。这时明确标记
 * `source: "unstamped"` 且 `commit: null`，不猜一个值，也不谎报。
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export interface OpsdeckBuildInfo {
  /** 包版本。读不到为 null。 */
  version: string | null
  /** 完整 40 位 commit SHA。未固化时为 null。 */
  commit: string | null
  /** commit 的提交时间（ISO 8601，带时区）。 */
  commitTime: string | null
  /** 构建时间（ISO 8601，带时区）。 */
  builtAt: string | null
  /** 构建时工作区是否有未提交改动。未知为 null。 */
  dirty: boolean | null
  /** build：读到了构建期固化的 build-info.json；unstamped：从源码直接运行。 */
  source: 'build' | 'unstamped'
}

const BUILD_INFO_PATH = fileURLToPath(new URL('./build-info.json', import.meta.url))
const PACKAGE_JSON_PATH = fileURLToPath(new URL('../package.json', import.meta.url))

export function loadBuildInfo(buildInfoPath: string = BUILD_INFO_PATH): OpsdeckBuildInfo {
  const version = readVersion()
  if (!existsSync(buildInfoPath)) {
    return {
      version,
      commit: null,
      commitTime: null,
      builtAt: null,
      dirty: null,
      source: 'unstamped',
    }
  }
  const raw = JSON.parse(readFileSync(buildInfoPath, 'utf8')) as Record<string, unknown>
  const commit = typeof raw['commit'] === 'string' && /^[0-9a-f]{40}$/i.test(raw['commit']) ? raw['commit'].toLowerCase() : null
  return {
    version: typeof raw['version'] === 'string' ? raw['version'] : version,
    commit,
    commitTime: typeof raw['commitTime'] === 'string' ? raw['commitTime'] : null,
    builtAt: typeof raw['builtAt'] === 'string' ? raw['builtAt'] : null,
    dirty: typeof raw['dirty'] === 'boolean' ? raw['dirty'] : null,
    source: 'build',
  }
}

function readVersion(): string | null {
  try {
    const raw = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')) as Record<string, unknown>
    return typeof raw['version'] === 'string' ? raw['version'] : null
  } catch {
    return null
  }
}
