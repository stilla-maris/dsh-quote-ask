# 引问 · dsh-quote-ask
> **1.2.0 起**：侧聊改为主对话的 fork 子对话，复用主对话前缀缓存；输出放在主工作区的 side_chat/<id>/。引用以带 anchor 的上下文消息附在 fork 前缀之后，不写 system prompt。关闭侧聊会删除该目录和子 session 产物；旧的 1.1 侧聊会被清理。


> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) Desktop 用的「引用提问」插件：在主对话里选中一段文字，右键即可**添加到下一次主对话提问**，或在右侧开一个临时侧聊——它**带着主对话上下文**回答你选中的内容，但聊天界面**不显示任何继承来的历史**；关掉标签页，侧聊的所有痕迹都会被删除。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![DSH Desktop](https://img.shields.io/badge/DeepSeek%20Harness%20Desktop-0.3.0--rc.1-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)
[![Platform](https://img.shields.io/badge/tested-Windows%2011-blue)](#兼容性)
[![Network: side-chat title only](https://img.shields.io/badge/network-side--chat%20title%20only-blue)](#数据与隐私)

![dsh-quote-ask 工作方式](docs/assets/workflow.svg)

## 为什么做这个

DSH 的主对话很长时，临时想问一个点（「这句话什么意思？」「这个接口为什么这么写？」「这里为什么不用 A 而用 B？」）通常只有两个选择：

- 直接在主线里追问：会污染主线，而且模型容易顺着原对话继续写；
- 开一个新对话：模型不知道你在说什么，得把上下文重新贴一遍。

`dsh-quote-ask` 把这中间的状态做成了一个临时侧聊：它像新对话一样干净，但模型能看到主对话和你精确选中的内容；你问完、关掉，它就从世界消失。

### 和常见侧聊插件的侧重点差异

DSH 社区已经有一些侧聊/分支对话插件，本项目的侧重点是「引用定位」和「删得干净」：

- 引用不是一段孤立文本：记录 DOM 消息节点、轮次、字符偏移、前后文和整条消息，同一个词出现多次也能锁定你选中的那一次；
- 引用管理不是只改 UI：增删都会重写送往模型的那份引用清单（侧聊写 marker、主对话写 `main-quotes` 状态文件）；已经注入进历史的引用无法改写历史，清单是后续增删的权威；
- 不做 archive：避免 DSH 的 archived-session gate 拦掉模型调用；
- 关闭后按白名单删除会话目录、日志、缓存、spill、浏览器草稿和清理凭证，主对话文件不动。

## 功能

- **选中即引用**：在主对话里选中文字 → 右键 →「在侧边聊天中提问」。
- **空白处创建侧聊**：在主对话里右键 →「创建侧边聊天」，直接开一个不带引用片段的侧聊，仍可结合主对话历史提问。除了你自己的提问气泡和输入框，整个对话区域（包括助手回答区域）都可以右键。
- **右侧栏开始界面入口**：任意对话的右侧栏开始界面（开始页）里有「侧聊」卡片；点一下就给当前对话新建一个空侧聊，并在原位把开始页换成它的标签页（和右键「创建侧边聊天」等价，不用先选中文字）。
- **系统「引用文本」开关**：默认关闭 DSH 自带的选中文字「引用文本」按钮，避免和引问右键菜单重复；在插件详情页的开关里可随时重新启用。
- **添加至对话**：同一右键菜单里的「添加至对话」把选中片段附加到主对话的**下一次提问**。主对话输入框会出现和侧聊一样的「已选文本片段」chip，可继续添加多段，悬停或点击 chip 查看引用；下一轮开始时以插件上下文消息注入（界面上是一行折叠的上下文注记，不是引用块；不改 system prompt），回答结束后自动清除。
- **提问后保留引用记录**：带引用发送的问题回答完后，问题气泡下方会保留一个圆角「已选文本片段 · N」chip；鼠标悬停会浮出不透明预览，点击则在消息流中向下展开完整列表并占据页面高度。单条过长引用在 9em 高度内滚动；点击展开时多条引用全部显示，悬停预览时多条过长则整个预览面板滚动；没有引用的问题不会显示。
- **侧聊界面完全空白**：没有继承的聊天记录，输入框在底部，和普通新对话一样；侧聊里不再叠侧聊，右键选中只追加到当前侧聊。
- **侧聊标题由模型生成**：侧聊面板上方标签页显示不带前缀的标题（新侧聊默认显示主对话标题）。第一轮回答结束后，宿主用这条侧聊自己的模型路由，根据这一轮的引用、提问与助手回答（合计截断到 4 KB）生成约 5 个词 / 10 个汉字的短标题，风格同主对话标题；会话名仍带 `侧聊·` 前缀，但 1.2.5 起侧聊不再出现在左侧列表里。模型失败或输出为空时退回旧的确定性标题（`关键词相关意图`），后续轮次不再重写，旧标题启动时自动升级一次。
- **引用精确到位置**：记录选中文字所在的 DOM 消息节点、轮次、字符偏移、前后文和整条消息文本；即使同一个词在对话里出现很多次，也不会答错位置。
- **侧聊就是主对话的 fork**：模型直接继承主对话历史并复用前缀缓存；写入边界和引用以隐藏的 model-only 上下文消息附在 fork 前缀之后，不写 `system prompt`、没有 `context.md`，聊天界面也不显示这些继承来的历史。
- **输入框里的引用 chip**：显示「已选文本片段 · N」；点开可查看每条引用，支持单条删除，面板会随窗口全屏/缩放自适应。
- **删除真的生效**：从引用面板删掉一段后，marker 与待发送列表立刻更新，下一轮模型不会再看到它（已经注入进 fork 历史的引用无法改历史，重新添加会恢复为可见引用）。
- **顶栏滚动条**：引问标签所在的多标签栏溢出时，在标签栏**顶部**出现一条细滚动条；可拖动、可点击跳转、`Shift+滚轮` 横向滚动，拖动时直接跟随指针不抖动。
- **不进左侧对话列表**：1.2.5 起侧聊 fork 带 DSH 0.3 的 `origin: 'side'`，由 DSH 原生从左侧对话列表和搜索里隐藏，主视图的当前会话行回到父对话（不使用会阻断模型调用的 archive）。隐藏只是不显示：会话、`side_chat/` 目录、marker 和右侧栏标签页都还在，只有关掉标签页才清理。1.2.5 之前建的侧聊没有 `origin`，仍会显示在左侧列表（不迁移）。
- **关闭即清理**：关闭标签页会删除该侧聊的 `side_chat/<id>/` 目录、子会话日志、projection cache、spill 和清理凭证；主对话与主工作区文件永远不被改写。
- **侧聊跨重启保留**：未关闭的 fork 侧聊在 DSH 重启后仍会恢复，标题与引用状态一起恢复；只有你关掉标签页时才会清理。`Ctrl+R` 页面刷新同样不影响。
- **只复用对话自己的模型路由**：除首轮结束后用这条侧聊的 provider/model 多请求一次标题外，插件不发起其它网络请求；没有遥测、没有额外账号。

## 快速开始（Windows）

> 当前版本仅在 **Windows 11 + DSH Desktop 0.3.0-rc.1** 上完整验证过。macOS / Linux 理论上可用，但安装路径和桌面端 CLI 位置不同，欢迎开 issue 反馈。更详细的安装、升级、排错见 [docs/installation.md](docs/installation.md)。

### 1. 下载插件

任选一种：

```powershell
git clone https://github.com/stilla-maris/dsh-quote-ask.git
```

或在 GitHub 页面点 **Code → Download ZIP**，解压（**不要**直接在压缩包里安装）。

### 2. 安装

在仓库根目录（包含本 README 和 `package.json` 的那一层）打开 PowerShell：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
```

脚本会自动查找 DSH Desktop 的安装目录，并调用它自带的 CLI 把当前目录安装到 `desktop` profile。

如果 DSH 不在默认路径，显式传入：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -DshRoot "D:\path\to\DeepSeek Harness"
```

也可以手动执行脚本里的等价命令：

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh plugin --profile desktop add "<仓库绝对路径>"
```

### 3. 重启 DSH

安装完成后**完全退出 DSH Desktop**（包括托盘里的进程），再重新打开。按 `Ctrl+R` 刷新页面不够——宿主半区和客户端模块都需要重新加载。

### 4. 试一下

1. 打开任意一个已有对话；
2. 在对话内容里选中一段文字；
3. 右键 →「在侧边聊天中提问」；
4. 右侧栏出现「侧聊 · 对话标题」，输入问题；等首轮回答结束后，标签页标题会自动换成模型生成的短标题；
5. 也可以打开右侧栏的开始界面，点「侧聊」新建一个空侧聊；
6. 回到主对话选中文字 → 右键 →「添加至对话」，主对话输入框会出现引用 chip；发下一问时模型会带上它；
7. 关掉侧聊标签页，观察左侧列表没有新增会话、主对话没有被改写。

## 卸载

在仓库根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows.ps1
```

然后完全退出并重启 DSH。卸载不会删除你的主对话；如果还有没关闭的侧聊，下次启动会自动清理。

## 安装前你需要知道

- **这是桌面端插件**：只对 DSH Desktop 生效，Web 版 / 纯 CLI 不会加载。
- **它会读取主对话内容**：侧聊是主对话的 fork 子对话，模型直接继承主对话历史（复用前缀缓存）；引用与写入目录约束以隐藏的上下文 user 消息附在 fork 前缀之后，不写 `context.md`、不改 system prompt。这些内容会随侧聊问题一起发送给模型（和你在主对话里提问时一样），请按你平时的数据边界使用。
- **侧聊标题会额外请求一次模型**：首轮回答结束后，宿主把这一轮的引用、提问和助手回答（合计上限 4096 字节、不含主对话继承历史）发给这条侧聊自己记录的 provider/model，只用来生成短标题；失败时退回确定性标题。
- **它是本地目录安装**：安装后 profile 里指向你下载的文件夹；移动或删除该文件夹会导致插件失效，重新安装即可。
- **版本锁定**：`engines.dsh` 声明 `>=0.3.0-rc.1 <0.5.0-0`（`-0` 是 semver 写法，表示连 0.5.0 的预发布版也不放行）。1.2.2 起路由鉴权交给框架，所以不再支持 0.2.x；0.4.x 已声明在范围内但未逐版验证；DSH 升到 0.5 及以上（含预览版）后插件会拒绝加载（不会拖垮 DSH），需要重新适配。
- **首次安装可能需要联网**：桌面端插件安装底层调用 pnpm；本地路径安装通常不需要下载依赖，但首次初始化 profile 可能需要网络。
- **Windows 路径含空格/中文**：脚本会处理引号；手动执行时请用双引号包住仓库路径。

## 兼容性

| 项目 | 状态 |
|---|---|
| DSH Desktop 0.3.0-rc.1（Windows 11） | ✅ 已验证 |
| DSH Desktop 其他 0.3.x / 0.4.x | ⚠️ 已声明支持，未逐版验证 |
| DSH Desktop 0.2.x | ❌ 不再支持（1.2.2 起依赖框架鉴权） |
| DSH 0.5 及以上（含预览版） | ❌ 会被 `engines` 阻止，需升级适配 |
| macOS / Linux | ⚠️ 未验证；欢迎 PR / issue |
| Web 版 / 纯 CLI | ❌ 不适用 |

## 数据与隐私

- 除侧聊标题那一次模型调用（走这条侧聊自己的 provider/model，只用本轮引用、提问、回答的截断文本）外，插件不发起其它网络请求；对话模型请求由 DSH 本身发出。
- 侧聊的模型上下文来自主对话的 fork 前缀（复用供应商前缀缓存）；隐藏的上下文 user 消息只描述写入目录与引用，不做 `system prompt` 注入。
- 关闭侧聊时删除：`side_chat/<id>/` 目录、插件 marker/journal、子会话日志、projection cache、spill、浏览器草稿、清理凭证；详见 [清理与兼容性审计](docs/cleanup-and-compatibility.md)。
- 主对话的日志和文件不会被写入或删除。
- 代码完全公开，可自行审计 `lib/index.js`（宿主）和 `lib/client/index.js`（浏览器）。

## 开发

不需要构建步骤，插件目录即产物。需要 Node.js 18+（DSH Desktop 自带 Node 也可以）。

```bash
# 语法检查 + 契约测试（不需要运行 DSH）
node scripts/check.mjs
# 或
node test/verify.mjs
```

测试覆盖：prepare/bind/fork、隐藏上下文注入、journal 两阶段清理、旧版侧聊清理、引用增删、DOM 锚点、清理安全性等。

目录：

```
dsh-quote-ask/
├─ package.json          # DSH 插件清单
├─ cordis.patch.yml      # 只插入一条 Host row，Desktop-only
├─ lib/index.js          # 宿主半区：fork 绑定、side_chat 目录、路由、上下文注入、清理
├─ lib/client/index.js   # 浏览器半区：右侧栏 tab、引用 chip、右键菜单、标题、顶部滚动条
├─ locale/               # 插件页展示文案
├─ icon.svg
├─ scripts/              # Windows 安装 / 卸载 / 检查
├─ test/verify.mjs       # 契约测试
└─ docs/                 # 安装、架构、清理与兼容性说明
```

欢迎 issue / PR；提交前请跑 `node scripts/check.mjs`。详见 [CONTRIBUTING.md](./CONTRIBUTING.md)；实现原理见 [docs/architecture.md](docs/architecture.md)，发布流程见 [RELEASING.md](./RELEASING.md)。

## 已知限制

- 侧聊是主对话的 fork：前缀缓存能不能命中取决于供应商的 TTL、容量和模型选择，插件只保证前缀一致，不能保证 100% 命中。
- fork 子会话会继承主对话历史（这是子对话的预期行为），界面里只是把它隐藏起来，模型仍然看得到。
- 侧聊标签页是唯一入口；隐藏右侧栏后需要重新打开右侧栏才能关闭它。
- 1.2.5 之前创建的侧聊没有 `origin: 'side'`，仍会显示在左侧对话列表里（不迁移）。
- 「写到 `side_chat/<id>/`」是提示词层面的软隔离，不是文件系统硬边界；如果模型写到目录外，插件不会去猜着删。
- 多个侧聊同时打开时，「添加到侧边聊天引用」作用于该主对话最新打开的侧聊。
- 如果另一个插件也接管「聊天区选中文本右键菜单」，可能出现两个菜单；目前没有配置开关。
- 清理采用「删除 + 两阶段凭证」：正常关闭约 20 秒内连凭证一起清除；DSH 崩溃/强杀时由下次启动 sweep 收尾。

## License

[MIT](./LICENSE) © dsh-quote-ask contributors

插件名称、README 与实现均为独立项目，与 DeepSeek 官方无隶属关系；DeepSeek Harness 本身遵循其各自仓库的许可证。
