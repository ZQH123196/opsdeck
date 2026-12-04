/**
 * 作品编辑页。
 *
 * 直接导航编辑地址会退回上传入口：站点要求地址里带 aid，且必须先落在创作中心页面。
 * 编辑页先渲染空表单壳，再异步灌数据。就绪判据是标题输入框已有值。
 */

import type { ConsoleChannel } from '../console/ports.js'
import { fieldWriteError } from '../errors.js'
import { sleep } from '../util/poll.js'

import { EDIT_PAGE_URL_TEMPLATE } from './selectors.js'
import { UploadPage } from './upload-page.js'

const JS_EDIT_READY = `(() => {
  const input = document.querySelector('input[placeholder="请输入稿件标题"]');
  if (!input || !input.value) return false;
  return Boolean(document.querySelector('.desc-container .ql-editor'));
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
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if ((await channel.evaluate(JS_EDIT_READY)) === true) {
      // 数据灌进来之后还有一轮渲染，等稳了再动字段。
      await sleep(2_000)
      return new UploadPage(channel)
    }
    await sleep(1_000)
  }
  throw fieldWriteError('作品编辑页没有加载出来。')
}
