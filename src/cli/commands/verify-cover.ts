/** 独立封面核验命令。 */

import type { Command } from 'commander'

import { verifyCoverFile, writeCoverVerificationRecord } from '../../cover/verify-cover.js'
import { OpsdeckError } from '../../errors.js'
import { formatFields, printJson, printLine } from '../output.js'
import type { GlobalOptions } from '../options.js'

export function registerVerifyCoverCommand(program: Command): void {
  program
    .command('verify-cover')
    .description('独立核验投稿封面：来源、PNG/JPEG 文件头、像素尺寸与纵横比，并落盘留痕。')
    .argument('<cover>', '封面文件路径')
    .option('--record <path>', '核验结果留痕文件路径；缺省落在状态目录 cover-verifications/')
    .action(async (coverPath: string, options: { record?: string }, command: Command) => {
      const global = command.parent?.opts<GlobalOptions>() ?? {}
      const result = verifyCoverFile(coverPath)
      const recordPath = options.record === undefined
        ? writeCoverVerificationRecord(result)
        : writeCoverVerificationRecord(result, options.record)
      if (!result.ok) {
        throw new OpsdeckError('COVER_INVALID', `封面核验未通过：${result.failures.join('；')}`, 2, {
          failedStage: 'preflight',
          mayHaveSiteSideEffect: false,
          hint: '按 docs/cover-verification.md 换用成品带标题封面 PNG/JPEG 后重试。',
          details: { recordPath, failures: result.failures },
        })
      }
      if (global.json) {
        printJson({ ...result, recordPath })
        return
      }
      printLine(
        formatFields([
          ['判定', 'PASS'],
          ['封面', result.path],
          ['格式', result.format?.toUpperCase() ?? '-'],
          ['尺寸', result.width !== null && result.height !== null ? `${result.width}x${result.height}` : '-'],
          ['纵横比', result.aspect ?? '-'],
          ['摘要', result.sha256 ?? '-'],
          ['留痕', recordPath],
        ]),
      )
    })
}
