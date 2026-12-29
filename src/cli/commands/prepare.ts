/** trans_app 定稿产物适配器命令。 */

import type { Command } from 'commander'

import { preparePublishConfig } from '../../prepare/publish-meta.js'
import { OpsdeckError } from '../../errors.js'
import type { PublishMode, Visibility } from '../../config/publish-config.js'
import { formatFields, printJson, printLine } from '../output.js'
import type { GlobalOptions } from '../options.js'

export function registerPrepareCommand(program: Command): void {
  program
    .command('prepare')
    .description('读取 trans_app 的 publish-meta.json 与定稿成片，生成标准 publish.toml。')
    .argument('<input>', '成片视频或 <videoStem>.publish-meta.json 路径')
    .option('--out <path>', '输出 publish.toml 路径；缺省为成片同目录 <videoStem>.publish.toml')
    .option('--cover <path>', '成品带标题封面路径；缺省按 image-gen/<书名>/cover_<lang>_titled.png 自动查找')
    .option('--account <name>', '账号标识，默认 main')
    .option('--visibility <self|public>', '可见范围，默认 self')
    .option('--mode <now|schedule>', '发布模式，默认 now')
    .option('--at <北京时间>', '定时时间，mode=schedule 时必填')
    .option('--partition <分区>', '分区，默认 知识')
    .option('--declaration <声明>', '创作声明，默认 含AI生成内容')
    .option('--force', '覆盖已存在的输出文件')
    .action(async (input: string, options: {
      out?: string; cover?: string; account?: string; visibility?: string; mode?: string; at?: string
      partition?: string; declaration?: string; force?: boolean
    }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      if (options.visibility !== undefined && options.visibility !== 'self' && options.visibility !== 'public') {
        throw new OpsdeckError('CONFIG_INVALID', '--visibility 只接受 self 或 public。', 2)
      }
      if (options.mode !== undefined && options.mode !== 'now' && options.mode !== 'schedule') {
        throw new OpsdeckError('CONFIG_INVALID', '--mode 只接受 now 或 schedule。', 2)
      }
      const result = preparePublishConfig({
        input,
        ...(options.out === undefined ? {} : { out: options.out }),
        ...(options.cover === undefined ? {} : { cover: options.cover }),
        ...(options.account === undefined ? {} : { account: options.account }),
        ...(options.visibility === undefined ? {} : { visibility: options.visibility as Visibility }),
        ...(options.mode === undefined ? {} : { mode: options.mode as PublishMode }),
        ...(options.at === undefined ? {} : { at: options.at }),
        ...(options.partition === undefined ? {} : { partition: options.partition }),
        ...(options.declaration === undefined ? {} : { declaration: options.declaration }),
        ...(options.force === undefined ? {} : { force: options.force }),
      })
      if (global.json) {
        printJson({
          configPath: result.configPath,
          config: result.config,
          coverVerification: result.coverVerification,
        })
        return
      }
      printLine(
        formatFields([
          ['投稿配置', result.configPath],
          ['源元数据', result.metaPath],
          ['成片', result.videoPath],
          ['封面', result.coverPath],
          ['标题', result.config.title],
          ['可见范围', result.config.visibility],
          ['发布', result.config.publishMode === 'schedule' ? `定时 ${result.config.scheduleAt ?? '-'}` : '立即'],
        ]),
      )
    })
}
