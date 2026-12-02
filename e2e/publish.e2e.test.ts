/**
 * 真实投稿。没有授权就整组跳过。
 * 需要 OPSDECK_E2E_CONFIG 指向一份投稿配置，且配置里是仅自己可见。
 */

import { describe, expect, it } from 'vitest'

import { loadPublishConfig } from '../src/config/publish-config.js'
import { runPublish } from '../src/flows/publish.js'

import { gate, WriteBudget } from './gate.js'

const configPath = process.env['OPSDECK_E2E_CONFIG']

describe.skipIf(!gate.enabled || configPath === undefined)('真实投稿', () => {
  it('按配置投递一次并拿到作品号', async () => {
    const budget = new WriteBudget(gate.maxWrites)
    const config = loadPublishConfig(configPath as string)
    expect(config.visibility).toBe('self')
    budget.take('publish')
    const record = await runPublish(config)
    expect(record.ok).toBe(true)
    expect(record.bvid).not.toBeNull()
  }, 15 * 60 * 1000)
})
