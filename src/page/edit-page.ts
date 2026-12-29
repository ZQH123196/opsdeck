/**
 * 作品编辑页。
 *
 * 直接导航编辑地址会退回上传入口：站点要求地址里带 aid，且必须先落在创作中心页面。
 * 编辑页先渲染空表单壳，再异步灌数据。就绪判据是标题输入框已有值。
 */

import type { ConsoleChannel } from '../console/ports.js'
import { fieldWriteError } from '../errors.js'
import { pollUntil, sleep } from '../util/poll.js'

import { DESCRIPTION_EDITOR, EDIT_PAGE_URL_TEMPLATE, TITLE_INPUT } from './selectors.js'
import { assertNoHumanIntervention } from './human-intervention.js'
import { UploadPage } from './upload-page.js'

const JS_EDIT_READY = `(() => {
  const input = document.querySelector('${TITLE_INPUT}');
  if (!input || !input.value) return false;
  return Boolean(document.querySelector('${DESCRIPTION_EDITOR}'));
})()`

/** 打开指定作品的编辑页，返回可用的页面模型。 */
export async function openEditPage(
  channel: ConsoleChannel,
  bvid: string,
  aid: number,
  timeoutMs = 40_000,
): Promise<UploadPage> {
  const url = EDIT_PAGE_URL_TEMPLATE.replace('{bvid}', bvid).replace('{aid}', String(aid))
  await channel.navigate(url, 45_000)
  const outcome = await pollUntil({
    timeoutMs,
    intervalMs: 1_000,
    check: async () => {
      await assertNoHumanIntervention(channel, 'open-edit', false)
      return (await channel.evaluate(JS_EDIT_READY)) === true ? true : undefined
    },
  })
  if (outcome.status === 'timeout') {
    throw fieldWriteError('作品编辑页没有加载出来。')
  }
  // 数据灌进来之后还有一轮渲染，等稳了再动字段。
  await sleep(2_000)
  return new UploadPage(channel)
}
