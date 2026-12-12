#!/usr/bin/env python3
"""
build.py — 组装 client.js

把教程渲染器与组件样式内联进插件，因为 Client 模块无法 require 本地文件。

    python3 build.py

输入（全部在本仓库内，无需外部目录）：
    vendor/tutorial-template/md.js      Markdown + 自定义标签渲染器
    vendor/tutorial-template/app.js     代码高亮 / 复制按钮
    vendor/tutorial-template/style.css  组件样式
    vendor/katex/katex.min.js           公式排版运行时（KaTeX）
    vendor/katex/katex.min.css          公式样式（字体已内联成 data URI）
    vendor/katex/fonts/*.woff2          公式字体
    src/styles.css                      插件自身样式（含组件样式占位符）
    src/client.src.js                   手写逻辑（含渲染器占位符）

输出：
    client.js                           已提交，安装时直接使用

占位符：
    /*__PIMD__*/        内联渲染器
    /*__KATEX_JS__*/    内联 KaTeX 运行时（调用时才执行）
    /*__KATEX_CSS__*/   内联 KaTeX 样式（字体已内联成 data URI）
    /*__COMPONENT_CSS__*/  从教程 style.css 提取并限定作用域的组件样式
    /*__STYLES__*/""    src/styles.css 的内容
"""

import base64
import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TPL = os.path.join(HERE, "vendor", "tutorial-template")
KATEX = os.path.join(HERE, "vendor", "katex")
SRC = os.path.join(HERE, "src", "client.src.js")
STYLES = os.path.join(HERE, "src", "styles.css")
OUT = os.path.join(HERE, "client.js")

PIMD_MARK = "/*__PIMD__*/"
CSS_MARK = "/*__COMPONENT_CSS__*/"
STYLES_MARK = '/*__STYLES__*/""'
KATEX_JS_MARK = "/*__KATEX_JS__*/"
KATEX_CSS_MARK = "/*__KATEX_CSS__*/"

# 需要保留的组件选择器前缀（其余样式不搬）
KEEP_PREFIXES = [
    ".ch-meta", ".codeblock", ".callout", ".table-wrap", ".figure", ".fig-",
    ".ng-", ".nd-", ".edge", ".arrow", ".quiz", ".ans", ".collapse", ".cards",
    ".hero", ".stats", ".eyebrow", ".toc", ".card",
    ".steps", ".step", ".tabs", ".tab-", ".digest", ".entry", ".timeline",
    ".img", ".dl", ".hd-anchor", ".table-wrap",
    ".footnotes", ".fn-", ".mermaid-", ".video",
]

# 这些单字符类名只在小范围内使用，允许保留
KEEP_EXACT = {".q", ".n", ".l", ".sub"}

# 纯元素选择器：表格、引用、行内语义标签。它们只在 .kb-doc 内部生效。
KEEP_TAGS = {
    "kbd", "mark", "del", "figure", "figcaption",
    "li", "input", "h4", "h5", "h6",
}


def read(path):
    if not os.path.exists(path):
        sys.exit("缺少文件：" + path)
    return io.open(path, encoding="utf-8").read()


def build_renderer():
    """把 md.js 的 IIFE 内容改造成一个返回 API 的函数体。"""
    md = read(os.path.join(TPL, "md.js"))

    # 去掉 IIFE 外壳
    start = md.index('\t/* ---------------- 基础工具 ---------------- */')
    end = md.rindex("\tglobal.PiMD = { render: render, esc: esc, inline: inline };")
    body = md[start:end]

    # 代码高亮 / 复制按钮 / 语言别名
    app = read(os.path.join(TPL, "app.js"))
    hl_start = app.index("\tconst KEYWORDS = {")
    hl_end = app.index("\tfunction initCopy(root) {")
    # initCopy 到函数结束
    tail = app[hl_end:]
    depth = 0
    end_idx = None
    for i, ch in enumerate(tail):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end_idx = i + 1
                break
    helpers = app[hl_start:hl_end] + tail[:end_idx]

    return (
        "\t\t/* ===== 由 build.py 从 vendor/tutorial-template 内联生成，请勿手改 ===== */\n"
        "\t\tconst PiMD = (function (inlineImpl) {\n"
        + body
        + "\n\n"
        + helpers
        # The preview mode renders inline markdown itself; HTML mode reuses it so
        # both read the same syntax (autolinks, strikethrough, escapes, safe HTML).
        # Guarded: the renderer is also evaluated standalone in tests, where the
        # module-level implementation does not exist and the built-in one is used.
        + "\n\n\t\t\tif (typeof inlineImpl === \"function\") inline = inlineImpl;"
        + "\n\n\t\t\treturn { render: render, esc: esc, inline: inline, highlight: highlight,"
        " normalizeLang: normalizeLang, initCopy: initCopy };\n"
        "\t\t})(typeof mdInline === \"function\" ? mdInline : null);\n"
    )



def build_css():
    """从 style.css 提取组件规则，作用域限定在 .kb-doc 内。"""
    css = read(os.path.join(TPL, "style.css"))

    # 变量表
    root_m = re.search(r":root\s*\{(.*?)\}", css, re.S)
    variables = root_m.group(1) if root_m else ""

    # 去掉注释后按规则切分
    text = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    text = re.sub(r"@keyframes[^{]*\{(?:[^{}]|\{[^{}]*\})*\}", "", text, flags=re.S)

    rules = []
    i = 0
    n = len(text)
    while i < n:
        brace = text.find("{", i)
        if brace < 0:
            break
        selector = text[i:brace].strip()
        depth = 0
        j = brace
        while j < n:
            if text[j] == "{":
                depth += 1
            elif text[j] == "}":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        body = text[brace + 1:j]
        i = j + 1

        if not selector or selector.startswith("@") or selector.startswith(":root"):
            continue

        # 只保留组件相关规则
        parts = [p.strip() for p in selector.split(",")]
        keep = []
        for part in parts:
            head = part.split()[0] if part.split() else ""
            head = head.lstrip(">+~ ")
            tag = re.match(r"^[a-z][a-z0-9]*", head)
            if (
                head in KEEP_EXACT
                or (tag and tag.group(0) in KEEP_TAGS)
                or any(head.startswith(p) for p in KEEP_PREFIXES)
            ):
                keep.append(part)
        if not keep:
            continue

        scoped = ", ".join(".kb-doc " + p for p in keep)
        rules.append("%s {%s}" % (scoped, body.strip()))

    return "\n".join(
        [
            "/* ===== 由 build.py 从 vendor/tutorial-template/style.css 生成 ===== */",
            ".kb-doc {",
            variables.strip(),
            "}",
            ".kb-doc, .kb-doc * { box-sizing: border-box; }",
            "",
        ]
        + rules
    )


def build_katex_js():
    """把 KaTeX 运行时包成一个函数：调用时才执行，不占启动时间。"""
    js = read(os.path.join(KATEX, "katex.min.js"))
    # 上游的压缩产物没有版权 banner；MIT 要求保留版权声明，这里补回去。
    banner = "/*! KaTeX v0.19.1 | MIT License | https://katex.org/ */\n"
    # 这里插的是代码而不是模板字符串，所以 KaTeX 源码里的反引号与 ${ 无妨；
    # 产物是否合法交给 node --check 判定。
    return (
        "\t\t/* ===== 由 build.py 从 vendor/katex 内联生成，请勿手改 ===== */\n"
        "\t\t/* KaTeX 是 UMD：浏览器里执行后挂在 window.katex 上。\n"
        "\t\t   放在函数里是为了不拖慢启动——只有文档真的出现公式时才调用。 */\n"
        "\t\tfunction katexRuntime() {\n"
        + banner
        + js.rstrip("\n")
        + "\n\t\t\tif (window.katex) return window.katex;\n"
        "\t\t\ttry {\n"
        "\t\t\t\tif (typeof module === \"object\" && module && module.exports\n"
        "\t\t\t\t\t&& module.exports.renderToString) return module.exports;\n"
        "\t\t\t} catch (e) { /* 没有 module 作用域，走 window.katex */ }\n"
        "\t\t\treturn null;\n"
        "\t\t}\n"
    )


def build_katex_css():
    """KaTeX 样式：字体直接内联成 data URI，页面因此不产生额外请求。"""
    css = read(os.path.join(KATEX, "katex.min.css"))
    fonts = os.path.join(KATEX, "fonts")

    def inline_font(match):
        name = match.group(1)
        path = os.path.join(fonts, name)
        if not os.path.exists(path):
            sys.exit("缺少字体：" + name)
        with open(path, "rb") as handle:
            payload = base64.b64encode(handle.read()).decode("ascii")
        return "url(data:font/woff2;base64,%s)" % payload

    css = re.sub(r"url\(fonts/([A-Za-z0-9._-]+\.woff2)\)", inline_font, css)
    if "url(fonts/" in css:
        sys.exit("vendor/katex/katex.min.css 里还有没内联的字体")
    return css


def main():
    src = read(SRC)
    styles = read(STYLES)
    renderer = build_renderer()
    component_css = build_css()
    katex_js = build_katex_js()
    katex_css = build_katex_css()

    if PIMD_MARK not in src:
        sys.exit("src/client.src.js 里缺少占位符 " + PIMD_MARK)
    if KATEX_JS_MARK not in src:
        sys.exit("src/client.src.js 里缺少占位符 " + KATEX_JS_MARK)
    if STYLES_MARK not in src:
        sys.exit("src/client.src.js 里缺少占位符 " + STYLES_MARK)
    if CSS_MARK not in styles:
        sys.exit("src/styles.css 里缺少占位符 " + CSS_MARK)
    if KATEX_CSS_MARK not in styles:
        sys.exit("src/styles.css 里缺少占位符 " + KATEX_CSS_MARK)

    # CSS 作为模板字符串内联，反引号与 ${ 必须先排除
    if "`" in styles or "${" in styles:
        sys.exit("src/styles.css 里含反引号或 ${，无法作为模板字符串内联")
    if "`" in katex_css or "${" in katex_css:
        sys.exit("vendor/katex/katex.min.css 含反引号或 ${，无法内联")

    # 组件样式与 KaTeX 样式先填进 styles.css，再整体作为一个模板字符串内联
    styles = styles.replace(CSS_MARK, component_css.rstrip("\n"))
    styles = styles.replace(KATEX_CSS_MARK, katex_css.rstrip("\n"))

    out = src.replace(PIMD_MARK, renderer.rstrip("\n"))
    out = out.replace(KATEX_JS_MARK, katex_js.rstrip("\n"))
    out = out.replace(STYLES_MARK, "`" + styles + "`")

    io.open(OUT, "w", encoding="utf-8").write(out)
    print("✓ %s" % OUT)
    print("  %d 行 · %.1f KB" % (out.count("\n") + 1, len(out.encode()) / 1024))


if __name__ == "__main__":
    main()
