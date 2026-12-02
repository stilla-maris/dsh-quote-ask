# 引问 1.2.0 开工计划：侧聊 fork 模式

## 目标

把「引问」侧聊从“空白 session + 注入主对话全文”改为“主对话 fork 子对话”：

- 尽量复用主对话的 provider prefix cache
- 侧聊问题窗口下方完整复刻主对话的引用 chip / 面板
- 引用再短也带 anchor，模型不再向用户询问位置
- 侧聊关闭后清理文件与会话列表
- 删除旧实现，不保留双路径

## 必须执行的决策

1. **不把主对话全文写进 system prompt**
   - 不再使用 `context.md` 作为模型上下文
   - 引用、anchor、写入目录约束全部放在 fork 前缀之后
2. **fork 时保持主对话前缀**
   - 使用 `sessions.fork({ sessionId: 主对话 })`
   - 取最新完整轮次
   - 保持相同 cwd、model、provider、agent preset、工具集
3. **引用必须带完整 anchor**
   - 短到一个字符也带
   - 后缀明确写：位置由系统提供，不要要求用户重复提供
4. **侧聊文件放在当前工作区下的 `side_chat/<sideChatId>/`**
   - fork 的 cwd 仍保持主工作区，保证缓存前缀（最重要）
   - 提示词要求只写这个目录
   - 这是“软隔离”，不是文件系统硬边界
5. **关闭侧聊后清理**
   - 删除 `side_chat/<id>/`
   - 删除该 fork 子 session 的日志、projcache、临时产物
   - 左侧会话行先本地隐藏，随后刷新/重试
6. **引用 UI 直接复用主对话实现**
   - 同一套 chip、面板、hover、9em 单条滚动、整体滚动、宽度、层级、灰边阴影

## 实现范围

### 1. 创建侧聊

覆盖两种入口：

- 引用创建
- 空白处右键、不引用创建

流程：

```text
主对话 session
→ sessions.fork({ sessionId: 主对话 })
→ 得到 fork 子 sessionId
→ 绑定 sideChatId / marker
→ 在右侧栏打开子 session
```

要求：

- 不再 `prepare` 临时 context
- 不再 `sessions.create({ cwd: 临时目录 })`
- 不再走旧 `context.md` 注入
- fork 失败时回退为明确错误，不静默创建空白 session

### 2. 引用与 anchor

anchor 字段至少包含：

- `nodeKey` / `flowKey`
- `turn`
- `charStart` / `charEnd`
- `before` / `after`
- `messageText`

引用作为 fork 之后的新用户消息/附件后缀发送：

- 不写 system prompt
- 不改变主对话前缀
- 每条引用都附 anchor
- 后缀说明：位置已由系统提供，不要反问用户

### 3. 文件目录与权限

- fork 子 session 的 cwd 保持主工作区
- 创建 `side_chat/<sideChatId>/`
- 后缀提示词要求所有新建、修改、草稿、成品都写在这里
- 默认仍是 DSH 当前文件权限；提示词不是硬权限
- 关闭时只删除这个目录，绝不删除主工作区（不能动除了这个目录以外的文件）
- 如果模型写到目录外，只能记录/提示，不能假装已保证全删

### 4. 关闭与左侧列表

关闭侧聊时：

1. 立即关闭右侧 tab
2. 客户端把该 sideChatId/sessionId 标记为 closed，并从左侧列表渲染中隐藏
3. 取消子 session
4. 删除 `side_chat/<id>/`
5. 删除子 session 日志、projcache、temp
6. 清理成功后移除本地 sidechat entry
7. 失败进入重试队列；下次启动继续清理

注意：

- DSH 没有正式 session 删除 API，左侧列表“立即永久消失”只能先做 UI tombstone
- 不能为了列表消失而误删主对话或主工作区

### 5. 引用 UI

侧聊问题气泡下方渲染与主对话一致的：

- 「已选文本片段 · N」chip
- 点击在消息流内展开
- hover 不透明浮层预览
- 单条 9em 内部滚动
- 多条点击全部展开，悬停整体滚动
- 宽度、层级、灰边、阴影一致

历史记录按 fork 子 session 记录和扫描，不能只写主 session。

## 旧代码清理

开工时删除/替换：

- 旧 `context.md` 构建与注入
- 旧 `prepare` 临时目录创建路径
- 旧空白 session `create` 路径
- 旧 sidechat 上下文合并逻辑
- 只为旧路径存在的测试和文档描述
- 之前创建但不再使用的子代理，可以删除；只保留本次两个验收子代理

保留：

- 主对话引用 chip
- 现有 UI 样式和滚动行为
- 必要的 marker / 持久化结构（改成 fork 字段）

旧 sidechat 数据：

- 标记为 legacy，启动时清理或忽略
- 不保留“新旧双实现”
- 不因迁移影响主对话

## 验收

### 子代理 A：美术/UI

检查：

- 侧聊问题下 chip 与主对话一致
- 点击展开、hover 预览、单条滚动、多条滚动
- 宽度、层级、灰边阴影、层级低于 composer
- 无引用不显示 chip

### 子代理 B：原理/缓存/anchor

检查：

- 确实调用 fork，不是空白 session
- 没有 `context.md` / system prompt 注入
- 主前缀条件：cwd、model、preset、工具集一致
- 引用是后缀，不是 system prompt
- 每条引用带 anchor
- 关闭清理不碰主工作区
- 左侧列表 tombstone 行为符合预期

### 自动检查

```text
node scripts/check.mjs
```

必须 `ALL CHECKS PASSED`。

## 风险与边界

1. **缓存不能保证 100%**
   - fork 只保证前缀一致
   - provider TTL、容量、模型选择仍可能让缓存失效
2. **fork 默认模型可能不是主对话模型**
   - 实现时必须确认；不一致就对齐或明确报告
3. **提示词不能保证文件不写到目录外**
   - 需要硬隔离只能上 DSH 沙箱/overlay
4. **左侧列表没有正式删除 API**
   - 先 tombstone，再做后台清理
5. **fork 子对话会显示主对话历史**
   - 这是“子对话”的预期行为；不再假装是空白侧聊

## 完成定义

- 引用侧聊、空白侧聊都走同一 fork 路径
- 主对话前缀不被插件改写
- 引用 chip 与主对话行为一致
- 关闭后目录和 session 产物被清理；左侧行不残留可见项
- 旧路径代码删除，测试通过
- 两个子代理验收 PASS
