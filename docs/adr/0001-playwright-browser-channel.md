# 会话层抽端口，浏览器通道换成 Playwright

## Status

accepted

## Context

opsdeck 的会话层原先是具体的 CDP 通道类，被 12 个文件直接依赖，共 29 处引用。
它对外暴露 `send(method, params)` 与 `waitEvent(method)`，这两个是浏览器协议的形状，
不是业务形状。页面层与流程层因此与协议绑死：换实现就得改上层。

抓提交报文靠的是「事件来了再读」：先发动作，再等 `Network.requestWillBeSent`、
`Network.responseReceived`、`Network.loadingFinished`，最后 `Network.getResponseBody`。
这条链路只在「事后再听」的形状下成立。

同时，通道没有快照、没有 locator、没有自动等待。页面层靠大量固定等待兜底。

运行形态固定：专用 Chrome 由 PowerShell 启动在屏幕外再收成最小化，窗口全程不可见。

## Decision

1. 会话层先抽端口：对外只暴露行为级方法（导航、求值、点击、写值、塞文件、按键、
   等就绪、读 cookie、读坐标、按坐标点）。`send` 与 `waitEvent` 不再对外。
2. 实现换成 Playwright，经 `connectOverCDP` 接既有专用 Chrome，不用 `launch`。
3. 抓报文改成「动作前登记应答等待，动作后取应答」。这是 Playwright 支持的唯一形状。
   端口把它包成 `captureResponse`，返回一个带 `cancel()` 的等待对象。
4. 启动参数带四个反节流开关：
   `--disable-background-timer-throttling`、
   `--disable-backgrounding-occluded-windows`、
   `--disable-renderer-backgrounding`、
   `--disable-features=CalculateNativeWinOcclusion`。
5. 标签页仍由我们建、我们关。开页走 `Target.createTarget` 且 `background: true`。
6. `chrome.ts` 保留。它负责启动、端口分配、profile 核对，与通道实现无关。
7. 旧通道实现整份删除，回滚靠 git。

## Consequences

- 第 3 条是行为可见的变化：动作与登记的顺序反了。以后任何「抓某个请求的应答」的写法，
  都必须先登记再动作。顺序写反会漏掉应答，表现为超时。
- 第 4 条的四个开关实测没有可测量的作用。实测见《最小化窗口里的实测结论》：
  最小化后 rAF 从每秒 60 帧降到每秒 2 帧，没有停；`locator.click()` 照常成功，单次约 1.8 秒。
  开关保留是因为零成本，且 Playwright 自己默认就带它们。
- 单测退到页面判据、端口契约与解析函数上。真正验证通道行为的是真机测试。
- 约 54 处固定等待这次不动。换实现不改变它们的必要性。
- 手写 CDP（关浏览器、读进程表）集中在 `browser-cdp.ts`，`chrome.ts` 与 `tabs.ts` 复用。它是装配层动作，不属于通道。
