# AI 精细化学习规划

基于 Next.js + Electron 的本地 AI 学习教练。支持按目标 / 书籍 / 代码仓库生成阶段计划，用苏格拉底式对话教学，并通过检测、复习、知识图谱与模拟面试形成闭环。数据保存在本地 SQLite，不依赖外部数据库。

## 界面预览

| 首页 | 首次配置 |
|:---:|:---:|
| ![首页](docs/screenshots/01-home.png) | ![首次配置](docs/screenshots/02-onboarding.png) |

| AI 教学对话 | 阶段检测 |
|:---:|:---:|
| ![AI 教学对话](docs/screenshots/03-teach-chat.png) | ![阶段检测](docs/screenshots/04-assessment.png) |

| 教学背景主题 | 导师头像 |
|:---:|:---:|
| ![教学背景主题](docs/screenshots/05-teach-theme.png) | ![导师头像](docs/screenshots/06-tutor-avatar.png) |

## 功能概览

### 建计划
- **三种来源**：学习目标 / 上传书籍 / 导入本地代码仓库
- **学习者画像**：可选学习模式与职级身份
  - 学习模式：业务 / 技术 / 业务×技术
  - 职级：初级 / 高级 / 资深（可选）
  - 熟悉度：完全不了解 / 知道一些 / 有一定研究
- **代码计划策略**：业务×技术 + 高级/有基础时，优先从**接口 / 路由 / Handler**切入，而不是从 `main` 语法热身开始
- **补充提示**：从代码或书籍生成时，可以写一段提示，告诉模型先看哪里、阶段怎么拆
- **按材料生成**：代码和书籍计划走 Pi agent loop，用列目录、读文件、搜索阅读本地内容。读完后先交一份短骨架（标题、阶段名、天数、知识点、对应文件），再按阶段单独写约 800 字导读。导读只能依据这次读到的摘录，对不上原文的阶段会重写，不会用通用教程填满
- **读取次数**：设置里可分别配置「从代码生成」「从书籍生成」「教学对话 Agent」的工具调用上限（1–80）。这是上限，模型可以提前停下来写计划。列目录、读文件、搜索各算 1 次
- **生成失败会停**：单次模型调用超过 3 分钟，或服务报忙、排队超时，就停止并显示原因，可以返回修改或再试一次。不会一直转圈，也不会自动重试把等待拖得很长

### 阶段学习
- **上次看到哪，下次就打开哪**：每个计划记住最后一次点开的阶段。已经解锁到后面的阶段时，重新进入仍停在上次那一关；窗口重新聚焦也不会被拉回最新解锁的阶段。记住的阶段后来被锁上时，才回到当前进行中的阶段
- **大纲确认门禁**：进入阶段先看可编辑大纲（目标、场景、精读文件、调用链、排除项），确认后才开始 AI 教学
- **AI 对话教学**：证据 / 推断 / 未知协议。回复里的 Markdown 表格会排成对齐的格子，文字在格子里换行；带表格的回复会把气泡拉宽，方便整表阅读
- **Agent / Chat**：代码或书籍计划可以切换。Agent 按设置里的次数继续读本地文件；Chat 只调用一次模型，不读文件。从学习目标生成的计划没有本地材料，只能用 Chat
- **Agent 被动压缩**：设置中可开启，默认关闭。使用 Pi 原生 `prepareCompaction` / `compact`，在首次模型请求及工具读取后的请求前检查上下文；接近窗口上限时生成摘要，超限时最多压缩恢复一次。作用于代码计划、书籍计划和教学 Agent 的单次运行，与手动对话压缩、按轮数自动压缩独立。摘要用于本次运行，原始教学记录继续保存在 SQLite。
- **压缩与 Agent 费用**：先在设置中为当前主模型填写真实上下文窗口与最大输出，再开启被动压缩。按「提供商 + 模型 + Base URL」分别保存输入、输出、缓存读取、缓存写入价格，单位为 **美元 / 百万 tokens**；留空表示未知，0 表示免费。Pi 使用服务商返回的各类 token 数计算估算费用。压缩跟随当前主模型，可能产生多次摘要请求，逐次计入压缩费用；正常工具循环请求单独计入 Agent 费用。设置页可查看累计和最近请求；历史保留调用当时的价格。当前账本覆盖本地读取 Agent、压缩、主监督官和观察 Agent，普通 Chat 等其他调用不包含。实际金额以服务商账单为准。
- **多维度监督官**：计划中打开监督官后，导师回复先显示，再追加独立监督结论和纠正建议，导师原回复不自动改写。设置中可配置 1–6 个观察 Agent，默认审查可信度与可行性、解法优化、逻辑与清晰性；支持开关、职责、模型（同一监督官供应商）、材料读取权限、读取次数和输出上限。最多两个观察 Agent 并行，整轮最多两分钟。子 Agent 独立审查并保存编号 Markdown 报告，主监督官必须通过工具读取报告后才能汇总；失败与证据不足明确显示。报告存放在应用数据目录的 `supervisor/<阶段ID>/<审查ID>/`，可从监督结论的链接查看。子 Agent 仅可读取当前计划材料，当前不联网验证。主监督官和观察 Agent 的请求费用分别记账；设置中可选择对应模型配置单价。
- **学习模式切换**：学习页可随时在业务 / 技术 / 业务×技术间切换
- **重新开聊**：按当前画像清空并重启本阶段教学对话
- **细粒度进度**：目标、场景、精读文件、架构理解、检测等进度项
- **业务场景练习**：讨论结束后可生成带源码引用的结论
- **服务架构视图**：代码计划可查看基于仓库文件的服务级架构（已验证 / 推断）
- **阶段检测**：通过后解锁下一阶段；也可跳过检测

### 面试
- **计划级 / 阶段级模拟面试**：友善 / 标准 / 压力三种风格
- **回答倒计时**：可选开启，默认 120 秒；以服务器收到回答时间为准
- **跨计划融合面试**：可选择 2–5 个计划合练（例如 Kafka + Redis）

### 其他
- **删除计划**：侧边栏「其他计划」在悬停后出现删除，需要再确认一次。只删除计划和它的学习记录。书籍计划会删掉应用自己保存的书稿；代码计划不会删除你的仓库
- 资料推荐、实战项目、知识图谱、间隔复习、学习洞察、导出
- 教学界面：头像固定在每条消息上方并在圆圈里居中，背景主题、重点词高亮

## 技术栈

| 层级 | 技术 |
|------|------|
| 前端 | Next.js 16 + React 19 + TypeScript + Tailwind CSS 4 |
| UI | shadcn/ui + Recharts + React Flow |
| AI | Vercel AI SDK（OpenAI / Anthropic / DeepSeek / Kimi）；代码与书籍阅读使用 Pi agent loop |
| 数据 | SQLite（better-sqlite3，本地） |
| 桌面 | Electron 43 + electron-builder |

## 环境要求

- **Node.js** >= 18（推荐 20+）
- **pnpm**（推荐）或 npm
- C/C++ 编译工具链（`better-sqlite3` 需要）
  - macOS: `xcode-select --install`
  - Windows: Visual Studio Build Tools
  - Linux: `sudo apt install build-essential python3`

## 本地安装与运行

### 1. 克隆

```bash
git clone git@github.com:QIYUEKURONG/ai-learning-planner.git
cd ai-learning-planner
```

### 2. 安装依赖

```bash
pnpm install
# 或
npm install
```

### 3. 启动

**Web**（http://localhost:3000）：

```bash
pnpm dev
```

**Electron 桌面**（端口 3456）：

```bash
pnpm electron:dev
```

### 4. 配置 AI

启动后进入设置页配置：

| 配置项 | 说明 |
|--------|------|
| LLM 提供商 | `openai` / `anthropic` / `deepseek` / `kimi` |
| API Key | 对应提供商密钥 |
| Base URL | 自定义 API 地址（可选） |
| 模型 | 模型名称（可选） |
| Tavily API Key | 增强资源搜索（可选） |
| 重点词下划线高亮 | 教学对话强调效果（默认开启） |
| Pi 读取上限 | 代码计划、书籍计划、教学 Agent 各自的工具调用上限 |

## 构建桌面应用

打包并安装到 `/Applications`：

```bash
pnpm electron:desktop
```

产物：

- `dist/mac-arm64/精细化AI规划.app`
- `/Applications/精细化AI规划.app`

仅打包到 `dist/`：

```bash
pnpm electron:build
```

Web 生产构建：

```bash
pnpm build
pnpm start
```

## 推荐使用路径（代码仓库学习）

1. 新建计划 → 选择本地代码路径
2. 选择 **业务×技术**，职级选 **高级**（或按真实水平选择）
3. 确认计划后进入阶段 → 先调整/确认大纲
4. 开始 AI 教学：优先做接口与业务链路分析
5. 需要换切入方式时，可切换学习模式或点「重新开聊」
6. 查看「服务架构」、完成场景练习与阶段检测
7. 需要合练多个技术栈时，使用「跨计划面试」

## 项目结构

```
├── src/
│   ├── app/                      # 页面 + API
│   │   ├── interview/multi/      # 跨计划面试
│   │   ├── plan/[id]/            # 计划主界面 / 架构 / 面试
│   │   └── api/                  # outline / progress / scenarios / architecture / interview
│   ├── components/
│   │   ├── stage-outline-gate.tsx
│   │   ├── stage-progress-panel.tsx
│   │   ├── stage-scenarios-panel.tsx
│   │   ├── learning-mode-switcher.tsx
│   │   ├── interview-countdown.tsx
│   │   └── teach-chat.tsx
│   ├── db/                       # schema + queries（含 schema v3）
│   └── lib/
│       ├── pi-agent.ts           # 只读工具的 Pi agent loop
│       ├── llm-error.ts          # 模型超时、忙碌、排队的用户可读说明
│       ├── markdown-tables.ts    # 教学回复里的表格整理
│       ├── source-agent.ts       # 代码 / 书籍：骨架 + 分阶段导读
│       ├── local-source.ts       # 本地材料路径与书籍目录
│       ├── prompt-composer.ts    # 教学模式 / 职级 / 证据协议
│       ├── source-selector.ts    # 确定性源码选择
│       ├── outline-*.ts          # 大纲生成与校验
│       ├── architecture-scanner.ts
│       └── interview-*.ts
├── electron/main.js
├── docs/screenshots/
├── data/                         # 开发期 SQLite
└── scripts/                      # standalone 准备 / 安装到 Applications
```

## 数据存储

- **开发模式**: `./data/learning-planner.db`
- **Electron 打包后（macOS）**: `~/Library/Application Support/ai-learning-planner/data/`
- 桌面应用和 `pnpm dev` 用的是两份数据库。装到 `/Applications` 后，历史计划和 API Key 在上面的 Application Support 目录里
- 全部本地存储，无需外部数据库

## 说明

- 旧计划在迁移后可继续使用；新解锁阶段会要求确认大纲
- Agent 模式只对带本地代码或书籍的计划开放。学习目标计划没有可读目录，教学对话保持 Chat
- 重新打包桌面应用不会覆盖 Application Support 里的数据库
- 「业务×技术 + 高级」的接口优先策略主要影响**新生成的代码计划**与**重新开聊后的教学对话**
- 面试倒计时为练习节奏工具，不保证防作弊；以服务器收到回答的时间为准
