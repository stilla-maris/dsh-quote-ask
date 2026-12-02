# 主验收报告 · dsh-quote-ask 1.2.1

> 验收者：mech-reviewer（固定机械验收员，只读）。两轮：首轮 A1–A9 + 回归 X1–X3，补验轮 A6 + X4。
> 结论：**RESULT: PASS**（两轮）。

## 首轮（A1–A9 全 PASS）

| # | 判定 | 关键证据 |
|---|---|---|
| A1 | PASS | `node scripts/check.mjs` exit 0，末行 `All checks passed.`；`node test/verify.mjs` exit 0 |
| A2 | PASS | `ctx.on('agent/pre-step'` 全仓 1 处（lib/index.js:1952）；`handleMainQuotePreStep` 定义 L1436、调用 L1954 |
| A3 | PASS | turn/start 分支 L1414-1416 仅 `state.turnActive = true`，区间内 `pending` 零命中；全文件 `state.pending = []` 仅 L1451（pre-step 内） |
| A4 | PASS | 路由 L2171-2201 只读状态、`injected: 0`（L2196），路由体内无 `injectQuoteContext` |
| A5 | PASS | `lib/client/index.js` 中 `start-main-quotes` 命中 0 |
| A6 | PASS | 契约测试：pre-step 恰 1 消费者、`injected: 0` 且 `pending: 1`、第 1 step 消息 +1、第 2 step 不重复、turn 末清空 |
| A7 | PASS | CHANGELOG `## [1.2.1]`；architecture「主对话引用的投递」节；package.json 1.2.1 |
| A8 | PASS | `injectQuoteContext(scoped, sessionId, quotes)` 未变，侧聊 L1208 / L1261 调用完整，侧聊契约测试全绿 |
| A9 | PASS | 无 dependencies / 无构建步骤 / engines 未改（`>=0.2.1-rc.2 <0.3.0`） |

## 回归

| # | 判定 | 说明 |
|---|---|---|
| X1 | PASS | 侧聊注入链路未被误改 |
| X2 | PASS | `pending` 单一消费者成立（清理动作全仓仅 L1451） |
| X3 | PASS | 客户端 chip 生命周期（attach / list / end）未受删除影响 |
| X4 | PASS（补验轮已消除） | 原先 turn/end 监听器分支无契约覆盖；现 test/verify.mjs L228-232 真实触发 `session/event` turn/end 并断言 active 清空 |

## 未覆盖（需重启 DSH 后人工验证）

- B1：13 字残句 + 指代问题，模型能否逐字复述引文（决定手工构造的 UserMessage 是否被真实 provider 请求接受）
- B2：转录中不出现引用块
- B3：连测三轮，`main-quotes/<sessionId>.json` 的 pending 归零、active 轮末清空、无重复注入