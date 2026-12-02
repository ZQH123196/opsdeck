/** 轮询与等待。页面操作都靠它，不写死固定次数。 */

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

