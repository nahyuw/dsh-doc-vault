# 仓库约定

给在这个仓库里工作的 Agent 看的。改动代码前先读完。

## 不要自动发版

**发版必须由用户明确指示。**

「发版」指的是这些动作中的任何一个：

- 修改 `package.json` 的 `version`
- 打 `vX.Y.Z` 这样的 git tag
- 运行 `./release.sh`

即使你刚完成一个功能、测试全绿、用户说「提交吧」——那也只是提交代码，**不是发版**。
发版是独立的一步，等用户说「发版」「升个版本」「打个 tag」之类的话再动。

理由：版本号一变就是对别人宣布「有新版本」，npm 和插件市场都按它取版本，属于对外动作。

## 默认不推送

没明确说「推送 / push」就只在本地提交，不推远端。

## 约定与产物

- `client.js` 是 `build.py` 的产物，但**要提交**：安装时直接用它，不跑构建。
  改完 `src/` 或 `vendor/` 一定要重新 `python3 build.py` 再提交。
- **改了 `index.js`（Host 侧：路由、扫描、git 操作）必须重启应用才生效**；
  只改 `client.js` / 样式时刷新页面即可。混在一起改时，按前者处理。
- `src/styles.css` 会被内联进模板字符串，**不能含反引号或 `${`**，构建会报错。
- `vendor/` 下的文件是从上游复制的，改之前先看对应的 `README.md` 和许可证。

## 发版

见 [docs/RELEASE.md](docs/RELEASE.md)。

## Skills

`.agents/skills/` 是随包发布的 DSH Skill，改它们等于改产品：

- `writing-technical-docs`：通用技术写作方法（体裁、流程、自检），不绑定本仓库格式。
- `doc-vault-markdown`：本插件的渲染规范、组件语法，以及已发布仓库的分支 + PR 更新流程。

改完同步 README 的「装上写作 Skill」，并确认 `package.json` 的 `files` 仍包含 `.agents`。
