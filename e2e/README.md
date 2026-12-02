# 端到端测试

## 1. 它会做什么

端到端测试操作真实站点：真实投递、真实发评论、真实删除。
它不跑 GitHub Actions，也没有 CI。只在本机手动运行。

## 2. 授权

下面的变量缺任何一个对应的用例，那组用例跳过，退出码仍是 0。

```bash
export OPSDECK_E2E=1
export OPSDECK_E2E_ACCOUNT=main
export OPSDECK_E2E_MAX_WRITES=3
export OPSDECK_E2E_CONFIG="$HOME/.opsdeck/profiles/publish.toml"
export OPSDECK_E2E_VIDEO=BV1xxxxxxxxx
pnpm test:e2e
```

| 变量 | 含义 |
|---|---|
| `OPSDECK_E2E` | 放行开关，只有 `1` 有效 |
| `OPSDECK_E2E_ACCOUNT` | 用哪个账号的专用 Chrome |
| `OPSDECK_E2E_MAX_WRITES` | 本次允许的写操作次数上限，正整数 |
| `OPSDECK_E2E_CONFIG` | 投稿用例用的配置，必须仅自己可见 |
| `OPSDECK_E2E_VIDEO` | 评论用例用的作品，必须自己可访问 |

## 3. 现场怎么收

1. 投稿用例会留下一个仅自己可见的作品，位于定时发布状态。不需要时在创作中心删掉。
2. 评论用例自己收拾：发一条带时间戳的临时评论，回复它，再删根评论。根评论删掉时回复一并消失。
3. 运行记录在 `~/.opsdeck/runs/`，事后可查。

## 4. 不要做什么

1. 不要用公开作品跑评论用例，除非确认临时评论被删掉。
2. 不要把 `OPSDECK_E2E_MAX_WRITES` 调到用例需要之上；调高了会放大误跑后果。
3. 不要在自动测试里引用真实站点。端到端测试只在本机手动跑。
