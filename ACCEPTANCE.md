# 验收清单 · 主对话引用投递修复（1.2.1）

> 任务：把主对话引用从「turn/start 清空队列 + 前端 POST 补注入」改为「agent/pre-step 单一消费者投递」。
> 版本：package.json 1.2.1。仓库：`work/dsh-quote-ask`。
> 验收者只读不写：**不要修改任何源码**。每条给出命令 + 输出 + 文件行号。

## A. 机械项（可立即判定）

| # | 判定 | 通过条件 |
|---|---|---|
| A1 | 全量检查 | `node scripts/check.mjs` 退出码 0，末尾 `All checks passed.` |
| A2 | 单一消费者 | `lib/index.js` 中 `ctx.on('agent/pre-step'` 恰好出现 1 次；`handleMainQuotePreStep` 定义 1 次、被调用 1 次 |
| A3 | turn/start 不动队列 | `handleMainQuoteTurnEvent` 的 `turn/start` 分支里不再出现 `state.pending` 的赋值/清空 |
| A4 | 旧路径已删 | `lib/index.js` 与 `lib/client/index.js` 中均不存在 `start-main-quotes`（路由、POST、文档行全部清除） |
| A5 | 前端不再补投递 | `lib/client/index.js` 中不存在 `start-main-quotes` |
| A6 | 契约测试覆盖投递 | `test/verify.mjs` 中存在 pre-step 断言组：第 1 step 消息数 +1、第 2 step 不重复、turn/end 清空 active；队列状态直接读 `readMainQuoteState`，不经过任何 HTTP 路由 |
| A7 | 文档同步 | `CHANGELOG.md` 有 `## [1.2.1]`；`docs/architecture.md` 有「主对话引用的投递」一节；`package.json` version = 1.2.1 |
| A8 | 侧聊未受牵连 | `injectQuoteContext` 签名仍为 `(scoped, sessionId, quotes)` 且仍被侧聊路径调用（`bind` 路线 L~1191、`append-quote` L~1244） |
| A10 | 唤醒轮不消费 | pre-step 仅当本 step 带 `source.kind === 'user'` 的提问才消费；契约测试覆盖「唤醒轮不注入且队列保留」「随后真人提问仍收到该引用」 |
| A9 | 约束未破 | 无新增 dependencies；无构建步骤脚本；`engines.dsh` 未改 |

## B. 重启后人工项（当前进程跑着旧代码，机械项不覆盖）

| # | 动作 | 通过条件 |
|---|---|---|
| B1 | 完全退出 DSH 再启动；主对话选中一段**13 字残句**，右键「添加至对话」，问「这步怎么想到的」 | 回答里能逐字复述引文 |
| B2 | 同轮会话转录 | 引用以 **opaque 上下文注入行**出现：不渲染成引用块、不显示成用户提问 |
| B3 | 连测三轮（每轮带引用提问） | 每轮 `~/.dsh/quote-ask/main-quotes/<sessionId>.json` 的 `pending` 归零、`active` 在轮末清空、无重复注入 |

## C. 已知边界

- 注入消息是手工构造的 user 消息（`{id, role:'user', content, source}`），未使用 `@deepseek-ai/dsh-llm` 的 `createUserMessage`（插件无依赖、不能 import）。A6 的契约测试覆盖了形状，真实 provider 请求是否接受属于 B1 的职责。
- 若 B1 失败，回退方案：把 `handleMainQuotePreStep` 的注册降级为 `injectMode: 'none'`（只显示 chip 不投递），或改走方案 A（引用随消息走 Markdown blockquote）。