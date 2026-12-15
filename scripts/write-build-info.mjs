#!/usr/bin/env node
/**
 * 构建期固化 opsdeck 版本与完整 commit SHA。
 *
 * 由 `pnpm build` 在 tsc 之后调用，输出 `dist/build-info.json`。
 * 运行期只读这份文件，不读 `.git`。
 * 没有 git 环境时仍产出文件，但 commit 为 null，不编造。
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const target = join(root, 'dist', 'build-info.json')

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

function readVersion() {
  try {
    const raw = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    return typeof raw.version === 'string' ? raw.version : null
  } catch {
    return null
  }
}

const rawCommit = git(['rev-parse', 'HEAD'])
const commit = rawCommit !== null && /^[0-9a-f]{40}$/i.test(rawCommit) ? rawCommit.toLowerCase() : null
const commitTime = commit === null ? null : git(['show', '-s', '--format=%cI', 'HEAD'])
const status = git(['status', '--porcelain'])
const dirty = status === null ? null : status !== ''

function beijingNowIso() {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000)
  return `${shifted.toISOString().slice(0, 19)}+08:00`
}

const info = {
  version: readVersion(),
  commit,
  commitTime: commitTime === '' ? null : commitTime,
  builtAt: beijingNowIso(),
  dirty,
}

mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, `${JSON.stringify(info, null, 2)}\n`, 'utf8')
console.log(`build-info: ${info.commit ?? 'unknown commit'}${info.dirty === true ? ' (dirty)' : ''}`)
