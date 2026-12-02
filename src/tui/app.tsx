/**
 * 终端面板。
 *
 * 面板是人的入口，agent 不用它。所有动作都调流程层，不另写一套逻辑。
 * 非交互环境（stdin 不是 TTY）不渲染面板，直接打印一份状态快照。
 */

import { Box, Text, render, useApp, useInput } from 'ink'
import { useEffect, useState } from 'react'

import { loadPublishConfig } from '../config/publish-config.js'
import { runPublish } from '../flows/publish.js'
import { readAccount } from '../read/account.js'
import { readArchivesForAccount } from '../read/archives.js'
import { formatCount, formatEpochSeconds } from '../util/time.js'

export interface TuiOptions {
  account: string
  configPath: string | null
}

interface Line {
  kind: 'info' | 'error'
  text: string
}

function App({ account, configPath }: TuiOptions): React.ReactElement {
  const { exit } = useApp()
  const [lines, setLines] = useState<Line[]>([])
  const [busy, setBusy] = useState(false)

  const say = (text: string, kind: 'info' | 'error' = 'info'): void => {
    setLines((previous) => [...previous.slice(-8), { kind, text }])
  }

  const run = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await work()
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  useInput((input) => {
    if (input === 'q') {
      exit()
      return
    }
    if (input === '1') {
      void run(async () => {
        const summary = await readAccount(account)
        say(`${summary.name}（UID ${summary.uid}）粉丝 ${formatCount(summary.follower)} 硬币 ${formatCount(summary.coins)}`)
      })
      return
    }
    if (input === '2') {
      void run(async () => {
        const archives = await readArchivesForAccount(account)
        say(`最近作品 ${archives.length} 个`)
        for (const row of archives.slice(0, 5)) {
          say(`  ${row.bvid ?? '-'} ${row.title.slice(0, 20)} ${row.stateDesc}`)
        }
      })
      return
    }
    if (input === '3') {
      void run(async () => {
        if (configPath === null) {
          say('没有给投稿配置。用 opsdeck tui --config <路径> 再按 3。', 'error')
          return
        }
        const config = loadPublishConfig(configPath)
        const record = await runPublish(config, {
          onStep: (step) => say(`填写 ${step.field}：${step.seconds}s`),
        })
        say(`投递成功：${record.bvid ?? '-'}`)
      })
      return
    }
  })

  useEffect(() => {
    say(`账号 ${account}。1 看账号，2 列作品，3 投稿，q 退出。`)
  }, [])

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold>opsdeck</Text>
      <Text dimColor>{busy ? '执行中…' : '就绪'}</Text>
      {lines.map((line, index) => (
        <Text key={index} {...(line.kind === 'error' ? { color: 'red' as const } : {})}>
          {line.text}
        </Text>
      ))}
    </Box>
  )
}

/** 非交互环境用：打印一份状态快照，不进入面板。 */
export async function printSnapshot(account: string): Promise<void> {
  const summary = await readAccount(account)
  process.stdout.write(`账号 ${summary.name}（UID ${summary.uid}）\n`)
  process.stdout.write(`粉丝 ${formatCount(summary.follower)} / 关注 ${formatCount(summary.following)}\n`)
  const archives = await readArchivesForAccount(account)
  process.stdout.write(`最近作品 ${archives.length} 个\n`)
  for (const row of archives.slice(0, 5)) {
    process.stdout.write(
      `  ${row.bvid ?? '-'} ${row.title.slice(0, 20)} ${row.stateDesc} ${formatEpochSeconds(row.scheduleTime)}\n`,
    )
  }
}

export function startTui(options: TuiOptions): void {
  render(<App account={options.account} configPath={options.configPath} />, { exitOnCtrlC: true })
}
