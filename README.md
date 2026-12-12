# 文档站 · Doc Vault

一个 DeepSeek Harness（DSH）插件：把一堆 Markdown 文档变成**可以像文档站一样浏览的知识库**。

关联一个本地目录或 GitHub 仓库，插件扫描其中的文档：Markdown 有左侧章节导航、教程风格组件渲染，以及 Site / Markdown / RAW 三种阅读方式；代码、JSON、配置等非 Markdown 文件也能从目录选择框打开，只提供 RAW。

```
┌─────────────┬──────────────────────────────────────────┐
│ 目录   27 章 │  Ch.1 Agent 的六层抽象                    │
│             │  ┌── Part 0 · 心智模型的锚点  阅读 12 分钟 ┐│
│ ▌Ch.0 为什么 │                                          │
│ ▌Ch.1 六层 ▸ │  1.1 六层总览                             │
│  ├ 1.1 总览  │  ┌ 架构图谱：点击节点展开展开说明 ┐         │
│  ├ 1.2 切分  │  │ L5 交互  ● 人类介入            │         │
│  └ 1.3 耦合  │  │ L4 上下文 ● token 预算 …        │         │
│  Ch.2 术语  │  └───────────────────────────────┘         │
│  Ch.3 …     │  ▸ 一条贯穿全教程的主线（提示框）           │
└─────────────┴──────────────────────────────────────────┘
```

## 特性

- **两种来源，随时切换**：本地目录 / GitHub 仓库（公开私有同一种，默认用 Access Token 认证，也可切回 Deploy Key）。切换时各自的配置互不覆盖。
- **三种阅读方式**，同一份源文件：
  - **Site** —— 按教程风格渲染，支持自定义标签（hero、统计行、目录卡片、提示框、架构图谱、自测题、卡片组）
  - **Markdown** —— 纯 Markdown 预览，自定义标签被剥离，正文一字不丢
  - **RAW** —— 原始文件内容
- **任意文件可浏览**：目录选择框列出仓库里的所有文件；非 Markdown 文件只有 RAW 视图（二进制文件显示文件大小与占位提示），修订、大纲、章节导航等 Markdown 功能不出现
- **Markdown 原生语法全覆盖**（两种预览都支持）：ATX / Setext 标题、围栏与缩进代码块、嵌套引用与列表、任务列表、表格、分隔线、链接引用定义、行内 / 引用式 / 自动链接、图片、删除线、硬换行、反斜杠转义
- **LaTeX 公式直接排版**：`$$…$$` 块级公式与 `$…$` 行内公式交给内置的 KaTeX 排版，KaTeX 随插件离线分发（内联进产物、字体内嵌），不依赖 CDN、不发额外请求。代码围栏与行内代码里的 `$` 不会被当成公式；公式写错只红这一条，不牵连整篇文档
- **原始 HTML 走白名单**：只放行 `kbd`、`details`、`br` 这类安全标签，事件属性与 `javascript:` 链接一律剥掉
- **章节导航只来自 Markdown 原生 `#` / `##`**：一级条目 = `#` 标题，二级条目 = `##` 标题并跟随当前章展开；`###` 及更深只作为正文小标题。文件开头的第一个 `#` 是文档标题，不算一章：左栏把它单列在章节列表上方，Site 模式把它渲染成比章节更大的页面大标题。不依赖任何自定义标签。
- **Finder 风格多级目录选择器**，只显示相对路径；放不下的文件名悬停即显示全名。
- **阅读进度不丢**：切到别的面板再回来，还在原来那一章、原来那一段的滚动位置；换一篇文档会各记各的。位置存在浏览器本地，重载页面也在。
- **自动刷新可关**：默认每 30 秒问一次远端 head（可在设置里改 10/30/60/120 秒或关闭），发现新提交才拉取；右上角刷新图标在本地目录 / Access Token 模式下始终可用（Deploy Key 模式下这个位置是提交按钮）。更新过程中保持当前文档打开，扫描/同步的短暂空窗不会把读者踢回空白页。
- **仓库同步**用浅克隆。默认用 **Access Token** 走 HTTPS：token 存在本机 `~/.dsh-doc-vault/token`（权限 0600），配置里只有认证方式，页面只显示掩码。也可以切回 **Deploy Key**：私钥不离开本机，页面只显示指纹和复制按钮。旧配置没填 token 时会自动回退到 Deploy Key / gh。
- **一篇文章一个会话**：每篇文章有自己的会话；修订、解释、追问都是这个会话里的轮次，关掉页面或切走再回来，上下文还在。会话不会出现在左侧栏，只能在文档站的「工作」抽屉里检索并跳转。
- **划词解释与追问**：Site 模式下选中正文，右键弹出「解释 / 追问 / 修订 / 复制」。解释和追问共用一个对话框：弹窗流式展示回答，底部有模型选择和输入框；回答完可以继续追问，解释之后也能直接接着问。选段、章节和上下文会一起发给模型。
- **修订**：右上角「修订」输入要求，接着在文章自己的会话里把活交给模型 —— 它自己读文档站规则与文档库约定、改文件、跑校验、按仓库流程提交；文档站不做 diff 预览，也不再代替你提交。修订弹窗会列出这篇文章已有的修订 / 解释 / 追问历史，并有「打开会话」按钮直接跳进去。
- **Deploy Key 手动提交**：该模式下刷新按钮变成提交按钮，本地有未提交改动时按钮右上角出现红点；点击后生成索引、提交、fetch + rebase 后推送 `main`。提交说明按改动文件自动生成，rebase 冲突会保留本地提交并提示手动解决。
- **新建文档**：点击目录打开选择器，右上角的蓝色加号打开新建弹窗；只填一个写作要求，剩下的（文件名、标题、frontmatter、写入与提交）都由会话里的模型按规范完成。
- **写作在文章会话里完成**：新建文档会开一个新会话，之后的修订继续用这篇文章的会话；工作目录就是文档根目录。消息里只给任务和「先读 `.agents/AGENTS.md`」的入口，规范由会话按文档站说明 → 插件 Skill → 文档库 AGENTS 的顺序自己加载，不把正文抄进提示词。关掉页面、切到别的会话也会继续跑完。
- **右上角「工作」**：点开后右侧抽屉按文章归并文档站的工作（新建 / 修订、文档、状态、时间、累计次数），支持按文档名或路径搜索；点一条直接跳到这篇文章的会话。正在跑的会话也会列出来，空闲后状态自动变成「已完成」。刚发起的工作会自动弹出这个抽屉并高亮那一条。

## 安装

### 方式一：输入 npm 包名（推荐）

**插件 → 添加插件**，直接输入包名：

```
dsh-doc-vault
```

已发布到 [npm](https://www.npmjs.com/package/dsh-doc-vault)，版本固定、安装最快，不需要 git。

命令行等价：

```sh
dsh plugin --profile desktop add dsh-doc-vault
```

### 方式二：从 GitHub 安装

想跟随最新提交（或某个具体提交）时用这个。**插件 → 添加插件**，填仓库地址：

```
https://github.com/nahyuw/dsh-doc-vault
```

三种写法等价：`https://github.com/nahyuw/dsh-doc-vault`、
`git+https://github.com/nahyuw/dsh-doc-vault.git`、`github:nahyuw/dsh-doc-vault`。

> 固定版本：`git+https://github.com/nahyuw/dsh-doc-vault.git#<commit>`。
> 不带提交号的写法跟随默认分支的最新提交。

### 方式三：本地目录

把仓库克隆到本地，在 **插件 → 添加插件** 里选这个目录：

```sh
git clone https://github.com/nahyuw/dsh-doc-vault.git
dsh plugin --profile desktop add ./dsh-doc-vault
```

改动代码后重新跑 `python3 build.py` 生成 `client.js`，再在插件页刷新即可生效；只改 `index.js`（Host 半边）时，需要重新加载插件或重启 DSH。

## 配置

配置在**全局设置**里（左下角头像 →「设置」→「文档站」），不在插件页面内。

| 配置项 | 说明 |
|---|---|
| 来源类型 | 本地目录 / GitHub 仓库，二选一 |
| 本地目录 | 用内置目录选择器挑选；也可在插件顶栏临时浏览别的目录，**不会改动默认目录** |
| GitHub 仓库 | 填仓库 URL（公开私有都行，`.../tree/main` 也认） |
| 仓库授权 | 默认填 **Access Token**：GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens，只授权这个仓库，Contents 与 Pull requests 都选 Read and write。也可切回 Deploy Key：把公钥加到仓库的 Deploy keys，需要写入再勾 Allow write access；这一模式只适合私人仓库、单人更新，改动需手动点提交按钮推送 |

设置页的「GitHub 认证」里有同样的步骤和创建入口；保存 token 时会先校验账号和仓库权限，通过后才写盘。

划词解释和修订共用一个模型选择（默认是当前 profile 的默认模型，选择会记住）；模型不可用时，弹窗会显示 provider 返回的错误。提交方式由认证方式决定，并写进发给会话的任务里：Access Token 走分支 + PR + 合并，Deploy Key 只改本地 `main`、由页面提交按钮推送。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/TAGS.md](docs/TAGS.md) | **自定义标签完整语法参考**（每个标签的模板、属性、真实用例） |
| [docs/DETAIL.md](docs/DETAIL.md) | 插件功能细节与实现说明 |
| [docs/RELEASE.md](docs/RELEASE.md) | **发版流程**：改索引、两次提交、常见坑 |
| [.agents/skills/](.agents/skills/) | 六个写作 Skill：`writing-technical-docs`（通用技术写作）、`doc-vault-markdown`（本插件渲染规范与仓库更新流程）、`research-report`（调研主题 / 项目深挖写成报告）、`repo-teardown`（下沉源码取证）、`tutorial`（把教程写深）、`paper-guide`（精读论文写成导读） |

## 装上写作 Skill

`.agents/skills/` 下有六个 DSH Skill：

| Skill | 管什么 |
|---|---|
| `writing-technical-docs` | 通用技术写作：体裁判定、组织章节、来源与文体自检。不绑定任何仓库格式。 |
| `doc-vault-markdown` | 本插件的渲染规范、组件语法，以及已发布仓库的分支 + PR 更新流程。 |
| `research-report` | 调研一个主题或深挖一个项目，写成带出处、带判断的报告：立检索问题 → 采集筛选 → 交叉验证 → 深度预算与大纲修订 → 四种骨架（速览 / 综述 / 对比 / 项目深挖）成文。**按需加载**：只在用户要「调研 / 研究某个主题 / 深挖某个项目」时才读。 |
| `repo-teardown` | 下沉到一个 GitHub 仓库的源码里取证：画像卡 → 五方向并行读码 → 架构七问 → 扩展点与二开路线，每条结论带「文件:行号 @ commit」；成文交 `research-report`。**按需加载**：只在要读源码时才读。 |
| `tutorial` | 把教程写深：先按读者能力倒推步骤，每步一个动作，再用「用 → 看 → 改」讲清内部发生了什么、改个参数会怎样。**按需加载**：只在用户要写教程 / 上手指南时才读。 |
| `paper-guide` | 精读一篇论文并写成导读：两层结构（初见印象 + 精读对照块）、原文锚点与三色标签、翻译纪律、论文导读的落库约定。**按需加载**：只在用户要「精读 / 导读 / 解析一篇论文」时才读。 |

它们放在仓库的 `.agents/skills/` 下 —— 这是 DSH 会扫描的项目技能目录，
**在本仓库里开会话时自动就能看到**，不需要复制。

文档站自己开会话时不会把这些内容抄进提示词：消息里只写「先读
[`.agents/AGENTS.md`](.agents/AGENTS.md)」，由它指引会话去读前两个 Skill、
再读文档库自己的 `AGENTS.md`；后三个按任务需要再加载。改技能或改这份说明，下一次发起的工作就生效。

`.agents/AGENTS.md` 是**每次必读**的入口，所以只放「选择与底线」：一张体裁速查表
（读者要什么 / 什么时候选它 / 前期研究与产出）和六条任何体裁都要守的底线
（主张可带走、断言可核对、事实与判断分开、人称、标题层级、不留空节）。各 Skill 只带
任务特有的部分。

要在别的项目里用，把需要的目录复制到那个项目的技能根：

```bash
cp -R .agents/skills/writing-technical-docs <你的项目>/.agents/skills/
cp -R .agents/skills/doc-vault-markdown <你的项目>/.agents/skills/
cp -R .agents/skills/repo-teardown <你的项目>/.agents/skills/
cp -R .agents/skills/research-report <你的项目>/.agents/skills/
cp -R .agents/skills/tutorial <你的项目>/.agents/skills/
cp -R .agents/skills/paper-guide <你的项目>/.agents/skills/
# 或者放到全局：~/.dsh/skills/
```

## 发版

```sh
./release.sh 1.1.1 -m "feat: 这次改了什么" --push
```

一条命令完成：构建 → 改版本 → 提交 → 打 tag → 推送。

**发版是独立的一步，改完功能正常提交推送即可，不要顺手改版本号。** 版本号一变就是对外宣布
「有新版本」，细节见 [docs/RELEASE.md](docs/RELEASE.md)。

## 开发

`client.js` 是**构建产物**，已提交，安装时直接使用。修改源码后需要重新构建：

```
src/client.src.js     手写逻辑
src/styles.css        插件自身样式
vendor/tutorial-template/   内联进产物的教程渲染器（md.js / app.js / style.css）
vendor/katex/         内联进产物的公式排版运行时（KaTeX，MIT）
build.py              组装
client.js             产物（勿手改）
```

```bash
python3 build.py        # 生成 client.js
node --check client.js  # 语法检查
```

Client 模块不能 `require` 本地文件，所以渲染器与样式必须在构建时内联为单个文件。`src/styles.css` 里不能出现反引号或 `${`（它会被作为模板字符串内联，构建脚本会检查）。

## 许可

MIT
