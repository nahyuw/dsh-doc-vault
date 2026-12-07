#!/usr/bin/env python3
"""
build.py — 组装 client.js

把教程渲染器与组件样式内联进插件，因为 Client 模块无法 require 本地文件。

    python3 build.py

输入（全部在本仓库内，无需外部目录）：
    vendor/tutorial-template/md.js      Markdown + 自定义标签渲染器
    vendor/tutorial-template/app.js     代码高亮 / 复制按钮
    vendor/tutorial-template/style.css  组件样式
    src/styles.css                      插件自身样式（含组件样式占位符）
    src/client.src.js                   手写逻辑（含渲染器占位符）

输出：
    client.js                           已提交，安装时直接使用

占位符：
    /*__PIMD__*/        内联渲染器
    /*__COMPONENT_CSS__*/  从教程 style.css 提取并限定作用域的组件样式
    /*__STYLES__*/""    src/styles.css 的内容
"""

import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TPL = os.path.join(HERE, "vendor", "tutorial-template")
SRC = os.path.join(HERE, "src", "client.src.js")
STYLES = os.path.join(HERE, "src", "styles.css")
OUT = os.path.join(HERE, "client.js")

PIMD_MARK = "/*__PIMD__*/"
CSS_MARK = "/*__COMPONENT_CSS__*/"
STYLES_MARK = '/*__STYLES__*/""'

# 需要保留的组件选择器前缀（其余样式不搬）
KEEP_PREFIXES = [
    ".ch-meta", ".codeblock", ".callout", ".table-wrap", ".figure", ".fig-",
    ".ng-", ".nd-", ".edge", ".arrow", ".quiz", ".ans", ".collapse", ".cards",
    ".hero", ".stats", ".eyebrow", ".toc", ".card",
]

# 这些单字符类名只在小范围内使用，允许保留
KEEP_EXACT = {".q", ".n", ".l", ".sub"}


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
            if head in KEEP_EXACT or any(head.startswith(p) for p in KEEP_PREFIXES):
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


def main():
    src = read(SRC)
    styles = read(STYLES)
    renderer = build_renderer()
    component_css = build_css()

    if PIMD_MARK not in src:
        sys.exit("src/client.src.js 里缺少占位符 " + PIMD_MARK)
    if STYLES_MARK not in src:
        sys.exit("src/client.src.js 里缺少占位符 " + STYLES_MARK)
    if CSS_MARK not in styles:
        sys.exit("src/styles.css 里缺少占位符 " + CSS_MARK)

    # CSS 作为模板字符串内联，反引号与 ${ 必须先排除
    if "`" in styles or "${" in styles:
        sys.exit("src/styles.css 里含反引号或 ${，无法作为模板字符串内联")

    # 组件样式先填进 styles.css，再整体作为一个模板字符串内联
    styles = styles.replace(CSS_MARK, component_css.rstrip("\n"))

    out = src.replace(PIMD_MARK, renderer.rstrip("\n"))
    out = out.replace(STYLES_MARK, "`" + styles + "`")

    io.open(OUT, "w", encoding="utf-8").write(out)
    print("✓ %s" % OUT)
    print("  %d 行 · %.1f KB" % (out.count("\n") + 1, len(out.encode()) / 1024))


if __name__ == "__main__":
    main()
