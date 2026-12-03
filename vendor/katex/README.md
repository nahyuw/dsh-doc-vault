# KaTeX（第三方，随包分发）

文档站用它渲染 Markdown 里的 LaTeX 公式。

- 上游：https://katex.org ，npm 包 `katex`，版本 **0.19.1**（2026-10 发布）
- 许可证：MIT，见同目录 `LICENSE`
- 改动：
  - `katex.min.css` 里每个 `@font-face` 的 `src` 只保留 `woff2` 一项
    （上游同时列了 `woff` 与 `ttf`）。Chromium 一律优先取 woff2，
    留着另两种格式只会多出 40 个必然 404 的请求。
  - 其余文件与上游 `dist/` 逐字节相同。

## 为什么打进包里

公式是文档站的基本排版能力，不能依赖 CDN：文档库常常在内网或离线机器上读，
而 CDN 不可达时公式会整片消失，甚至把 `$$…$$` 原样露出来。
KaTeX 的 MIT 许可证允许随包分发，只需保留许可证与版权声明。

## 体积

| 文件 | 体积 |
|---|---|
| `katex.min.js` | 约 267 KB |
| `katex.min.css` | 约 24 KB |
| `fonts/*.woff2`（20 个） | 约 296 KB |

## 怎么进到产物里

`build.py` 在构建时把 `katex.min.js` 与 `katex.min.css` 内联进 `client.js`：

- **运行时**包在 `function katexRuntime() { … }` 里，客户端只在文档真的出现公式时
  才调用一次——270 KB 的脚本不是每篇文档都该付的钱。
- **样式**里的字体引用被换成 data URI（`url(data:font/woff2;base64,…)`），
  所以页面不产生额外请求。

上游 `katex.min.js` 没有版权 banner，构建时补上了一份：

```
/*! KaTeX v0.19.1 | MIT License | https://katex.org/ */
```

KaTeX 的 MIT 许可证允许随包分发，只需保留许可证与版权声明——同目录的 `LICENSE` 就是。
