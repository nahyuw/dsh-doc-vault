/**
 * Knowledge Base — Client half.
 *
 * Adds a "文档站" entry to the sidebar panel list and a matching central page
 * that lists Markdown files from the Host-scanned roots. The page carries its
 * own settings drawer for adding a local directory or a GitHub repository.
 */

window.__ModuleLoader__.load({
	id: "dsh-doc-vault",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React;

		const API = "/doc-vault";
		const PANEL_ID = "knowledge";
		const NS = "doc-vault";
		/** Markdown files get the rendered views; every other file is RAW only. */
		const MARKDOWN_FILE = /\.(md|markdown|mdx)$/i;

		/*__PIMD__*/

		/* ---------------------------------------------------------------
		   公式渲染
		   --------------------------------------------------------------- */

		/*__KATEX_JS__*/

		/**
		 * KaTeX 的运行时。270 KB 的脚本不是每篇文档都该付的钱，
		 * 所以只在文档里真的出现公式时才执行一次。
		 */
		const KATEX = { state: "idle", instance: null };

		/** 公式在 Markdown 里的占位符：渲染前后都不该被改写。 */
		const MATH_MARK = "KBMATH";

		/**
		 * 把 Markdown 里的公式抠出来，换成占位符。
		 *
		 * 抠在渲染之前、补在渲染之后：Markdown 渲染器不认识 TeX，
		 * 等渲染完再找 `$` 就分不清正文、代码围栏与行内代码了。
		 * 代码里的 `$` 一律原样留着——文档里贴一段 shell 提示符是常事。
		 */
		function extractMath(markdown) {
			const items = [];
			const text = String(markdown == null ? "" : markdown).replace(/\r\n?/g, "\n");
			// 代码围栏整段跳过：围栏里的 $ 是代码，不是公式。
			const fenceRe = /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[^\n]*(?=\n|$)/g;
			let out = "";
			let last = 0;
			let match;
			while ((match = fenceRe.exec(text)) !== null) {
				out += scanMath(text.slice(last, match.index), items);
				out += match[0];
				last = match.index + match[0].length;
			}
			out += scanMath(text.slice(last), items);
			return { text: out, items };
		}

		/** 在一段正文里找公式：块级 `$$…$$` 与行内 `$…$`。 */
		function scanMath(text, items) {
			let out = "";
			let i = 0;
			const n = text.length;

			while (i < n) {
				const ch = text[i];

				// 行内代码：整段原样保留。
				if (ch === "`") {
					const run = /^`+/.exec(text.slice(i))[0].length;
					const close = text.indexOf("`".repeat(run), i + run);
					const end = close >= 0 ? close + run : i + run;
					out += text.slice(i, end);
					i = end;
					continue;
				}

				// 转义的 \$ 是字面量，不是公式的起点。
				if (ch === "\\" && text[i + 1] === "$") {
					out += "$";
					i += 2;
					continue;
				}

				// 转义的反斜杠：两个一起吃掉，别让它后面的 $ 被当成公式。
				if (ch === "\\" && text[i + 1] === "\\") {
					out += "\\\\";
					i += 2;
					continue;
				}

				// 块级公式：$$ … $$，可以跨行。
				if (ch === "$" && text[i + 1] === "$") {
					const close = text.indexOf("$$", i + 2);
					if (close < 0) {
						out += text.slice(i);
						break;
					}
					items.push({ tex: text.slice(i + 2, close).trim(), display: true });
					out += MATH_MARK + (items.length - 1) + "END";
					i = close + 2;
					continue;
				}

				// 行内公式：$…$，不跨行。
				if (ch === "$") {
					const close = findInlineMathEnd(text, i);
					if (close < 0) {
						out += ch;
						i += 1;
						continue;
					}
					items.push({ tex: text.slice(i + 1, close).trim(), display: false });
					out += MATH_MARK + (items.length - 1) + "END";
					i = close + 1;
					continue;
				}

				out += ch;
				i += 1;
			}

			return out;
		}

		/**
		 * 找行内公式的收尾 `$`。
		 *
		 * 收尾的 $ 前面不能是空白、后面不能是数字：否则「值 $5 和 $6 两种」
		 * 会被当成一个公式。正文里的数学很少带空格，靠这两条就够分开。
		 */
		function findInlineMathEnd(text, start) {
			const next = text[start + 1];
			if (!next || /\s/.test(next)) return -1;
			for (let i = start + 1; i < text.length; i += 1) {
				const ch = text[i];
				if (ch === "\n") return -1;
				if (ch !== "$") continue;
				if (i === start + 1) continue;
				if (/\s/.test(text[i - 1])) continue;
				if (/[0-9]/.test(text[i + 1] || "")) continue;
				return i;
			}
			return -1;
		}

		/** 把占位符换回公式：KaTeX 到位就用它排版，没到位先摆出原文。 */
		function restoreMath(html, items) {
			if (!items || !items.length) return html;
			let out = String(html);
			// 独占一行的块级公式：连同包住它的 <p> 一起换掉，
			// 否则块级元素会被塞进段落里。
			out = out.replace(
				/<p>\s*(KBMATH(\d+)END)\s*<\/p>/g,
				(all, mark, index) => {
					const item = items[Number(index)];
					if (!item || !item.display) return all;
					return mathHtml(item, true);
				}
			);
			// 其余按行内公式处理。
			out = out.replace(/KBMATH(\d+)END/g, (all, index) => {
				const item = items[Number(index)];
				if (!item) return all;
				return mathHtml(item, false);
			});
			return out;
		}

		/** 一条公式的 HTML。写错的公式只红这一条，不牵连整篇文档。 */
		function mathHtml(item, display) {
			const tex = String(item.tex || "");
			const katex = ensureKatex();
			if (!katex) {
				// KaTeX 起不来：先把原文摆出来，别让页面空一拍。
				return (
					'<span class="kb-math-pending' + (display ? " kb-math-block" : "") + '">' +
					PiMD.esc(tex) +
					"</span>"
				);
			}
			try {
				const html = katex.renderToString(tex, {
					displayMode: display,
					// 公式写错时显示原文加提示，而不是抛异常。
					throwOnError: false,
					strict: false,
					trust: false,
				});
				return display
					? '<div class="kb-math-block">' + html + "</div>"
					: '<span class="kb-math-inline">' + html + "</span>";
			} catch (error) {
				return '<span class="kb-math-error">' + PiMD.esc(tex) + "</span>";
			}
		}

		/**
		 * 第一次用到公式时才把 KaTeX 跑起来。
		 *
		 * 运行时随插件内联（build.py 把 vendor/katex 塞进产物），
		 * 所以这里不发任何请求：页面因此不依赖 CDN，离线也能排公式。
		 */
		function ensureKatex() {
			if (KATEX.state === "ready") return KATEX.instance;
			if (KATEX.state === "failed") return null;
			KATEX.state = "loading";
			try {
				const instance = katexRuntime();
				if (instance && typeof instance.renderToString === "function") {
					KATEX.instance = instance;
					KATEX.state = "ready";
					return instance;
				}
			} catch (error) {
				// 起不来就退回原文显示，不打断阅读。
			}
			KATEX.state = "failed";
			return null;
		}

		/* ---- 本地媒体：把文档里的相对路径改写成 /media?path= ---- */
		function dirOf(value) {
			const text = String(value || "").replace(/\\/g, "/");
			const cut = text.lastIndexOf("/");
			return cut > 0 ? text.slice(0, cut) : "/";
		}

		function joinFsPath(base, rel) {
			const parts = String(base + "/" + rel).split("/");
			const out = [];
			for (const part of parts) {
				if (!part || part === ".") continue;
				if (part === "..") out.pop();
				else out.push(part);
			}
			const drive = /^[A-Za-z]:$/.test(out[0] || "") ? out.shift() + "/" : "/";
			return drive + out.join("/");
		}

		function mediaUrl(src, docPath, rootPath) {
			const value = String(src || "").trim();
			if (!value) return src;
			// 绝对地址、data URI、协议相对、页内锚点：原样保留
			if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(value)) return value;
			const clean = value.replace(/\\/g, "/");
			const abs = clean.startsWith("/")
				? joinFsPath(rootPath, clean.slice(1))
				: joinFsPath(dirOf(docPath), clean);
			return API + "/media?path=" + encodeURIComponent(abs);
		}

		function rewriteMedia(html, docPath, rootPath) {
			if (!html || !docPath || !rootPath) return html;
			return String(html).replace(
				/(<(?:img|video|source|audio|track)\b[^>]*?\s(?:src|poster)=")([^"]*)(")/g,
				(m, head, src, tail) => head + mediaUrl(src, docPath, rootPath) + tail
			);
		}

		/** 站点视图渲染一段 Markdown：公式先抠出来，排完再补回去。 */
		function mdRenderSite(markdown, options) {
			const { text, items } = extractMath(markdown);
			return restoreMath(PiMD.render(text, options), items);
		}

		/* ---------------------------------------------------------------
		   Mermaid：文档里出现 mermaid 围栏时才注入运行时。

		   运行时不进 client.js（3.4MB），由 Host 的 /asset/mermaid.js 提供；
		   浏览器缓存住，同一台机器只下载一次。
		   --------------------------------------------------------------- */
		function loadMermaidRuntime() {
			if (window.__kbMermaidRuntime) return window.__kbMermaidRuntime;
			window.__kbMermaidRuntime = new Promise((resolve, reject) => {
				const script = document.createElement("script");
				script.src = API + "/asset/mermaid.js";
				script.async = true;
				script.onload = () => {
					try {
						if (!window.mermaid) throw new Error("mermaid 未注册");
						window.mermaid.initialize({
							startOnLoad: false,
							securityLevel: "strict",
							theme: "base",
							fontFamily: "inherit",
							themeVariables: {
								primaryColor: "#f4efe7",
								primaryTextColor: "#2e2a24",
								primaryBorderColor: "#a9a094",
								lineColor: "#a9a094",
								secondaryColor: "#ece5d9",
								tertiaryColor: "#fffdf9",
								noteBkgColor: "#ece5d9",
								noteTextColor: "#2e2a24",
								fontSize: "14px",
							},
						});
						resolve(window.mermaid);
					} catch (e) {
						reject(e);
					}
				};
				script.onerror = () => reject(new Error("mermaid 运行时加载失败"));
				document.head.appendChild(script);
			});
			return window.__kbMermaidRuntime;
		}

		/** 把页面里的 mermaid 代码块换成图；源码收进折叠块，随时可查。 */
		async function renderMermaid(root) {
			if (!root || !root.querySelectorAll) return;
			const codes = Array.prototype.slice.call(root.querySelectorAll('code[data-lang="mermaid"]'));
			if (!codes.length) return;
			let mermaid = null;
			try {
				mermaid = await loadMermaidRuntime();
			} catch (e) {
				return;
			}
			let seq = 0;
			for (const code of codes) {
				const block = code.closest ? code.closest(".codeblock") : null;
				if (!block || block.dataset.mmd === "1") continue;
				block.dataset.mmd = "1";
				const source = code.textContent || "";
				const wrap = document.createElement("div");
				wrap.className = "mermaid-block";
				const figure = document.createElement("div");
				figure.className = "mermaid-figure is-loading";
				figure.textContent = "正在渲染图表…";
				wrap.appendChild(figure);

				const details = document.createElement("details");
				details.className = "mermaid-src";
				const summary = document.createElement("summary");
				summary.textContent = "查看源码";
				details.appendChild(summary);
				block.parentNode.insertBefore(wrap, block);
				details.appendChild(block);
				wrap.appendChild(details);

				try {
					const id = "kb-mmd-" + Date.now().toString(36) + "-" + seq;
					seq += 1;
					const out = await mermaid.render(id, source);
					figure.innerHTML = out && out.svg ? out.svg : "";
					figure.className = "mermaid-figure is-ready";
				} catch (e) {
					figure.className = "mermaid-figure is-error";
					figure.textContent = "图表渲染失败：" + (e && e.message ? e.message : e);
				}
			}
		}

		/** Markdown 视图渲染一段 Markdown：同一套公式语法。 */
		function mdRenderPlain(markdown, refs) {
			const { text, items } = extractMath(markdown);
			return restoreMath(renderPlainMarkdown(text, refs), items);
		}

		/* ---------------------------------------------------------------
		   Tag helpers
		   --------------------------------------------------------------- */

		/* Container tags whose inner content survives in plain Markdown mode. */
		const CONTAINER_TAGS = [
			"hero", "stats", "toc", "callout", "collapse", "quiz",
			"figure", "cards", "answer",
			"steps", "tabs", "digest", "entry", "timeline",
		];

		/**
		 * Remove our own markers so a plain Markdown preview keeps the prose but
		 * loses the tutorial chrome. Content inside a container tag is kept.
		 */
		/* Strip every frontmatter block. Line-based and fence-aware, so a YAML
		   example inside a code fence is never mistaken for frontmatter, and
		   only `key: value` lines between the --- rules count as one. */
		function stripFrontmatterBlocks(text) {
			const lines = String(text).split("\n");
			const out = [];
			let inFence = false;
			let i = 0;
			while (i < lines.length) {
				const line = lines[i];
				if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
				const blankBefore = i === 0 || !lines[i - 1].trim();
				if (!inFence && blankBefore && line.trim() === "---") {
					// Scan to the closing fence instead of insisting every line be a
					// key: `scope: |-` and friends carry multi-line values, and
					// stopping at the first such line left the whole block in the body.
					const head = lines[i + 1];
					if (head && /^[A-Za-z_][\w-]*:\s*/.test(head)) {
						let j = i + 1;
						let closed = -1;
						while (j < lines.length) {
							if (lines[j].trim() === "---") {
								closed = j;
								break;
							}
							// A heading or a fence means this was not frontmatter.
							if (/^\s*#{1,6}\s/.test(lines[j]) || /^\s*(```|~~~)/.test(lines[j])) break;
							j++;
						}
						if (closed > i + 1) {
							i = closed + 1;
							continue;
						}
					}
				}
				out.push(line);
				i++;
			}
			return out.join("\n");
		}

		/**
		 * Read the document's own frontmatter into fields.
		 *
		 * A merged file carries one block per chapter; the first one describes the
		 * document, so that is the one used for the header.
		 */
		function parseFrontmatter(text) {
			const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
			if (!lines.length || lines[0].trim() !== "---") return null;
			let end = -1;
			for (let i = 1; i < lines.length; i += 1) {
				if (lines[i].trim() === "---") {
					end = i;
					break;
				}
			}
			if (end < 2) return null;

			const fields = [];
			let current = null;
			for (let i = 1; i < end; i += 1) {
				const line = lines[i];
				const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
				if (match) {
					const raw = match[2].trim();
					const block = /^[|>][+-]?$/.test(raw);
					current = { key: match[1], value: block ? [] : raw, block };
					fields.push(current);
					continue;
				}
				// Continuation of a block scalar (indented) or a wrapped value.
				if (current && current.block && line.trim()) current.value.push(line.trim());
			}

			const tidy = (value) => {
				if (Array.isArray(value)) return value.join(" ");
				let text = String(value || "").trim();
				if (/^\[.*\]$/.test(text)) {
					return text
						.slice(1, -1)
						.split(",")
						.map((item) => item.trim().replace(/^["']|["']$/g, ""))
						.filter(Boolean);
				}
				return text.replace(/^["']|["']$/g, "");
			};

			const result = {};
			for (const field of fields) result[field.key] = tidy(field.value);
			return result;
		}

		/** The metadata header shown above a document's body. */
		function frontmatterHtml(meta, withTitle, lang) {
			const en = lang === "en";
			if (!meta) return "";
			const esc = (v) => PiMD.esc(String(v == null ? "" : v));
			const parts = [];
			// HTML mode already prints the chapter title above the body, so the card
			// must not repeat it; Markdown has no such heading and needs it here.
			if (withTitle && meta.title) parts.push('<h1 class="kb-meta-title">' + esc(meta.title) + "</h1>");
			if (meta.tags && meta.tags.length) {
				parts.push(
					'<div class="kb-meta-tags">' +
						meta.tags.map((tag) => '<span class="kb-meta-tag">' + esc(tag) + "</span>").join("") +
						"</div>"
				);
			}
			const gauges = [];
			if (meta.genre) gauges.push(esc(meta.genre));
			if (meta.created) gauges.push((en ? "Created " : "创建 ") + esc(meta.created));
			if (meta.updated) gauges.push((en ? "Updated " : "更新 ") + esc(meta.updated));
			if (gauges.length) parts.push('<div class="kb-meta-line">' + gauges.join(" · ") + "</div>");
			if (meta.scope) {
				const flat = String(meta.scope).replace(/\s+/g, " ").trim();
				parts.push('<p class="kb-meta-scope">' + PiMD.inline(flat) + "</p>");
			}
			if (!parts.length) return "";
			return '<div class="kb-meta">' + parts.join("") + "</div>";
		}

		/* A figure is a container: its `node` and `edges` markers only mean
		   something inside it. The panel renders one section at a time, so a
		   figure that spans a section boundary leaves its markers outside — and
		   the raw comment syntax would show up in the page. Drop the stray
		   markers, and drop a figure that ends up with no node at all. */
		const FIGURE_OPEN_RE = /^\s*<!--\s*figure\b[\s\S]*?-->\s*$/;
		const FIGURE_CLOSE_RE = /^\s*<!--\s*\/figure\s*-->\s*$/;
		const NODE_MARK_RE = /<!--\s*node\b[\s\S]*?-->/;
		const EDGE_MARK_RE = /^\s*<!--\s*edges\s*-->\s*$/;

		function sanitizeFigureLines(lines) {
			const input = lines || [];
			const ranges = [];
			const open = [];
			for (let i = 0; i < input.length; i += 1) {
				const line = input[i];
				if (FIGURE_OPEN_RE.test(line)) {
					open.push(i);
					continue;
				}
				if (FIGURE_CLOSE_RE.test(line) && open.length) ranges.push([open.pop(), i]);
			}
			while (open.length) ranges.push([open.pop(), input.length - 1]);
			const inside = (at) => ranges.some((range) => at >= range[0] && at <= range[1]);
			const empty = new Set();
			for (const range of ranges) {
				const hasNode = input
					.slice(range[0], range[1] + 1)
					.some((line) => NODE_MARK_RE.test(line));
				if (hasNode) continue;
				empty.add(range[0]);
				if (range[1] < input.length) empty.add(range[1]);
			}
			const out = [];
			for (let i = 0; i < input.length; i += 1) {
				if (empty.has(i)) continue;
				let line = input[i];
				if (!inside(i) && NODE_MARK_RE.test(line)) {
					// Keep the sentence, drop the marker.
					line = line.replace(NODE_MARK_RE, "").replace(/\s+$/, "");
					if (!line.trim()) continue;
				}
				if (!inside(i) && EDGE_MARK_RE.test(line)) continue;
				out.push(line);
			}
			return out;
		}

		function stripCustomTags(markdown) {
			let text = String(markdown || "").replace(/\r\n?/g, "\n");

			// Every frontmatter block (merged files carry one per chapter)
			text = stripFrontmatterBlocks(text);

			// Paired containers: drop the markers, keep the body.
			for (const tag of CONTAINER_TAGS) {
				const open = new RegExp("<!--\\s*" + tag + "[^>]*-->\\n?", "g");
				const close = new RegExp("<!--\\s*/\\s*" + tag + "\\s*-->\\n?", "g");
				text = text.replace(open, "").replace(close, "");
			}

			// A node marker keeps the node's name as ordinary text — unless the line
			// already spells it out, which is the common `- **名字** <!-- node 名字 -->`
			// shape. Injecting it again would duplicate the label.
			text = text
				.split("\n")
				.map((line) =>
					line.replace(
						/<!--\s*node\s+([^|>]*)(?:\|[^>]*)?-->/g,
						(match, name, offset) => {
							const label = String(name || "").trim();
							// Strip trailing emphasis/code markers too: the label is usually **bold**.
							const before = line.slice(0, offset).replace(/[\s*_\x60]+$/, "");
							return label && before.endsWith(label) ? "" : label;
						}
					)
				)
				.join("\n");

			// Edge connectors and single-use metadata carry no prose.
			text = text.replace(/<!--\s*edges\s*-->/g, "");
			text = text.replace(/<!--\s*meta[\s\S]*?-->/g, "");

			// 视频标记在 Markdown 预览里退化成链接，别让地址丢掉
			text = text.replace(/<!--\s*video\s+([^\s|>]+)[^>]*-->/g, (m, url) => "[视频](" + url + ")");

			// Any remaining marker of ours.
			text = text.replace(/<!--\s*(?!\!)[^>]*?-->/g, "");

			return text
				.split("\n")
				// Keep a trailing double space: it is a Markdown hard line break.
				.map((line) => (/ {2,}$/.test(line) ? line.replace(/[ \t]+$/, "  ") : line.replace(/[ \t]+$/, "")))
				.join("\n")
				.replace(/\n{3,}/g, "\n\n")
				.trim();
		}

		/* ---------------------------------------------------------------
		   Section splitting
		   A document splits on `#` into sections, and each section splits on
		   `##` into collapsible blocks. Headings inside fenced code are
		   ignored.
		   --------------------------------------------------------------- */

		function splitByHeading(lines, marker) {
			const parts = [];
			// Content before the first heading accumulates here instead of
			// becoming one fragment per line.
			let current = { title: "", lines: [] };
			let inFence = false;

			for (const line of lines) {
				if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;

				const match = !inFence && new RegExp("^" + marker + "\\s+(.+)$").exec(line);
				if (match) {
					if (current.title || current.lines.join("").trim()) parts.push(current);
					// 标题可以带 {#id}：先去掉，免得上左栏与折叠块标题里出现花括号
					current = { title: match[1].trim().replace(/\s*\{#[\w-]+\}$/, ""), lines: [] };
					continue;
				}

				current.lines.push(line);
			}
			if (current.title || current.lines.join("").trim()) parts.push(current);

			return parts;
		}

		function splitSections(markdown) {
			// Frontmatter blocks are metadata, not sections — strip them all.
			const text = stripFrontmatterBlocks(String(markdown || "").replace(/\r\n?/g, "\n"));
			const parts = splitByHeading(text.split("\n"), "#");

			// Content before the first heading belongs to the first section, not to
			// a nameless section of its own.
			if (parts.length > 1 && !parts[0].title) {
				const preamble = parts.shift();
				parts[0].lines = preamble.lines.concat(parts[0].lines);
			}
			return parts;
		}

		function splitBlocks(lines) {
			return splitByHeading(lines, "##");
		}

		/* ---------------------------------------------------------------
		   Plain Markdown preview
		   Markdown mode shows the document itself: headings keep their
		   original level and a blockquote stays a blockquote. PiMD is the
		   tutorial renderer — it demotes every heading by one and turns the
		   opening quote into a lead paragraph — so blocks are parsed here and
		   only the inline formatter is shared.
		   --------------------------------------------------------------- */

		// The info string can be any text (`bash:安装（macOS）`), so it is matched
		// loosely and the language is taken from its first token.
		/* ============ Markdown: full native syntax ============
		   One renderer for the preview mode. It deliberately escapes raw HTML
		   except for a small allowlist, so a document cannot run code. */

		const MD_FENCE = /^\s*(```|~~~)(.*)$/;
		const MD_ATX = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
		const MD_SETEXT = /^\s{0,3}(=+|-+)\s*$/;
		const MD_HR = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
		const MD_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
		const MD_QUOTE = /^\s{0,3}>\s?/;
		const MD_TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
		const MD_REF_DEF = /^\s{0,3}\[([^\]]+)\]:\s*(\S+)(?:\s+["'(](.*?)["')])?\s*$/;
		const MD_TASK = /^\[([ xX])\]\s+([\s\S]*)$/;

		function mdFenceLang(info) {
			const first = String(info || "").trim().split(/[:\s]/)[0] || "";
			return first || "text";
		}

		/** Tags a document may use; everything else is escaped. */
		const MD_SAFE_TAGS = {
			kbd: 1, br: 1, sub: 1, sup: 1, mark: 1, small: 1, abbr: 1, span: 1,
			b: 1, i: 1, em: 1, strong: 1, code: 1, del: 1, ins: 1, u: 1, s: 1,
			details: 1, summary: 1, p: 1, div: 1, a: 1, img: 1,
		};
		const MD_SAFE_ATTR = {
			class: 1, title: 1, lang: 1, id: 1, align: 1, colspan: 1, rowspan: 1,
			href: 1, src: 1, alt: 1, width: 1, height: 1, open: 1, hidden: 1,
		};
		const MD_SAFE_URL = /^(?:https?:|mailto:|#|\/|\.{0,2}\/)/i;

		function mdEscapeHtml(text) {
			return String(text == null ? "" : text)
				.replace(/&/g, "&amp;")
				.replace(/</g, "&lt;")
				.replace(/>/g, "&gt;")
				.replace(/"/g, "&quot;");
		}

		/**
		 * Rebuild one raw HTML tag, keeping only allowlisted tags/attributes and
		 * dropping anything that could run code (scripts, handlers, javascript:).
		 */
		function mdSafeTag(raw) {
			const match = /^<\s*(\/?)\s*([A-Za-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>$/.exec(raw);
			if (!match) return mdEscapeHtml(raw);
			const closing = match[1] === "/";
			const name = match[2].toLowerCase();
			if (!MD_SAFE_TAGS[name]) return mdEscapeHtml(raw);
			if (closing) return "</" + name + ">";
			if (name === "br") return "<br>";

			const attrs = [];
			const attrRe = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
			let attr;
			while ((attr = attrRe.exec(match[3] || ""))) {
				const key = attr[1].toLowerCase();
				if (!MD_SAFE_ATTR[key]) continue;
				let value = attr[2] == null ? "" : attr[2].replace(/^["']|["']$/g, "");
				if (/^on/i.test(key)) continue;
				if ((key === "href" || key === "src") && !MD_SAFE_URL.test(value.trim())) continue;
				attrs.push(key + '="' + mdEscapeHtml(value) + '"');
			}
			return "<" + name + (attrs.length ? " " + attrs.join(" ") : "") + ">";
		}

		/** Escape text but let allowlisted inline HTML through, sanitized. */
		function mdSafeText(text) {
			const raw = String(text == null ? "" : text);
			let out = "";
			let i = 0;
			while (i < raw.length) {
				const ch = raw[i];
				if (ch !== "<") {
					out += mdEscapeHtml(ch);
					i += 1;
					continue;
				}
				const close = raw.indexOf(">", i);
				if (close < 0) {
					out += mdEscapeHtml(raw.slice(i));
					break;
				}
				out += mdSafeTag(raw.slice(i, close + 1));
				i = close + 1;
			}
			return out;
		}

		/** Collect `[label]: url "title"` definitions and drop those lines. */
		function mdCollectRefs(lines) {
			const refs = {};
			const kept = [];
			for (let i = 0; i < lines.length; i += 1) {
				const def = MD_REF_DEF.exec(lines[i]);
				if (def) {
					const key = def[1].trim().toLowerCase();
					if (!(key in refs)) refs[key] = { href: def[2].trim(), title: def[3] || "" };
					continue;
				}
				kept.push(lines[i]);
			}
			return { refs, lines: kept };
		}

		/** Inline rendering: code, escapes, emphasis, links, images, breaks. */
		function mdInline(text, refs) {
			const table = refs || {};
			const raw = String(text == null ? "" : text);
			const slots = [];
			const hold = (html) => {
				slots.push(html);
				return "\u0000" + (slots.length - 1) + "\u0000";
			};

			let work = raw;
			// Code spans first: nothing inside them is markdown.
			work = work.replace(/(`+)([^\n]*?)\1/g, (all, ticks, body) =>
				hold("<code>" + mdEscapeHtml(body.replace(/^ | $/g, "")) + "</code>")
			);
			// Backslash escapes.
			work = work.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, (all, ch) => hold(mdEscapeHtml(ch)));
			// Autolinks first: `<https://…>` is a link, not an HTML tag.
			work = work.replace(/<((?:https?:\/\/|mailto:)[^ >]+)>/g, (all, url) =>
				hold('<a href="' + mdEscapeHtml(url) + '">' + mdEscapeHtml(url) + "</a>")
			);
			// Allowlisted inline HTML, everything else escaped.
			work = work.replace(/<[^>]+>/g, (all) => hold(mdSafeTag(all)));
			// Images, then inline links, then reference links.
			work = work.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'](.*?)["'])?\s*\)/g, (all, alt, src, title) =>
				MD_SAFE_URL.test(src)
					? hold(
							'<img src="' + mdEscapeHtml(src) + '" alt="' + mdEscapeHtml(alt) + '"' +
								(title ? ' title="' + mdEscapeHtml(title) + '"' : "") + ">"
					  )
					: mdEscapeHtml(all)
			);
			work = work.replace(/\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'](.*?)["'])?\s*\)/g, (all, label, href, title) =>
				MD_SAFE_URL.test(href)
					? hold(
							'<a href="' + mdEscapeHtml(href) + '"' +
								(title ? ' title="' + mdEscapeHtml(title) + '"' : "") + ">" +
								mdEscapeHtml(label) + "</a>"
					  )
					: mdEscapeHtml(all)
			);
			work = work.replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (all, label, key) => {
				const ref = table[(key || label).trim().toLowerCase()];
				return ref ? hold('<a href="' + mdEscapeHtml(ref.href) + '">' + mdEscapeHtml(label) + "</a>") : mdEscapeHtml(all);
			});
			work = work.replace(/\[([^\]]+)\]/g, (all, label) => {
				const ref = table[label.trim().toLowerCase()];
				return ref ? hold('<a href="' + mdEscapeHtml(ref.href) + '">' + mdEscapeHtml(label) + "</a>") : mdEscapeHtml(all);
			});
			// Hard line break: two trailing spaces or a trailing backslash.
			work = work.replace(/(?: {2,}|\\)\n/g, () => hold("<br>"));

			// Everything left is text.
			work = mdSafeText(work);
			// GFM emphasis set.
			work = work
				.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>")
				.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
				.replace(/__([^_]+)__/g, "<strong>$1</strong>")
				.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
				.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1<em>$2</em>")
				.replace(/~~([^~]+)~~/g, "<del>$1</del>");

			let out = work;
			for (let guard = 0; guard < 10000; guard += 1) {
				const at = out.indexOf("\u0000");
				if (at < 0) break;
				const close = out.indexOf("\u0000", at + 1);
				if (close < 0) break;
				const index = Number(out.slice(at + 1, close));
				out = out.slice(0, at) + (slots[index] || "") + out.slice(close + 1);
			}
			return out;
		}

		function mdSplitRow(line) {
			let row = line.trim();
			if (row.startsWith("|")) row = row.slice(1);
			if (row.endsWith("|")) row = row.slice(0, -1);
			return row.split("|").map((cell) => cell.trim());
		}

		function mdIsBlockStart(line, next) {
			return (
				MD_FENCE.test(line) ||
				MD_ATX.test(line) ||
				MD_HR.test(line) ||
				MD_QUOTE.test(line) ||
				MD_ITEM.test(line) ||
				Boolean(next && /\|/.test(line) && MD_TABLE_DELIM.test(next))
			);
		}

		/** Render a list, recursing into nested items. */
		function mdList(lines, start, refs) {
			const first = MD_ITEM.exec(lines[start]);
			const base = first ? first[1].length : 0;
			const ordered = /^\s*\d+[.)]\s+/.test(lines[start]);
			const startAt = ordered ? Number(/^\s*(\d+)/.exec(lines[start])[1]) : 1;
			const items = [];
			let i = start;

			while (i < lines.length) {
				const match = MD_ITEM.exec(lines[i]);
				if (!match || match[1].length !== base) break;
				if (ordered !== /^\d+[.)]$/.test(match[2]) ) {
					if (!(ordered && /^\d+[.)]$/.test(match[2]))) break;
				}

				let body = match[3];
				let task = null;
				const taskMatch = MD_TASK.exec(body);
				if (taskMatch) {
					task = taskMatch[1].toLowerCase() === "x";
					body = taskMatch[2];
				}
				const chunk = [body];
				i += 1;

				// Continuation lines: more indented, or lazy text that is not a new block.
				while (i < lines.length) {
					const line = lines[i];
					if (!line.trim()) {
						// A blank line keeps the item open only if more indented text follows.
						if (lines[i + 1] && (/^\s+/.test(lines[i + 1]) || MD_ITEM.test(lines[i + 1]))) {
							if (/^\s+/.test(lines[i + 1])) {
								chunk.push("");
								i += 1;
								continue;
							}
						}
						break;
					}
					const indent = /^\s*/.exec(line)[0].length;
					if (indent > base) {
						chunk.push(line.replace(new RegExp("^\\s{0," + (base + 2) + "}"), ""));
						i += 1;
						continue;
					}
					if (mdIsBlockStart(line, lines[i + 1])) break;
					chunk.push(line.trim());
					i += 1;
				}

				items.push({ lines: chunk, task });
				// Skip the blank line that separates items.
				if (i < lines.length && !lines[i].trim()) {
					const nextItem = MD_ITEM.exec(lines[i + 1] || "");
					if (nextItem && nextItem[1].length === base) i += 1;
					else break;
				}
			}

			const inner = items
				.map((item) => {
					const nested = [];
					const text = [];
					for (const line of item.lines) {
						if (MD_ITEM.test(line) || MD_QUOTE.test(line)) nested.push(line);
						else text.push(line);
					}
					let html = text.length ? renderPlainMarkdown(text.join("\n"), refs) : "";
					if (nested.length) html += renderPlainMarkdown(nested.join("\n"), refs);
					if (item.task !== null) {
						const box =
							'<input type="checkbox" disabled' + (item.task ? " checked" : "") + ">";
						html = html.replace(/^<p>/, "<p>" + box + " ");
						if (html.indexOf("<p>") !== 0) html = box + " " + html;
					}
					// A leading single paragraph is unwrapped, the way Markdown lists
					// render; a nested list may follow it.
					const firstClose = html.indexOf("</p>");
					if (html.indexOf("<p>") === 0 && firstClose > 0 && html.indexOf("<p>", 3) < 0) {
						html = html.slice(3, firstClose) + html.slice(firstClose + 4);
					}
					return "<li>" + html + "</li>";
				})
				.join("");

			const tag = ordered ? "ol" : "ul";
			const attrs = ordered && startAt !== 1 ? ' start="' + startAt + '"' : "";
			return { html: "<" + tag + attrs + ">" + inner + "</" + tag + ">", end: i };
		}

		function renderPlainMarkdown(markdown, refs) {
			const collected = refs || {};
			const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
			const out = [];
			let i = 0;

			while (i < lines.length) {
				const line = lines[i];

				if (!line.trim()) {
					i += 1;
					continue;
				}

				/* fenced code */
				const fence = MD_FENCE.exec(line);
				if (fence) {
					const mark = fence[1];
					const lang = mdFenceLang(fence[2]);
					const buf = [];
					i += 1;
					while (i < lines.length && !new RegExp("^\\s*" + mark).test(lines[i])) {
						buf.push(lines[i]);
						i += 1;
					}
					i += 1;
					out.push(
						'<pre class="kb-code"><code data-lang="' + mdEscapeHtml(lang) + '">' +
							mdEscapeHtml(buf.join("\n")) + "</code></pre>"
					);
					continue;
				}

				/* indented code block */
				if (/^(?: {4}|\t)/.test(line)) {
					const buf = [];
					while (i < lines.length && (/^(?: {4}|\t)/.test(lines[i]) || !lines[i].trim())) {
						buf.push(lines[i].replace(/^(?: {4}|\t)/, ""));
						i += 1;
					}
					while (buf.length && !buf[buf.length - 1].trim()) buf.pop();
					out.push('<pre class="kb-code"><code data-lang="text">' + mdEscapeHtml(buf.join("\n")) + "</code></pre>");
					continue;
				}

				/* ATX heading */
				const heading = MD_ATX.exec(line);
				if (heading) {
					const level = heading[1].length;
					out.push("<h" + level + ">" + mdInline(heading[2], collected) + "</h" + level + ">");
					i += 1;
					continue;
				}

				/* setext heading: text followed by === or --- */
				if (i + 1 < lines.length && MD_SETEXT.test(lines[i + 1]) && line.trim() && !mdIsBlockStart(line, lines[i + 1])) {
					const level = lines[i + 1].trim().startsWith("=") ? 1 : 2;
					out.push("<h" + level + ">" + mdInline(line.trim(), collected) + "</h" + level + ">");
					i += 2;
					continue;
				}

				/* thematic break */
				if (MD_HR.test(line)) {
					out.push("<hr>");
					i += 1;
					continue;
				}

				/* blockquote (nesting comes from recursion) */
				if (MD_QUOTE.test(line)) {
					const buf = [];
					while (i < lines.length && (MD_QUOTE.test(lines[i]) || (lines[i].trim() && !mdIsBlockStart(lines[i], lines[i + 1])))) {
						buf.push(lines[i].replace(MD_QUOTE, ""));
						i += 1;
					}
					out.push("<blockquote>" + renderPlainMarkdown(buf.join("\n"), collected) + "</blockquote>");
					continue;
				}

				/* GFM table */
				if (/\|/.test(line) && i + 1 < lines.length && MD_TABLE_DELIM.test(lines[i + 1])) {
					const head = mdSplitRow(line);
					const align = mdSplitRow(lines[i + 1]);
					i += 2;
					const body = [];
					while (i < lines.length && lines[i].trim() && /\|/.test(lines[i])) {
						body.push(mdSplitRow(lines[i]));
						i += 1;
					}
					const cell = (tag, text, idx) => {
						const a = (align[idx] || "").replace(/\s/g, "");
						let style = "";
						if (a.startsWith(":") && a.endsWith(":")) style = ' style="text-align:center"';
						else if (a.endsWith(":")) style = ' style="text-align:right"';
						else if (a.startsWith(":")) style = ' style="text-align:left"';
						return "<" + tag + style + ">" + mdInline(text, collected) + "</" + tag + ">";
					};
					let table = '<div class="table-wrap"><table><thead><tr>';
					head.forEach((c, idx) => {
						table += cell("th", c, idx);
					});
					table += "</tr></thead><tbody>";
					body.forEach((row) => {
						table += "<tr>";
						head.forEach((_, idx) => {
							table += cell("td", row[idx] || "", idx);
						});
						table += "</tr>";
					});
					table += "</tbody></table></div>";
					out.push(table);
					continue;
				}

				/* list */
				if (MD_ITEM.test(line)) {
					const listed = mdList(lines, i, collected);
					out.push(listed.html);
					i = listed.end > i ? listed.end : i + 1;
					continue;
				}

				/* paragraph */
				const buf = [];
				while (i < lines.length && lines[i].trim() && !mdIsBlockStart(lines[i], lines[i + 1])) {
					if (MD_SETEXT.test(lines[i]) && buf.length) break;
					buf.push(lines[i]);
					i += 1;
				}
				if (buf.length) {
					const text = buf.join("\n");
					out.push("<p>" + mdInline(text, collected) + "</p>");
				} else {
					i += 1;
				}
			}

			return out.join("\n");
		}

		/** Wire the node graph inside a rendered document. */
		function initNodeGraphs(root) {
			if (!root) return;
			root.querySelectorAll(".ng-node").forEach((node) => {
				if (node.dataset.bound) return;
				node.dataset.bound = "1";
				node.addEventListener("click", (e) => {
					e.stopPropagation();
					const id = node.getAttribute("data-detail");
					if (!id) return;
					const detail = root.querySelector('[id="' + id + '"]');
					if (!detail) return;
					const wasOpen = detail.classList.contains("show");
					const layer = node.closest(".ng-layer");
					if (layer) {
						layer.querySelectorAll(".ng-detail").forEach((d) => d.classList.remove("show"));
					}
					if (!wasOpen) detail.classList.add("show");
				});
			});
		}


		/**
		 * Scan the rendered body for elements that carry a border or a tinted
		 * background without being one of the known components. Such an element
		 * means a host stylesheet leaked in and the page reads cramped.
		 *
		 * Every hit is reported: the badge shows the real count and the tooltip
		 * lists one line per hit, so a whitelist gap shows its full size instead
		 * of being flattened to a four-entry sample.
		 */
		function auditBodyStyles(root) {
			if (!root || !root.querySelectorAll) return [];
			const KNOWN = /\b(table|codeblock|figure|fig-|callout|toc|co-|collapse|cards|card\b|card-|quiz|qa\b|qa-|q-|codeblock-head|pre|code|ch-meta|stats|st\b|hero|ng-|nd-|edge\b|steps|step\b|tabs|tab-|digest|entry|timeline|footnotes|fn-|mermaid-|img\b|dl\b|kb-)/;
			const found = [];
			const nodes = root.querySelectorAll(".kb-doc *");
			for (let i = 0; i < nodes.length; i++) {
				const el = nodes[i];
				const cls = (el.className && el.className.baseVal) || el.className || "";
				if (typeof cls !== "string") continue;
				if (KNOWN.test(cls)) continue;
				// Inline elements legitimately carry tinted backgrounds.
				if (!/^(div|details|section|article|aside|figure|blockquote)$/.test(el.tagName.toLowerCase())) continue;
				const cs = getComputedStyle(el);
				const bw = parseFloat(cs.borderTopWidth) || 0;
				const bg = cs.backgroundColor;
				const hasBg = bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
				if (bw > 0 || (hasBg && cs.borderRadius !== "0px")) {
					found.push(
						el.tagName.toLowerCase() +
							(cls ? "." + cls.split(/\s+/).join(".") : "") +
							" border=" + cs.borderTopWidth + " " + cs.borderTopStyle +
							" bg=" + bg +
							" radius=" + cs.borderRadius
					);
				}
			}
			return found;
		}

		/* ---------------------------------------------------------------
		   Data access
		   --------------------------------------------------------------- */

		async function api(path, options) {
			const opts = options || {};
			const init = {
				credentials: "same-origin",
				headers: Object.assign({ accept: "application/json" }, opts.headers || {}),
				method: opts.method || "GET",
			};
			// Every state-changing call carries the marker; deriving it from the
			// method means a POST without a body cannot silently lose it.
			if (opts.body !== undefined || opts.write || init.method !== "GET") {
				init.headers["x-mdb-write"] = "1";
			}
			if (opts.body !== undefined) {
				init.headers["content-type"] = "application/json";
				init.body = JSON.stringify(opts.body);
			}
			if (opts.signal) init.signal = opts.signal;
			const res = await fetch(API + path, init);
			const body = await res.json().catch(() => ({}));
			if (!res.ok) {
				const failure = new Error(body.error || "HTTP " + res.status);
				// The Host still created the Session: keep it reachable from the error.
				if (body.sessionId) failure.sessionId = body.sessionId;
				if (body.jobId) failure.jobId = body.jobId;
				throw failure;
			}
			return body;
		}

		/** Copy text even where the async clipboard API is unavailable. */
		async function writeClipboard(text) {
			if (navigator.clipboard && navigator.clipboard.writeText) {
				await navigator.clipboard.writeText(text);
				return;
			}
			const area = document.createElement("textarea");
			area.value = text;
			area.setAttribute("readonly", "readonly");
			area.style.position = "fixed";
			area.style.left = "-9999px";
			area.style.top = "0";
			document.body.appendChild(area);
			area.select();
			const ok = document.execCommand && document.execCommand("copy");
			area.remove();
			if (!ok) throw new Error("copy failed");
		}

		/* ---------------------------------------------------------------
		   Styles
		   --------------------------------------------------------------- */

		/* Inline so it shows even when the sheet failed to install. */
		const CSS_WARN_STYLE = {
			marginLeft: "8px",
			padding: "2px 8px",
			borderRadius: "4px",
			fontSize: "11px",
			fontWeight: 600,
			color: "#fff",
			background: "#c0392b",
			whiteSpace: "nowrap",
		};

		const CSS = /*__STYLES__*/"";

/* Styles are installed twice over: a constructed stylesheet where the root
		   can adopt one, plus a real <style> element. The element is the reliable
		   path — an adopted sheet can be accepted silently and still not apply. */
		let sharedSheet;

		function buildSheet() {
			try {
				if (typeof CSSStyleSheet === "function") {
					if (!sharedSheet) {
						sharedSheet = new CSSStyleSheet();
						sharedSheet.__kb = true;
					}
					// A hot module swap leaves the old sheet behind; re-sync it.
					sharedSheet.replaceSync(CSS);
					return sharedSheet;
				}
			} catch (e) {
				sharedSheet = null;
			}
			return sharedSheet;
		}

		function styleHost(root) {
			return root && root.head ? root.head : root;
		}

		function hasStyleTag(root) {
			const host = styleHost(root);
			return Boolean(host && host.querySelector && host.querySelector('style[data-kb="1"]'));
		}

		function findStyleTag(root) {
			const host = styleHost(root);
			return host && host.querySelector ? host.querySelector('style[data-kb="1"]') : null;
		}

		function stylesPresent(root) {
			if (!root) return false;
			if (hasStyleTag(root)) return true;
			try {
				const adopted = root.adoptedStyleSheets;
				if (adopted && Array.prototype.some.call(adopted, (sh) => sh && sh.__kb)) return true;
			} catch (e) {
				/* ignore */
			}
			return false;
		}

		/**
		 * Install the sheet into one document or shadow root.
		 *
		 * A hot module swap leaves the previous module's stylesheet behind. Its
		 * rules keep applying even for declarations the new CSS no longer makes,
		 * because a rule that is simply absent from the new sheet does not undo
		 * the old one. So stale sheets are dropped, not merely shadowed.
		 */
		function installStyles(root) {
			if (!root) return;
			const host = styleHost(root);
			const sheet = buildSheet();

			// 1) Adopt the current sheet, dropping any sheet left by an earlier build.
			if (root !== host && "adoptedStyleSheets" in root) {
				if (sheet) {
					try {
						const current = Array.prototype.slice.call(root.adoptedStyleSheets || []);
						const kept = current.filter((sh) => sh === sheet || !(sh && sh.__kb));
						if (kept.indexOf(sheet) < 0) kept.push(sheet);
						if (kept.length !== current.length || current.indexOf(sheet) < 0) {
							root.adoptedStyleSheets = kept;
						}
					} catch (e) {
						/* the <style> element below still covers us */
					}
				}
			}

			// 2) Keep exactly one <style> element, holding the current CSS.
			if (host && host.querySelectorAll && host.removeChild) {
				const tags = host.querySelectorAll('style[data-kb="1"]');
				const first = tags[0];
				for (let i = 1; i < tags.length; i += 1) tags[i].remove();
				if (first) {
					if (first.textContent !== CSS) first.textContent = CSS;
				} else {
					const el = document.createElement("style");
					el.setAttribute("data-kb", "1");
					el.textContent = CSS;
					host.appendChild(el);
				}
			}
		}

		function injectStyles() {
			installStyles(document);
		}

		/**
		 * A slot may render inside a shadow root, where a sheet installed on the
		 * document never reaches it. Install into whatever root the node lives in,
		 * and keep the document sheet too so portalled layers are covered.
		 */
		function injectStylesInto(node) {
			if (!node || !node.getRootNode) return;
			let root;
			try {
				root = node.getRootNode();
			} catch (e) {
				return;
			}
			if (root && root !== document && root.querySelector) installStyles(root);
			installStyles(document);
		}

		const attachStyles = (el) => {
			if (el) injectStylesInto(el);
		};

		injectStyles();

		/* ---------------------------------------------------------------
		   Hide doc-vault Sessions from the sidebar
		   The Host owns the article ↔ Session map; the sidebar rows carry
		   `data-row-key="session:<id>"`, so the Client only has to shadow the
		   rows it owns. A Workspace whose members are all doc-vault Sessions is
		   hidden as a group, leaving the rest of the sidebar untouched.
		   --------------------------------------------------------------- */

		const SIDEBAR_HIDE_ID = "doc-vault-sidebar-hide";
		const SAFE_ID = /^[A-Za-z0-9_-]+$/;

		function applySidebarHiding(payload) {
			if (!document || !document.head) return;
			let style = document.getElementById(SIDEBAR_HIDE_ID);
			if (!style) {
				style = document.createElement("style");
				style.id = SIDEBAR_HIDE_ID;
				document.head.appendChild(style);
			}
			const rules = [];
			const sessions = (payload && payload.sessions) || [];
			for (const id of sessions) {
				if (!SAFE_ID.test(String(id))) continue;
				rules.push('[data-row-key="session:' + id + '"]{display:none!important}');
			}
			const workspaces = (payload && payload.workspaces) || [];
			for (const id of workspaces) {
				if (!SAFE_ID.test(String(id))) continue;
				rules.push('[data-row-key="workspace:' + id + '"]{display:none!important}');
				rules.push('div:has(> [data-row-key="workspace:' + id + '"]){display:none!important}');
			}
			style.textContent = rules.join("\n");
		}

		async function refreshSidebarHiding() {
			try {
				const res = await fetch(API + "/sidebar", {
					credentials: "same-origin",
					headers: { accept: "application/json" },
				});
				if (!res.ok) return;
				applySidebarHiding(await res.json());
			} catch (e) {
				/* the sidebar simply keeps its default rows */
			}
		}

		/** Search results are rebuilt on every keystroke and carry no id. */
		function hideDocSearchResults(root) {
			const host = root || document;
			if (!host || !host.querySelectorAll) return;
			const rows = host.querySelectorAll('[class*="searchResultRow"]');
			for (const row of rows) {
				const title = row.querySelector('[class*="searchResultTitle"]');
				const text = title && title.textContent ? title.textContent.trim() : "";
				if (text.startsWith("文档站 ·") || text.startsWith("文档站 ")) row.style.display = "none";
			}
		}

		function installSidebarHiding() {
			void refreshSidebarHiding();
			const timer = window.setInterval(() => void refreshSidebarHiding(), 12000);
			const onFocus = () => void refreshSidebarHiding();
			window.addEventListener("focus", onFocus);
			let observeTimer = 0;
			const observer = new MutationObserver(() => {
				if (observeTimer) return;
				observeTimer = setTimeout(() => {
					observeTimer = 0;
					// Only the search surface needs this; a busy chat must not pay for it.
					if (document.querySelector('[class*="searchResultRow"]')) hideDocSearchResults(document);
				}, 160);
			});
			if (document.body) observer.observe(document.body, { childList: true, subtree: true });
			return () => {
				window.clearInterval(timer);
				window.removeEventListener("focus", onFocus);
				if (observeTimer) clearTimeout(observeTimer);
				observer.disconnect();
				const style = document.getElementById(SIDEBAR_HIDE_ID);
				if (style) style.remove();
			};
		}

		/* ---------------------------------------------------------------
		   Sidebar icon
		   --------------------------------------------------------------- */

		function KnowledgeIcon(props) {
			const size = (props && props.size) || 18;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.7,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				h("path", { d: "M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5Z" }),
				h("path", { d: "M20 5.5A1.5 1.5 0 0 0 18.5 4H14v16h4.5a1.5 1.5 0 0 0 1.5-1.5Z" }),
				h("path", { d: "M7 8h1.5M7 11h1.5M15.5 8H17M15.5 11H17" })
			);
		}

		/* ---------------------------------------------------------------
		   Settings drawer
		   --------------------------------------------------------------- */

		function KnowledgeSettingsSection(props) {
			const pickDirectory = props && props.pickDirectory;
			const t = props && props.t ? props.t : (key) => key;

			const [cfg, setCfg] = useState({
				mode: "local",
				local: { name: "", path: "" },
				repo: { url: "", auth: "token" },
				refresh: { interval: 30 },
			});
			const [keyInfo, setKeyInfo] = useState(null);
			const [tokenInfo, setTokenInfo] = useState({ configured: false, hint: "" });
			const [tokenDraft, setTokenDraft] = useState("");
			const [tokenFocused, setTokenFocused] = useState(false);
			const tokenDraftRef = useRef("");
			const savedTokenRef = useRef("");
			const savePromiseRef = useRef(null);
			const [tokenBusy, setTokenBusy] = useState(false);
			const [tokenMsg, setTokenMsg] = useState(null);
			const [helpOpen, setHelpOpen] = useState(false);
			const [checking, setChecking] = useState(false);
			const [checkResult, setCheckResult] = useState(null);
			const [checkAt, setCheckAt] = useState(0);
			const [copied, setCopied] = useState(false);
			const [busy, setBusy] = useState(false);
			const [msg, setMsg] = useState(null);
			const [loading, setLoading] = useState(true);

			/** Last path segment, used as the display name. */
			const pathName = (p) => String(p || "").split("/").filter(Boolean).pop() || "";

			useEffect(() => {
				let alive = true;
				(async () => {
					try {
						const next = await api("/config");
						if (!alive) return;
						setCfg({
							mode: next.mode || "local",
							local: next.local || { name: "", path: "" },
							repo: next.repo || { url: "", auth: "token" },
							refresh: next.refresh || { interval: 30 },
						});
						setKeyInfo(next.key || null);
						setTokenInfo(next.token || { configured: false, hint: "" });
						setCheckResult(next.check && next.check.result ? next.check.result : null);
						setCheckAt(next.check && next.check.at ? next.check.at : 0);
					} catch (e) {
						if (alive) setMsg({ kind: "error", text: t("loadFailed") + (e && e.message ? e.message : e) });
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
				};
			}, [t]);

			/** Write the source settings. */
			const persist = useCallback(
				async (next) => {
					setBusy(true);
					setMsg(null);
					try {
						const out = await api("/config", { method: "POST", body: next });
						const incomplete = out && out.notice;
						setCfg({
							mode: out.mode || next.mode,
							local: out.local || next.local,
							repo: out.repo || next.repo,
							refresh: out.refresh || next.refresh,
							lang: out.lang || next.lang || "zh",
						});
						setKeyInfo(out.key || keyInfo);
						if (out.token) setTokenInfo(out.token);
						// Let an already-mounted reader switch its header (refresh vs
						// commit) before the page is remounted.
						emitConfig(out);
						// The Host only returns a result whose fingerprint still matches,
						// so an interval-only edit keeps the last probe on screen.
						if (out.check && out.check.result) {
							setCheckResult(out.check.result);
							setCheckAt(out.check.at || 0);
						} else {
							setCheckResult(null);
							setCheckAt(0);
						}
						// The panel keeps its open document and scroll in module scope;
						// a source change makes those meaningless, so it is told to reset.
						view.sourceChanged = true;
						// The change is already in effect and visible in the controls, so
						// only an incomplete source needs saying out loud.
						setMsg(incomplete ? { kind: "notice", text: incomplete } : null);
					} catch (e) {
						setMsg({ kind: "error", text: t("saveFailed") + (e && e.message ? e.message : e) });
					} finally {
						setBusy(false);
					}
				},
				[keyInfo, t]
			);

			/** Store a pasted token; the Host validates it before writing it down. */
			const saveToken = async (valueArg) => {
				const value = String(valueArg === undefined ? tokenDraftRef.current : valueArg).trim();
				if (!value) return true;
				if (value === savedTokenRef.current) return true;
				if (savePromiseRef.current) return savePromiseRef.current;
				const run = (async () => {
					setTokenBusy(true);
					setTokenMsg({ kind: "notice", text: t("tokenSaving") });
					setMsg(null);
					try {
						const out = await api("/token", { method: "POST", body: { token: value } });
						setTokenInfo(out.token || { configured: true, hint: out.hint || "" });
						savedTokenRef.current = value;
						setCheckResult(null);
						setCheckAt(0);
						setTokenMsg(null);
						return true;
					} catch (e) {
						setTokenMsg({ kind: "error", text: e && e.message ? e.message : String(e) });
						return false;
					} finally {
						setTokenBusy(false);
					}
				})();
				savePromiseRef.current = run;
				try {
					return await run;
				} finally {
					savePromiseRef.current = null;
				}
			};

			// Leaving the field or the settings page stores whatever was pasted,
			// so there is no separate save button to miss.
			useEffect(
				() => () => {
					const draft = tokenDraftRef.current.trim();
					if (draft) void saveToken(draft);
				},
				[]
			);

			/** Copy the public half; the key itself is never printed on the page. */
			const copyKey = async () => {
				const text = (keyInfo && keyInfo.publicKey) || "";
				if (!text) return;
				try {
					if (navigator.clipboard && navigator.clipboard.writeText) {
						await navigator.clipboard.writeText(text);
					} else {
						const box = document.createElement("textarea");
						box.value = text;
						box.style.position = "fixed";
						box.style.opacity = "0";
						document.body.appendChild(box);
						box.select();
						document.execCommand("copy");
						document.body.removeChild(box);
					}
					setCopied(true);
					setTimeout(() => setCopied(false), 1800);
				} catch (e) {
					setMsg({ kind: "error", text: t("copyFailed") });
				}
			};

			/** Ask the Host to probe gh/git and the repository's read/write reach. */
			const runCheck = async () => {
				if (tokenDraftRef.current.trim() && tokenDraftRef.current.trim() !== savedTokenRef.current) {
					const saved = await saveToken(tokenDraftRef.current);
					if (!saved) return;
				}
				setChecking(true);
				setCheckResult(null);
				setCheckAt(0);
				try {
					const out = await api("/check", { method: "POST" });
					setCheckResult(out);
					setCheckAt(out && out.checkedAt ? out.checkedAt : Date.now());
				} catch (e) {
					setMsg({ kind: "error", text: t("checkFailed") + (e && e.message ? e.message : e) });
				} finally {
					setChecking(false);
				}
			};

			const pickLocal = async () => {
				if (!pickDirectory) return;
				try {
					const dir = await pickDirectory();
					if (!dir) return;
					const next = { ...cfg, local: { name: pathName(dir), path: dir } };
					setCfg(next);
					await persist(next);
				} catch (e) {
					setMsg({ kind: "error", text: t("pickFailed") + (e && e.message ? e.message : e) });
				}
			};

			/** One settings row: label block on the left, control on the right.
			 *  A note that does not fit beside the control spans the whole row. */
			const row = (title, description, control, note) =>
				h(
					"div",
					{ className: "kb-row-wrap" },
					h(
						"div",
						{ className: "kb-row" },
						h(
							"div",
							{ className: "kb-row-text" },
							h("div", { className: "kb-row-title" }, title),
							description ? h("div", { className: "kb-row-desc" }, description) : null
						),
						h("div", { className: "kb-row-control" }, control)
					),
					note ? h("div", { className: "kb-row-note" }, note) : null
				);

			/**
			 * One line per probe. The block is tinted as a whole: red when the
			 * repository cannot be read, blue when it can be read but not
			 * written, green when both work. A missing write permission is a
			 * normal state for a read-only deploy key, not a failure.
			 */
			const checkSummary = (result, tr) => {
				const readOk = Boolean(result.read && result.read.ok);
				const writeOk = Boolean(result.write && result.write.ok);
				const auth = result.auth || {};
				const apiOk = result.api ? result.api.ok : null;
				const prOk = result.pr ? result.pr.ok : null;
				const allOk = readOk && writeOk && apiOk !== false && prOk !== false;
				const tone = !readOk ? "blocked" : allOk ? "good" : "warn";
				const line = (label, value, text) =>
					h(
						"div",
						{ className: "kb-check-line" },
						h("span", { className: "kb-check-name" }, label),
						h("span", { className: "kb-check-value" }, value),
						text ? h("span", { className: "kb-check-text" }, text) : null
					);
				const flag = (ok) => (ok === true ? "✓" : ok === false ? "✗" : "·");
				const authFlag = auth.mode === "token" ? flag(auth.ok) : readOk ? "✓" : "·";
				const authText = [
					auth.mode === "token" ? tr("authToken") : tr("authDeployKey"),
					auth.configured && auth.hint ? " · " + auth.hint : "",
					auth.login ? " · @" + auth.login : "",
					auth.note ? " · " + auth.note : "",
				].join("");
				return h(
					"div",
					{ className: "kb-check", "data-tone": tone },
					line(tr("checkAuth"), authFlag, authText),
					line(
						tr("checkGit"),
						flag(result.git && result.git.installed),
						result.git && result.git.installed ? result.git.version : tr("notInstalled")
					),
					auth.mode === "deploy-key"
						? line(
								tr("checkGh"),
								flag(result.gh && result.gh.installed),
								result.gh && result.gh.installed
									? result.gh.version +
											(result.gh.authed
												? " · " + (result.gh.user || tr("loggedIn"))
												: " · " + tr("notLoggedIn"))
									: tr("notInstalled")
						  )
						: null,
					result.api ? line(tr("checkApi"), flag(result.api.ok), result.api.message || "") : null,
					result.pr ? line(tr("checkPr"), flag(result.pr.ok), result.pr.message || "") : null,
					line(tr("checkRead"), flag(result.read && result.read.ok), (result.read && result.read.message) || ""),
					line(tr("checkWrite"), flag(result.write && result.write.ok), (result.write && result.write.message) || "")
				);
			};

			// Long enough to fill the field at any normal font size; the caret and
			// scroll position do not matter while the field is not focused.
			const tokenMask = tokenInfo.configured ? "•".repeat(48) : "";
			const tokenValue = tokenDraft || (tokenFocused ? "" : tokenMask);

			const mode = cfg.mode;
			const isRepo = mode === "repo";
			const target = repoFromUrl(cfg.repo.url);
			const key = keyInfo || {};

			/** Probe lives next to the credential, not at the bottom of the page. */
			const authMode = cfg.repo.auth || "token";
			// Read-only mode has nothing to write, so a readable remote is a pass.
			const checkPassed = Boolean(
				checkResult &&
					checkResult.read &&
					checkResult.read.ok &&
					(authMode === "none" ||
						(checkResult.write &&
							checkResult.write.ok &&
							(checkResult.api ? checkResult.api.ok !== false : true) &&
							(checkResult.pr ? checkResult.pr.ok !== false : true)))
			);
			const checkRow = isRepo
				? row(
						t("checkHeading"),
						checkPassed ? null : h("span", { className: "kb-check-warn" }, t("checkNotRun")),
						h(
							"button",
							{
								type: "button",
								className: "kb-btn",
								disabled: checking,
								onClick: () => void runCheck(),
							},
							checking ? t("checking") : t("checkRun")
						),
						checkResult
							? h(
									"div",
									null,
									checkSummary(checkResult, t),
									checkAt
										? h(
												"div",
												{ className: "kb-check-note" },
												t("checkAt") + " " + new Date(checkAt).toLocaleString()
										  )
										: null
							  )
							: null
				  )
				: null;

			return h(
				"div",
				{ className: "kb-section", ref: attachStyles },
				h("h3", { className: "kb-section-title" }, t("settingsTitle")),
				h("p", { className: "kb-section-intro" }, t("settingsIntro")),

				h(
					"div",
					{ className: "kb-rows" },
					row(
						t("modeHeading"),
						null,
						h(
							"select",
							{
								className: "kb-input kb-select",
								value: mode,
								disabled: Boolean(busy),
								onChange: (e) => {
									const next = { ...cfg, mode: e.target.value };
									setCfg(next);
									void persist(next);
								},
							},
							[
								["local", t("modeLocal")],
								["repo", t("modeRepo")],
							].map((pair) => h("option", { key: pair[0], value: pair[0] }, pair[1]))
						)
					),

					row(
						t("refreshHeading"),
						mode === "repo" && (cfg.repo.auth || "token") === "deploy-key"
							? t("refreshDescDeployKey")
							: t("refreshDesc"),
						h(
							"div",
							{ className: "kb-row-control" },
							h(
								"select",
								{
									className: "kb-input kb-select kb-interval",
									value: String(cfg.refresh && cfg.refresh.interval ? cfg.refresh.interval : 0),
									disabled: Boolean(busy),
									onChange: (e) => {
										const interval = Number(e.target.value);
										const next = { ...cfg, refresh: { interval } };
										setCfg(next);
										void persist(next);
									},
								},
								[
									["0", t("refreshOff")],
									["10", t("refresh10")],
									["30", t("refresh30")],
									["60", t("refresh60")],
									["120", t("refresh120")],
								].map((pair) => h("option", { key: pair[0], value: pair[0] }, pair[1]))
							)
						)
					),


					row(
						t("langHeading"),
						t("langDesc"),
						h(
							"select",
							{
								className: "kb-input kb-select",
								value: cfg.lang || "zh",
								disabled: Boolean(busy),
								onChange: (e) => {
									const next = { ...cfg, lang: e.target.value };
									setCfg(next);
									void persist(next);
								},
							},
							[
								["zh", t("langZh")],
								["en", t("langEn")],
							].map((pair) => h("option", { key: pair[0], value: pair[0] }, pair[1]))
						)
					),

					mode === "local"
						? row(
								t("localHeading"),
								t("localDesc"),
								h(
									"div",
									{ className: "kb-row-control" },
									h("input", {
										className: "kb-input kb-path",
										placeholder: t("pathPlaceholder"),
										value: cfg.local.path,
										onChange: (e) =>
											setCfg({ ...cfg, local: { name: pathName(e.target.value), path: e.target.value } }),
										onBlur: () => void persist(cfg),
									}),
									h(
										"button",
										{ type: "button", className: "kb-btn", onClick: () => void pickLocal() },
										t("pickDirectory")
									)
								)
						  )
						: null,

					isRepo
						? row(
								t("repoHeading"),
								t("repoDesc"),
								h("input", {
									className: "kb-input kb-repo",
									placeholder: "https://github.com/owner/repo",
									value: cfg.repo.url,
									onChange: (e) => setCfg({ ...cfg, repo: { ...cfg.repo, url: e.target.value } }),
									onBlur: () => void persist(cfg),
								}),
								cfg.repo.url.trim() && !target ? t("repoInvalid") : null
						  )
						: null,

					// One credential for git and the REST API (token), or the
					// generated key plus gh for the API (deploy-key).
					isRepo
						? row(
								t("authHeading"),
								(cfg.repo.auth || "token") === "deploy-key"
									? t("authDescDeployKey")
									: (cfg.repo.auth || "token") === "none"
									? t("authDescNone")
									: t("authDescToken"),
								h(
									"select",
									{
										className: "kb-input kb-select kb-auth",
										value: cfg.repo.auth || "token",
										disabled: Boolean(busy),
										onChange: (e) => {
											const next = { ...cfg, repo: { ...cfg.repo, auth: e.target.value } };
											setCfg(next);
											void persist(next);
										},
									},
									[
										["token", t("authToken")],
										["deploy-key", t("authDeployKey")],
										["none", t("authNone")],
									].map((pair) => h("option", { key: pair[0], value: pair[0] }, pair[1]))
								),
								(cfg.repo.auth || "token") === "none"
									? h("div", { className: "kb-readonly" }, t("authNoneNote"))
									: null
						  )
						: null,

					isRepo && (cfg.repo.auth || "token") === "token"
						? row(
								t("tokenHeading"),
								null,
								h(
									"div",
									{ className: "kb-row-control" },
									h("input", {
										id: "kb-token-input",
										name: "dsh-doc-vault-token",
										className: "kb-input kb-token-input",
										type: "password",
										autoComplete: "new-password",
										spellCheck: false,
										"aria-label": t("tokenHeading"),
										"aria-describedby": "kb-token-status",
										placeholder: tokenInfo.configured ? t("tokenReplaceShort") : t("tokenPlaceholder"),
										value: tokenValue,
										disabled: Boolean(busy) || tokenBusy,
										onFocus: () => setTokenFocused(true),
										onChange: (e) => {
											tokenDraftRef.current = e.target.value;
											setTokenDraft(e.target.value);
										},
										onBlur: () => {
											setTokenFocused(false);
											if (tokenDraftRef.current.trim()) void saveToken(tokenDraftRef.current);
										},
										onKeyDown: (e) => {
											if (e.key === "Enter") void saveToken(tokenDraftRef.current);
										},
									})
								),
								tokenMsg
									? h(
											"div",
											{
												className: "kb-token-status",
												id: "kb-token-status",
												role: "status",
												"aria-live": "polite",
											},
											h("div", { className: "kb-token-msg", "data-kind": tokenMsg.kind }, tokenMsg.text)
									  )
									: null
						  )
						: null,

					(cfg.repo.auth || "token") === "token" ? checkRow : null,

					// The key is generated on first use and shown only as a
					// fingerprint: it is meant to be pasted into GitHub, not read.
					isRepo && (cfg.repo.auth || "token") === "deploy-key"
						? row(
								t("deployKeyHeading"),
								null,
								h(
									"div",
									{ className: "kb-row-control" },
									h(
										"span",
										{ className: "kb-keyprint", title: key.fingerprint || "" },
										key.fingerprint || (key.generated === false ? t("keyMissing") : t("keyGenerating"))
									),
									h(
										"button",
										{
											type: "button",
											className: "kb-btn",
											disabled: !key.publicKey,
											onClick: () => void copyKey(),
										},
										copied ? t("copied") : t("copyKey")
									)
								)
						  )
						: null,

					(cfg.repo.auth || "token") === "deploy-key" ? checkRow : null
				),

				isRepo && (cfg.repo.auth || "token") !== "none"
					? h(
							"div",
							{ className: "kb-help" },
							h(
								"button",
								{
									type: "button",
									className: "kb-help-toggle",
									"aria-expanded": helpOpen ? "true" : "false",
									onClick: () => setHelpOpen(!helpOpen),
								},
								helpOpen
									? t("tokenHelpHide")
									: (cfg.repo.auth || "token") === "deploy-key"
									? t("deployHelpToggle")
									: t("tokenHelpToggle")
							),
							helpOpen
								? (cfg.repo.auth || "token") === "deploy-key"
									? h(
											"div",
											{ className: "kb-help-body" },
											h("p", { className: "kb-help-intro" }, t("deployKeyIntro")),
											h("p", { className: "kb-help-note" }, t("deployKeyHint"))
									  )
									: h(
											"div",
											{ className: "kb-help-body" },
											h("p", { className: "kb-help-intro" }, t("tokenHelpIntro")),
											h(
												"ol",
												{ className: "kb-help-list" },
												[
													t("tokenHelpStep1"),
													target
														? t("tokenHelpStep2Repo").replace(
																"{repo}",
																target.owner + "/" + target.repo
														  )
														: t("tokenHelpStep2NoRepo"),
													t("tokenHelpStep3"),
													t("tokenHelpStep4"),
													t("tokenHelpStep5"),
												].map((text, index) => h("li", { key: index }, text))
											),
											h("p", { className: "kb-help-note" }, t("tokenHelpClassic")),
											h("p", { className: "kb-help-note" }, t("tokenHelpClear")),
											h(
												"a",
												{
													className: "kb-inline-link",
													href: "https://github.com/settings/personal-access-tokens/new",
													target: "_blank",
													rel: "noopener noreferrer",
												},
												t("tokenHelpOpen")
											)
									  )
								: null
					  )
					: null,

				msg ? h("div", { className: "kb-msg", "data-kind": msg.kind }, msg.text) : null
			);
		}

		/* ---------------------------------------------------------------
		   Session view state
		   Survives switching panels (module scope) and is cleared by a page
		   reload, which is what a DSH restart does.
		   --------------------------------------------------------------- */

		const view = { dir: "", file: "", scrollTop: 0, mode: "html" };

		/**
		 * Where the reader was in each document: the chapter, the block inside
		 * it, and how far down the page was scrolled.
		 *
		 * Switching panels unmounts the reader, so the position lives here,
		 * outside the component; localStorage carries it over a reload too.
		 */
		const positions = new Map();
		const MAX_POSITIONS = 60;
		const POSITIONS_KEY = "doc-vault:positions";
		let positionsLoaded = false;
		let positionsWriteTimer = 0;

		function loadPositions() {
			if (positionsLoaded) return;
			positionsLoaded = true;
			try {
				const raw = localStorage.getItem(POSITIONS_KEY);
				if (!raw) return;
				const parsed = JSON.parse(raw);
				if (!parsed || typeof parsed !== "object") return;
				for (const path of Object.keys(parsed)) {
					const value = parsed[path];
					if (!value || typeof value !== "object") continue;
					positions.set(path, {
						section: Number(value.section) || 0,
						block: Number(value.block) || -1,
						scrollTop: Number(value.scrollTop) || 0,
						at: Number(value.at) || 0,
					});
				}
			} catch (e) {
				/* storage unavailable or malformed */
			}
		}

		/** The remembered position of one document, or null. */
		function readPosition(path) {
			if (!path) return null;
			loadPositions();
			const found = positions.get(path);
			if (!found) return null;
			return { section: found.section, block: found.block, scrollTop: found.scrollTop };
		}

		function rememberPosition(path, patch) {
			if (!path) return;
			loadPositions();
			const found = positions.get(path) || { section: 0, block: -1, scrollTop: 0, at: 0 };
			Object.assign(found, patch, { at: Date.now() });
			positions.set(path, found);
			// Only the documents read lately matter; the rest fall out.
			if (positions.size > MAX_POSITIONS) {
				const stale = [...positions.entries()]
					.sort((left, right) => left[1].at - right[1].at)
					.slice(0, positions.size - MAX_POSITIONS);
				for (const entry of stale) positions.delete(entry[0]);
			}
			persistPositions();
		}

		/** Writing on every scroll event would thrash the store; batch it. */
		function persistPositions() {
			if (positionsWriteTimer) return;
			positionsWriteTimer = setTimeout(() => {
				positionsWriteTimer = 0;
				try {
					const out = {};
					for (const entry of positions) out[entry[0]] = entry[1];
					localStorage.setItem(POSITIONS_KEY, JSON.stringify(out));
				} catch (e) {
					/* storage unavailable */
				}
			}, 1500);
		}

		/**
		 * Settings and the reader are separate slot components. A saved config
		 * must reach an already-mounted reader, otherwise switching the auth mode
		 * would keep the old button until the page remounts.
		 */
		const configWatchers = new Set();
		function emitConfig(config) {
			if (!config) return;
			for (const watcher of configWatchers) {
				try {
					watcher(config);
				} catch (e) {
					/* a listener must never break the save */
				}
			}
		}

		const LAST_FILE_KEY = "doc-vault:last-file";
		const ASSISTANT_KEY = "doc-vault:assistant";

		function readStoredAssistant() {
			try {
				const raw = localStorage.getItem(ASSISTANT_KEY);
				if (!raw) return null;
				const value = JSON.parse(raw);
				if (value && typeof value.provider === "string" && typeof value.model === "string") {
					return { provider: value.provider, model: value.model };
				}
			} catch (e) {
				/* storage unavailable or malformed */
			}
			return null;
		}

		function saveStoredAssistant(value) {
			try {
				if (value && value.provider && value.model) {
					localStorage.setItem(ASSISTANT_KEY, JSON.stringify({ provider: value.provider, model: value.model }));
				} else {
					localStorage.removeItem(ASSISTANT_KEY);
				}
			} catch (e) {
				/* private mode or a full store: the in-memory selection still works */
			}
		}

		function readLastFile() {
			try {
				return localStorage.getItem(LAST_FILE_KEY) || "";
			} catch (e) {
				return "";
			}
		}

		function rememberLastFile(path) {
			try {
				if (path) localStorage.setItem(LAST_FILE_KEY, path);
			} catch (e) {
				/* storage unavailable */
			}
		}

		function forgetLastFile() {
			try {
				localStorage.removeItem(LAST_FILE_KEY);
			} catch (e) {
				/* storage unavailable */
			}
		}

		function assistantKey(value) {
			return value && value.provider && value.model ? value.provider + "|" + value.model : "";
		}

		/* ---------------------------------------------------------------
		   Directory picker — Finder-style columns, one per level
		   --------------------------------------------------------------- */

		function splitPath(path) {
			return String(path || "").split("/").filter(Boolean);
		}

		/** Longest name a picker row shows: 30 characters, then an ellipsis. */
		const PICK_NAME_MAX = 30;

		function clipPickName(name) {
			const text = String(name == null ? "" : name);
			const chars = Array.from(text);
			return chars.length > PICK_NAME_MAX ? chars.slice(0, PICK_NAME_MAX).join("") + "…" : text;
		}

		/**
		 * A row shows a clipped name; `data-full` carries the whole one so the
		 * hover bubble can reveal it even when the clipped text happens to fit.
		 */
		function pickNameAttrs(name) {
			const label = clipPickName(name);
			return {
				label,
				attrs: { className: "kb-pick-name", "data-full": label === String(name) ? undefined : String(name) },
			};
		}

		function DirectoryPicker(props) {
			const { startPath, focusPath, onPickFile, onClose, t, onNewDocument, onRefresh, refreshing } = props;

			const [levels, setLevels] = useState([]);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			/** The clipped name being revealed: text plus scrim-relative spot. */
			const [nameTip, setNameTip] = useState(null);
			const columnsRef = useRef(null);
			const scrimRef = useRef(null);
			const nameTipRef = useRef(null);

			const loadLevel = useCallback(async (index, path) => {
				setBusy(true);
				setError(null);
				try {
					const out = await api("/browse?path=" + encodeURIComponent(path || ""), { write: true });
					setLevels((prev) => {
						const next = prev.slice(0, index);
						next.push({ path: out.path, entries: out.entries, selected: null });
						return next;
					});
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			}, []);

			const refreshDirectory = async () => {
				setBusy(true);
				try {
					if (onRefresh) await onRefresh();
					await loadLevel(0, levels.length ? levels[0].path : startPath || "");
				} finally {
					setBusy(false);
				}
			};

			/** Everything before the last slash. */
			const dirOf = (p) => {
				const parts = String(p || "").split("/").filter(Boolean);
				parts.pop();
				return "/" + parts.join("/");
			};

			/**
			 * Open on the document that is already being read, not on the root:
			 * the reader is going back to where they were, so the picker should
			 * already be showing that folder with the file highlighted.
			 *
			 * Levels are rebuilt from the configured root down, so the ancestor
			 * columns appear the way they would after clicking through.
			 */
			const openAt = useCallback(
				async (root, focus) => {
					if (!focus) {
						await loadLevel(0, root || "");
						return;
					}
					const dir = dirOf(focus);
					const prefix = String(root || "").replace(/\/+$/, "");
					const inside = prefix && (dir === prefix || dir.startsWith(prefix + "/"));
					if (!inside) {
						// Outside the configured root: show that folder itself.
						await loadLevel(0, dir);
						return;
					}
					const rest = dir.slice(prefix.length).split("/").filter(Boolean);
					await loadLevel(0, prefix);
					let walked = prefix;
					for (let i = 0; i < rest.length; i += 1) {
						walked += "/" + rest[i];
						await loadLevel(i + 1, walked);
						setLevels((prev) => {
							const next = prev.slice();
							if (next[i]) next[i] = { ...next[i], selected: walked };
							return next;
						});
					}
				},
				[loadLevel]
			);

			useEffect(() => {
				void openAt(startPath || "", focusPath || "");
			}, [openAt, startPath, focusPath]);

			const enterDir = useCallback(
				async (index, entry) => {
					setLevels((prev) => {
						const next = prev.slice(0, index + 1);
						next[index] = { ...next[index], selected: entry.path };
						return next;
					});
					await loadLevel(index + 1, entry.path);
					// Keep the newest column in view.
					requestAnimationFrame(() => {
						const el = columnsRef.current;
						if (el) el.scrollLeft = el.scrollWidth;
					});
				},
				[loadLevel]
			);

			const goUp = useCallback(() => {
				setLevels((prev) => (prev.length > 1 ? prev.slice(0, prev.length - 1) : prev));
			}, []);

			useEffect(() => {
				const onKey = (e) => {
					if (e.key === "Escape") onClose();
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [onClose]);

			const deepest = levels.length ? levels[levels.length - 1] : null;

			/**
			 * A column is as wide as its longest entry needs, with the name
			 * held between 10 and 30 characters: a long file name is cut off
			 * with an ellipsis (and, for a wide CJK name, by the column's own
			 * width), while a short one still leaves a readable column.
			 * Hovering or focusing its row floats the full name over the
			 * columns — but only when the text really is cut; a bubble
			 * repeating a name that already fits would only be noise.
			 *
			 * The bubble lives in the scrim rather than in the row: a column
			 * scrolls and clips its own overflow, so a tooltip inside it would
			 * be cut off. Positions are scrim-relative, and the layout effect
			 * below keeps the bubble inside the panel.
			 */
			const hideNameTip = useCallback(() => setNameTip(null), []);

			const showNameTip = useCallback((node) => {
				const scrim = scrimRef.current;
				if (!node || !scrim) return;
				// A name clipped at 30 characters may still fit the column, so
				// data-full marks it as cut even when nothing overflows.
				const full = node.getAttribute("data-full");
				if (!full && node.scrollWidth <= node.clientWidth + 1) {
					setNameTip(null);
					return;
				}
				const box = scrim.getBoundingClientRect();
				const rect = node.getBoundingClientRect();
				setNameTip({
					text: full || node.textContent,
					left: rect.left - box.left,
					top: rect.bottom - box.top + 6,
					anchorTop: rect.top - box.top,
				});
			}, []);

			const nameTipProps = {
				onMouseEnter: (event) => showNameTip(event.currentTarget.querySelector(".kb-pick-name")),
				onMouseLeave: hideNameTip,
				// Keyboard readers get the same reveal when the row takes focus.
				onFocus: (event) => showNameTip(event.currentTarget.querySelector(".kb-pick-name")),
				onBlur: hideNameTip,
			};

			useLayoutEffect(() => {
				const node = nameTipRef.current;
				const scrim = scrimRef.current;
				if (!nameTip || !node || !scrim) return;
				const pad = 10;
				const box = scrim.getBoundingClientRect();
				const width = node.offsetWidth;
				const height = node.offsetHeight;
				const left = Math.min(Math.max(pad, nameTip.left), Math.max(pad, box.width - width - pad));
				// Below the row by default; flip above only when it would leave
				// the panel. The first render already sits next to the row, so
				// this pass just nudges an edge case before paint.
				let top = nameTip.top;
				if (top + height > box.height - pad) top = nameTip.anchorTop - height - 6;
				top = Math.min(Math.max(pad, top), Math.max(pad, box.height - height - pad));
				if (left !== nameTip.left || top !== nameTip.top) {
					setNameTip({ ...nameTip, left, top });
				}
			}, [nameTip]);

			useEffect(() => {
				if (!nameTip) return undefined;
				// A column scrolling under the pointer would leave the bubble at
				// the old spot, so any scroll or resize simply dismisses it.
				const hide = () => setNameTip(null);
				window.addEventListener("resize", hide);
				window.addEventListener("scroll", hide, true);
				return () => {
					window.removeEventListener("resize", hide);
					window.removeEventListener("scroll", hide, true);
				};
			}, [nameTip]);

			const column = (level, index) =>
				h(
					"div",
					{ className: "kb-col", key: "col" + index },
					level.entries.length
						? level.entries.map((entry) => {
								const name = pickNameAttrs(entry.name);
								return entry.kind === "dir"
									? h(
											"button",
											{
												key: entry.path,
												type: "button",
												className: "kb-pick-row",
												"data-on": level.selected === entry.path ? "1" : undefined,
												onClick: () => void enterDir(index, entry),
												...nameTipProps,
											},
											h("span", { className: "kb-pick-icon" }, "📁"),
											h("span", name.attrs, name.label),
											h("span", { className: "kb-pick-arrow" }, "›")
									  )
									: h(
											"button",
											{
												key: entry.path,
												type: "button",
												className: "kb-pick-row kb-pick-file",
												// The document already open stays marked, so coming
												// back to the picker shows where the reader is.
												"data-on": focusPath === entry.path ? "1" : undefined,
												onClick: () => onPickFile(entry.path, level.path),
												...nameTipProps,
											},
											h("span", { className: "kb-pick-icon" }, "📄"),
											h("span", name.attrs, name.label),
											h(
												"span",
												{ className: "kb-pick-size" },
												Math.max(1, Math.round((entry.size || 0) / 1024)) + " KB"
											)
									  )
						  })
						: h("div", { className: "kb-pick-empty" }, t("noSubdir"))
				);

			return h(
				"div",
				{
					className: "kb-scrim",
					ref: scrimRef,
					onMouseDown: (e) => {
						if (e.target === e.currentTarget) onClose();
					},
				},
				h(
					"div",
					{ className: "kb-modal", role: "dialog", "aria-label": t("pickerTitle") },
					h(
						"div",
						{ className: "kb-modal-head" },
						h("span", { className: "kb-modal-glyph" }, "📂"),
						h("span", { className: "kb-modal-title" }, t("pickerTitle")),
						h("span", { className: "kb-grow" }),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn",
								title: t("up"),
								disabled: levels.length < 2,
								onClick: goUp,
							},
							"↑"
						),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn kb-refresh-btn",
								title: t("refreshAll"),
								disabled: busy || refreshing,
								onClick: () => void refreshDirectory(),
							},
							h("span", { className: busy || refreshing ? "kb-spin-glyph" : "" }, "⟳")
						),
						onNewDocument
							? h(
									"button",
									{
										type: "button",
										className: "kb-newdoc-plus-btn",
										title: t("newDocument"),
										"aria-label": t("newDocument"),
										onClick: onNewDocument,
									},
									"+"
							  )
							: null,
						h("button", { type: "button", className: "kb-btn", onClick: onClose }, t("cancel"))
					),
					error ? h("div", { className: "kb-pick-error" }, error) : null,
					h(
						"div",
						{ className: "kb-cols", ref: columnsRef },
						levels.length
							? levels.map(column)
							: h("div", { className: "kb-col" }, h("div", { className: "kb-pick-empty" }, t("loading")))
					),
				),
				nameTip
					? h(
							"div",
							{
								ref: nameTipRef,
								className: "kb-pick-tip",
								role: "tooltip",
								style: { left: nameTip.left + "px", top: nameTip.top + "px" },
							},
							nameTip.text
					  )
					: null
			);
		}

		/* ---------------------------------------------------------------
		   AI dialogs
		   --------------------------------------------------------------- */

		function KbDialog(props) {
			const { title, glyph, onClose, children, footer, className, t, closeDisabled } = props;
			useEffect(() => {
				const onKey = (event) => {
					if (event.key === "Escape" && !closeDisabled) onClose();
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [onClose, closeDisabled]);
			return h(
				"div",
				{
					className: "kb-scrim",
					onMouseDown: (event) => {
						if (!closeDisabled && event.target === event.currentTarget) onClose();
					},
				},
				h(
					"div",
					{
						className: "kb-modal kb-modal-narrow " + (className || ""),
						role: "dialog",
						"aria-modal": "true",
						"aria-label": title,
					},
					h(
						"div",
						{ className: "kb-modal-head" },
						h("span", { className: "kb-modal-glyph" }, glyph || "✦"),
						h("span", { className: "kb-modal-title" }, title),
						h("span", { className: "kb-grow" }),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn",
								title: t("close"),
								disabled: Boolean(closeDisabled),
								onClick: onClose,
							},
							"✕"
						)
					),
					children,
					footer ? h("div", { className: "kb-modal-foot" }, footer) : null
				)
			);
		}

		/** Reusable model picker for the reading dialogs. */
		function ModelSelect(props) {
			const { assistant, modelCatalog, assistantLabel, disabled, t, onAssistantChange } = props;
			const modelValue = assistantKey(assistant);
			const groups = [];
			let found = false;
			for (const provider of (modelCatalog && modelCatalog.providers) || []) {
				const options = (provider.models || []).map((entry) => {
					const value = provider.id + "|" + entry.id;
					if (value === modelValue) found = true;
					return h("option", { key: value, value }, entry.name || entry.id);
				});
				if (options.length) {
					groups.push(h("optgroup", { key: provider.id, label: provider.name || provider.id }, options));
				}
			}
			if (assistant && !found) {
				groups.unshift(
					h("option", { key: modelValue, value: modelValue }, assistantLabel || assistant.model)
				);
			}
			return h(
				"select",
				{
					className: "kb-model-select",
					"aria-label": t("model"),
					value: modelValue,
					disabled: disabled || !groups.length,
					title: assistantLabel || (assistant ? assistant.model : ""),
					onChange: (event) => {
						const value = String(event.target.value);
						const cut = value.indexOf("|");
						if (cut < 0) return;
						const provider = value.slice(0, cut);
						const model = value.slice(cut + 1);
						if (provider && model && onAssistantChange) onAssistantChange({ provider, model });
					},
				},
				groups.length ? groups : h("option", { value: "" }, t("modelLoading"))
			);
		}

		/* ---------------------------------------------------------------
		   阅读会话 store（解释 / 追问）
		   --------------------------------------------------------------- */

		/**
		 * 解释弹窗必须活得比它所在的页面久：切到别的面板会让文档站整页
		 * 卸载，弹窗和正在流式输出的回答都跟着消失。状态放在模块作用域，
		 * 组件卸载后依然在；localStorage 再兜一层，刷新页面也能回来。
		 */
		const READING_KEY = "doc-vault:reading";
		const READING_MAX_TURNS = 12;
		const reading = {
			mode: "",
			target: null,
			turns: [],
			busy: false,
			question: "",
			listeners: new Set(),
			controller: null,
			seq: 0,
		};
		let readingFlushTimer = 0;

		function readingSnapshot() {
			return {
				mode: reading.mode,
				target: reading.target,
				turns: reading.turns,
				busy: reading.busy,
				question: reading.question,
			};
		}

		function readingNotify() {
			const snapshot = readingSnapshot();
			for (const listener of Array.from(reading.listeners)) {
				try {
					listener(snapshot);
				} catch (e) {
					/* 一个订阅者出错不能影响其他订阅者 */
				}
			}
			readingSchedulePersist();
		}

		function subscribeReading(listener) {
			reading.listeners.add(listener);
			try {
				listener(readingSnapshot());
			} catch (e) {
				/* ignore */
			}
			return () => reading.listeners.delete(listener);
		}

		/** 流式输出时不要每段文字都写一次存储，攒一批再写。 */
		function readingSchedulePersist() {
			if (readingFlushTimer) return;
			readingFlushTimer = setTimeout(() => {
				readingFlushTimer = 0;
				persistReading();
			}, 400);
		}

		/** 只存必要的东西：目标、轮次和答案，够页面回来时重建弹窗。 */
		function persistReading() {
			try {
				if (!reading.mode || !reading.target) {
					localStorage.removeItem(READING_KEY);
					return;
				}
				const turns = reading.turns.slice(-READING_MAX_TURNS).map((turn) => ({
					id: turn.id,
					kind: turn.kind,
					asked: turn.asked,
					question: turn.question,
					answer: String(turn.answer || "").slice(0, 8000),
					status: turn.status,
					error: turn.error || "",
					interrupted: Boolean(turn.interrupted),
				}));
				localStorage.setItem(
					READING_KEY,
					JSON.stringify({ mode: reading.mode, target: reading.target, turns })
				);
			} catch (e) {
				/* 存储不可用时，内存里的状态仍然有效 */
			}
		}

		/** 页面刷新后把上一次的阅读会话捡回来。 */
		function restoreReading() {
			if (reading.target) return;
			try {
				const raw = localStorage.getItem(READING_KEY);
				if (!raw) return;
				const parsed = JSON.parse(raw);
				if (!parsed || typeof parsed !== "object") return;
				const mode = parsed.mode === "ask" ? "ask" : parsed.mode === "explain" ? "explain" : "";
				const target = parsed.target && typeof parsed.target === "object" ? parsed.target : null;
				if (!mode || !target || typeof target.text !== "string") return;
				const turns = Array.isArray(parsed.turns) ? parsed.turns : [];
				reading.mode = mode;
				reading.target = target;
				reading.turns = turns.map((turn, index) => ({
					id: turn.id || "restored-" + index,
					kind: turn.kind || "ask",
					asked: turn.asked || "",
					question: turn.question || "",
					answer: String(turn.answer || ""),
					// 刷新会丢掉正在流式输出的那一轮，它不会再回来。
					status: turn.status === "loading" ? "error" : turn.status || "done",
					error: turn.status === "loading" ? "" : turn.error || "",
					interrupted: turn.status === "loading" ? true : Boolean(turn.interrupted),
				}));
			} catch (e) {
				/* 存储不可用或内容损坏 */
			}
		}

		// 上一次没看完的阅读会话，等页面回来时还在。
		restoreReading();

		function readingUpdateTurn(id, patch) {
			const index = reading.turns.findIndex((turn) => turn.id === id);
			if (index < 0) return;
			const next = reading.turns.slice();
			next[index] = { ...next[index], ...patch };
			reading.turns = next;
			readingNotify();
		}

		function readingRemoveTurn(id) {
			if (!reading.turns.some((turn) => turn.id === id)) return;
			reading.turns = reading.turns.filter((turn) => turn.id !== id);
			readingNotify();
		}

		/**
		 * 服务器那边存着每一轮的回答。页面被重新挂载时（切面板、刷新），
		 * 用它把本地记下的答案补齐——尤其是刷新打断了的那一轮。
		 */
		async function syncReadingFromServer() {
			const path = reading.target && reading.target.path;
			if (!path || !reading.turns.length) return;
			try {
				const data = await api("/history?path=" + encodeURIComponent(path));
				const items = ((data && data.items) || []).filter(
					(item) => item.kind === "explain" || item.kind === "ask"
				);
				if (!items.length) return;
				// 对齐末尾：最近的本地一轮对应最近的一条服务端记录。
				let offset = items.length - reading.turns.length;
				const next = reading.turns.map((turn) => {
					const found = items[offset];
					offset += 1;
					if (!found) return turn;
					// 还在流式输出的那一轮由本地负责，不动它。
					if (turn.status === "loading") return turn;
					const answer = found.answer || "";
					if (!answer && !found.error) return turn;
					return {
						...turn,
						answer: answer || turn.answer,
						status: found.status === "failed" ? "error" : "done",
						error: found.error || "",
						interrupted: false,
					};
				});
				reading.turns = next;
				readingNotify();
			} catch (e) {
				/* 服务器上还没有这一轮 */
			}
		}

		/** 打开一次阅读会话：解释会立刻开始，追问等读者输入。 */
		function readingOpen(mode, target, options) {
			const opts = options || {};
			if (reading.controller) {
				try {
					reading.controller.abort();
				} catch (e) {
					/* ignore */
				}
				reading.controller = null;
			}
			reading.mode = mode;
			reading.target = target;
			reading.turns = [];
			reading.busy = false;
			reading.question = "";
			reading.seq += 1;
			readingNotify();
			if (mode === "explain") readingStartTurn("", "explain", opts);
		}

		/** 关掉弹窗：正在流式输出的那一轮就此中止。 */
		function readingClose() {
			if (reading.controller) {
				try {
					reading.controller.abort();
				} catch (e) {
					/* ignore */
				}
				reading.controller = null;
			}
			reading.mode = "";
			reading.target = null;
			reading.turns = [];
			reading.busy = false;
			reading.question = "";
			readingNotify();
			persistReading();
		}

		function readingSetQuestion(value) {
			reading.question = value;
			readingNotify();
		}

		function readingStartTurn(asked, kind, options) {
			const opts = options || {};
			if (reading.busy || !reading.target) return;
			reading.busy = true;
			reading.question = "";
			reading.seq += 1;
			const id = "turn-" + reading.seq;
			reading.turns = reading.turns.concat({
				id,
				kind,
				asked,
				question: kind === "explain" ? opts.t("explainSelection") : asked,
				answer: "",
				status: "loading",
				error: "",
				interrupted: false,
			});
			readingNotify();
			void streamReadingTurn(id, asked, kind, opts);
		}

		/**
		 * 跑一轮问答。请求挂在 store 上而不是组件上，所以页面被卸载后
		 * 这一轮照样跑完，读者回来时能看到完整答案。
		 */
		async function streamReadingTurn(turnId, asked, kind, options) {
			const opts = options || {};
			const t = opts.t;
			const target = reading.target || {};
			const controller = new AbortController();
			reading.controller = controller;
			let answer = "";
			let sawDone = false;
			let flushTimer = 0;
			const flush = () => {
				if (flushTimer) return;
				flushTimer = setTimeout(() => {
					flushTimer = 0;
					readingUpdateTurn(turnId, { answer });
				}, 60);
			};
			try {
				const res = await fetch(API + (kind === "explain" ? "/explain" : "/ask"), {
					method: "POST",
					credentials: "same-origin",
					headers: {
						accept: "text/event-stream",
						"content-type": "application/json",
						"x-mdb-write": "1",
					},
					body: JSON.stringify({
						path: target.path || "",
						mode: kind,
						text: target.text || "",
						section: target.section || "",
						docTitle: target.docTitle || "",
						context: target.context || "",
						question: asked,
						provider: opts.provider || "",
						model: opts.model || "",
					}),
					signal: controller.signal,
				});
				if (!res.ok) {
					const body = await res.json().catch(() => ({}));
					throw new Error(body.error || "HTTP " + res.status);
				}
				// The first reading turn may have just created the Session.
				void refreshSidebarHiding();
				if (!res.body) throw new Error("当前浏览器不支持流式读取");
				const reader = res.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				let done = false;
				const consume = (payload) => {
					if (!payload) return;
					if (payload.error) throw new Error(payload.error);
					if (typeof payload.delta === "string") {
						answer += payload.delta;
						flush();
					}
					if (payload.done) {
						sawDone = true;
						done = true;
					}
				};
				while (!done) {
					const part = await reader.read();
					if (part.done) break;
					buffer += decoder.decode(part.value, { stream: true });
					let cut = buffer.indexOf("\n\n");
					while (cut >= 0) {
						const frame = buffer.slice(0, cut);
						buffer = buffer.slice(cut + 2);
						for (const line of frame.split("\n")) {
							if (!line.startsWith("data:")) continue;
							const raw = line.slice(5).trim();
							if (!raw) continue;
							let payload;
							try {
								payload = JSON.parse(raw);
							} catch (e) {
								continue;
							}
							consume(payload);
						}
						cut = buffer.indexOf("\n\n");
					}
				}
				buffer += decoder.decode();
				if (!done && buffer.trim()) {
					for (const line of buffer.split("\n")) {
						if (!line.startsWith("data:")) continue;
						const raw = line.slice(5).trim();
						if (!raw) continue;
						let payload;
						try {
							payload = JSON.parse(raw);
						} catch (e) {
							continue;
						}
						consume(payload);
					}
				}
				if (!sawDone && !controller.signal.aborted) throw new Error(t("askInterrupted"));
				readingUpdateTurn(turnId, { answer, status: "done" });
			} catch (e) {
				if (!controller.signal.aborted) {
					readingUpdateTurn(turnId, {
						status: "error",
						error: e && e.message ? e.message : String(e),
					});
				}
			} finally {
				if (flushTimer) clearTimeout(flushTimer);
				if (reading.controller === controller) reading.controller = null;
				reading.busy = false;
				readingNotify();
			}
		}

		/**
		 * 划词阅读会话：解释和追问共用一个弹窗，每一轮都写进这篇文章的
		 * Session。回答结束后输入框还在，可以接着追问；关掉再打开也能继续
		 * 这篇文章的上下文。
		 */
		function ReadingDialog(props) {
			const { t, assistant, assistantLabel, modelCatalog, onAssistantChange } = props;
			const [state, setState] = useState(() => readingSnapshot());
			const [copied, setCopied] = useState(false);
			const transcriptRef = useRef(null);
			const copyTimer = useRef(0);

			useEffect(() => subscribeReading(setState), []);

			useEffect(() => {
				return () => {
					if (copyTimer.current) clearTimeout(copyTimer.current);
				};
			}, []);

			const { mode, target, turns, busy, question } = state;
			const text = target ? target.text : "";

			const options = () => ({
				t,
				provider: assistant ? assistant.provider : "",
				model: assistant ? assistant.model : "",
			});

			useEffect(() => {
				const el = transcriptRef.current;
				if (!el) return;
				const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
				if (nearBottom) el.scrollTop = el.scrollHeight;
			}, [turns]);

			const submit = () => {
				const asked = question.trim();
				if (!asked || busy) return;
				readingStartTurn(asked, "ask", options());
			};

			const last = turns.length ? turns[turns.length - 1] : null;
			const retry = () => {
				if (!last || last.status !== "error" || busy) return;
				readingRemoveTurn(last.id);
				readingStartTurn(last.asked, last.kind, options());
			};

			const latestAnswer = turns.reduce((found, turn) => (turn.answer ? turn.answer : found), "");

			const copy = async () => {
				if (!latestAnswer) return;
				try {
					await writeClipboard(latestAnswer);
					setCopied(true);
					if (copyTimer.current) clearTimeout(copyTimer.current);
					copyTimer.current = setTimeout(() => setCopied(false), 1600);
				} catch (e) {
					/* the button simply stays uncopied */
				}
			};

			const renderAnswer = (answer) => {
				try {
					return mdRenderSite(answer, { prefix: "kb-ask" });
				} catch (e) {
					return "";
				}
			};

			const body = h(
				"div",
				{ className: "kb-explain kb-reading" },
				h("blockquote", { className: "kb-explain-quote" }, text),
				h(
					"div",
					{ className: "kb-reading-transcript", ref: transcriptRef },
					turns.length
						? turns.map((turn) =>
								h(
									"div",
									{ key: turn.id, className: "kb-reading-turn", "data-status": turn.status },
									h(
										"div",
										{ className: "kb-ask-question" },
										h(
											"span",
											{ className: "kb-ask-question-label" },
											turn.kind === "explain" ? t("explainLabel") : t("askQuestionLabel")
										),
										h("span", { className: "kb-ask-question-text" }, turn.question)
									),
									turn.answer
										? h("div", {
												className: "kb-explain-body",
												dangerouslySetInnerHTML: { __html: renderAnswer(turn.answer) },
										  })
										: null,
									turn.status === "loading"
										? h(
												"div",
												{ className: "kb-loading" },
												h("span", { className: "kb-spinner" }),
												t("askLoading")
										  )
										: null,
									turn.error
										? h("div", { className: "kb-banner" }, turn.error)
										: turn.interrupted
										? h("div", { className: "kb-banner" }, t("readingInterrupted"))
										: null
								)
						  )
						: h(
								"div",
								{ className: "kb-reading-empty" },
								mode === "explain" ? t("explainStarting") : t("askStart")
						  )
				)
			);

			const compose = h(
				"div",
				{ className: "kb-reading-compose" },
				h("textarea", {
					className: "kb-revise-input kb-reading-input",
					rows: 2,
					value: question,
					placeholder: mode === "explain" ? t("askFollowPlaceholder") : t("askPlaceholder"),
					disabled: busy,
					onChange: (event) => readingSetQuestion(event.target.value),
					onKeyDown: (event) => {
						if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
							event.preventDefault();
							submit();
						}
					},
				}),
				h(
					"div",
					{ className: "kb-reading-actions" },
					h("span", { className: "kb-model-label" }, t("model")),
					h(ModelSelect, {
						assistant,
						modelCatalog,
						assistantLabel,
						disabled: busy,
						t,
						onAssistantChange,
					}),
					h("span", { className: "kb-grow" }),
					last && last.status === "error"
						? h("button", { key: "retry", type: "button", className: "kb-btn", onClick: retry }, t("retry"))
						: null,
					latestAnswer
						? h(
								"button",
								{ key: "copy", type: "button", className: "kb-btn", onClick: () => void copy() },
								copied ? t("explainCopied") : t("explainCopy")
						  )
						: null,
					h(
						"button",
						{
							key: "ask",
							type: "button",
							className: "kb-btn kb-btn-primary",
							disabled: busy || !question.trim(),
							onClick: submit,
						},
						busy ? t("askLoading") : t("askSubmit")
					),
					h("button", { key: "close", type: "button", className: "kb-btn", onClick: readingClose }, t("close"))
				)
			);
			// The follow-up box belongs to a finished answer: keep it out of the
			// way while the explanation or the next turn is still streaming.
			const footer = busy ? null : compose;

			return h(
				KbDialog,
				{
					title: mode === "explain" ? t("explainTitle") : t("askTitle"),
					glyph: mode === "explain" ? "✦" : "❓",
					t,
					onClose: readingClose,
					footer,
				},
				body
			);
		}

		function ReviseDialog(props) {
			const {
				doc,
				t,
				onClose,
				assistant,
				modelCatalog,
				onAssistantChange,
				assistantLabel,
				selection,
				initialInstruction,
				onStarted,
				onOpenSession,
			} = props;
			const [instruction, setInstruction] = useState(initialInstruction || "");
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [history, setHistory] = useState(null);
			const [historyBusy, setHistoryBusy] = useState(true);
			const [historyError, setHistoryError] = useState("");
			const aliveRef = useRef(true);

			useEffect(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
				};
			}, []);

			// The article owns one Session; the dialog shows what already happened
			// there (revisions, explanations, follow-up questions) before starting
			// another turn in the same conversation.
			useEffect(() => {
				let alive = true;
				setHistoryBusy(true);
				api("/history?path=" + encodeURIComponent(doc.path))
					.then((data) => {
						if (!alive) return;
						setHistory(data);
						setHistoryError("");
					})
					.catch((e) => {
						if (alive) setHistoryError(e && e.message ? e.message : String(e));
					})
					.finally(() => {
						if (alive) setHistoryBusy(false);
					});
				return () => {
					alive = false;
				};
			}, [doc.path]);

			const close = () => {
				if (!busy) onClose();
			};

			const openConversation = () => {
				const id = history && history.sessionId ? history.sessionId : "";
				if (!id || !onOpenSession || busy) return;
				onOpenSession(id);
				onClose();
			};

			const start = async () => {
				const request = instruction.trim();
				if (!request || busy) return;
				setBusy(true);
				setError("");
				try {
					const body = await api("/revise", {
						method: "POST",
						body: {
							path: doc.path,
							instruction: request,
							selection: selection || "",
							provider: assistant ? assistant.provider : "",
							model: assistant ? assistant.model : "",
						},
					});
					if (!aliveRef.current) return;
					// A new revision may have created this article's Session.
					void refreshSidebarHiding();
					if (onStarted) onStarted(body);
					onClose();
				} catch (e) {
					if (!aliveRef.current) return;
					setError(e && e.message ? e.message : String(e));
					setBusy(false);
					// The fast path to the Session also covers a busy conversation.
					if (e && e.sessionId && history) setHistory({ ...history, sessionId: e.sessionId });
				}
			};

			// The revision dialog is about editing; explanation turns have no
			// reader-typed instruction and only add noise here.
			const allHistoryItems = (history && history.items) || [];
			const items = allHistoryItems.filter((item) => item.kind !== "explain");
			const sessionId = history && history.sessionId ? history.sessionId : "";

			const kindLabel = (kind) =>
				kind === "create"
					? t("historyCreate")
					: kind === "explain"
					? t("historyExplain")
					: kind === "ask"
					? t("historyAsk")
					: t("historyRevise");
			const renderAnswer = (answer) => {
				try {
					return mdRenderSite(answer, { prefix: "kb-ask" });
				} catch (e) {
					return "";
				}
			};

			const historySection = h(
				"div",
				{ className: "kb-revise-history" },
				h(
					"div",
					{ className: "kb-revise-history-head" },
					h("span", { className: "kb-revise-history-title" }, t("historyTitle")),
					items.length ? h("span", { className: "kb-revise-history-count" }, " · " + items.length) : null,
					h("span", { className: "kb-grow" }),
					sessionId
						? h(
								"button",
								{
									type: "button",
									className: "kb-btn kb-btn-small",
									disabled: busy,
									title: t("historyOpenSessionHint"),
									onClick: openConversation,
								},
								t("historyOpenSession")
						  )
						: null
				),
				historyBusy ? h("div", { className: "kb-revise-history-hint" }, t("loading")) : null,
				historyError ? h("div", { className: "kb-banner" }, historyError) : null,
				!historyBusy && !historyError
					? items.length
						? h(
								"div",
								{ className: "kb-revise-history-list" },
								items.map((item, index) =>
									h(
										"details",
										{
											key: item.id,
											className: "kb-revise-history-item",
											open:
												index === items.length - 1 &&
												(item.status === "running" || item.status === "queued")
													? true
													: undefined,
										},
										h(
											"summary",
											{ className: "kb-revise-history-summary" },
											h(
												"span",
												{ className: "kb-history-kind", "data-kind": item.kind },
												kindLabel(item.kind)
											),
											h(
												"span",
												{ className: "kb-history-prompt" },
												item.prompt || kindLabel(item.kind)
											),
											h(
												"span",
												{ className: "kb-history-when" },
												workTimeLabel(item.at, t)
											),
											h(
												"span",
												{ className: "kb-history-status", "data-status": item.status },
												item.status === "queued"
													? t("workQueued")
													: item.status === "running"
													? t("historyRunning")
													: item.status === "failed"
													? t("workFailed")
													: t("workDone")
											)
										),
										item.error
											? h("div", { className: "kb-history-error" }, item.error)
											: null,
										item.answer
											? h("div", {
													className: "kb-explain-body kb-history-answer",
													dangerouslySetInnerHTML: { __html: renderAnswer(item.answer) },
											  })
											: h(
													"div",
													{ className: "kb-history-empty" },
													item.status === "queued"
														? t("historyQueuedHint")
														: item.status === "running"
														? t("historyRunningHint")
														: t("historyNoAnswer")
											  )
									)
								)
						  )
						: h(
								"div",
								{ className: "kb-revise-history-hint" },
								sessionId
									? allHistoryItems.length
										? t("historyNoRevise")
										: t("historyEmpty")
									: t("historyNoSession")
						  )
					: null
			);

			const body = h(
				"div",
				{ className: "kb-revise-form" },
				selection
					? h(
							"div",
							{ className: "kb-revise-selection-wrap" },
							h("div", { className: "kb-revise-selection-label" }, t("reviseSelectionLabel")),
							h("blockquote", { className: "kb-explain-quote kb-revise-selection" }, selection)
					  )
					: null,
				historySection,
				h("textarea", {
					className: "kb-revise-input",
					value: instruction,
					rows: 5,
					autoFocus: true,
					placeholder: t("revisePlaceholder"),
					disabled: busy,
					onChange: (event) => setInstruction(event.target.value),
					onKeyDown: (event) => {
						if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
							event.preventDefault();
							void start();
						}
					},
				}),
				error ? h("div", { className: "kb-banner" }, error) : null,
				busy
					? h("div", { className: "kb-loading" }, h("span", { className: "kb-spinner" }), t("reviseStarting"))
					: h("div", { className: "kb-revise-hint" }, t("reviseHintSession"))
			);

			const footer = [
				h("button", { key: "cancel", type: "button", className: "kb-btn", onClick: close, disabled: busy }, t("cancel")),
				h("span", { key: "grow", className: "kb-grow" }),
				h("span", { key: "model-label", className: "kb-model-label" }, t("model")),
				h(ModelSelect, {
					key: "model",
					assistant,
					modelCatalog,
					assistantLabel,
					disabled: busy,
					t,
					onAssistantChange,
				}),
				h(
					"button",
					{
						key: "start",
						type: "button",
						className: "kb-btn kb-btn-primary",
						disabled: busy || !instruction.trim(),
						onClick: () => void start(),
					},
					busy ? t("reviseStarting") : t("reviseStart")
				),
			];

			return h(
				KbDialog,
				{ title: t("reviseTitle"), glyph: "✎", t, onClose: close, footer, closeDisabled: busy },
				body
			);
		}

		/**
		 * Ask what to write, then hand the new document to a fresh Session. The
		 * agent picks the filename and title while working, so there is nothing
		 * to show here beyond the hand-off.
		 */
		function NewDocumentDialog(props) {
			const { t, rootPath, assistant, modelCatalog, assistantLabel, onClose, onStarted } = props;
			const [prompt, setPrompt] = useState("");
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [choice, setChoice] = useState(null);
			const aliveRef = useRef(true);

			useEffect(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
				};
			}, []);

			const close = () => {
				if (!busy) onClose();
			};

			const start = async () => {
				const text = prompt.trim();
				if (!text || busy) return;
				setBusy(true);
				setError("");
				try {
					const out = await api("/document", {
						method: "POST",
						body: {
							path: rootPath || "",
							prompt: text,
							provider: choice ? choice.provider : assistant ? assistant.provider : "",
							model: choice ? choice.model : assistant ? assistant.model : "",
						},
					});
					if (!aliveRef.current) return;
					if (onStarted) onStarted(out);
					onClose();
				} catch (e) {
					if (!aliveRef.current) return;
					setError(e && e.message ? e.message : String(e));
					setBusy(false);
				}
			};

			const modelValue = choice ? assistantKey(choice) : "";
			const groups = [];
			let found = false;
			for (const provider of (modelCatalog && modelCatalog.providers) || []) {
				const options = (provider.models || []).map((entry) => {
					const value = provider.id + "|" + entry.id;
					if (value === modelValue) found = true;
					return h("option", { key: value, value }, entry.name || entry.id);
				});
				if (options.length) {
					groups.push(h("optgroup", { key: provider.id, label: provider.name || provider.id }, options));
				}
			}
			if (choice && !found) {
				groups.unshift(h("option", { key: modelValue, value: modelValue }, choice.model));
			}
			const modelSelect = h(
				"select",
				{
					className: "kb-model-select",
					"aria-label": t("model"),
					value: modelValue,
					disabled: busy,
					onChange: (event) => {
						const value = String(event.target.value);
						const cut = value.indexOf("|");
						if (cut < 0) {
							setChoice(null);
							return;
						}
						setChoice({ provider: value.slice(0, cut), model: value.slice(cut + 1) });
					},
				},
				h(
					"option",
					{ value: "" },
					t("followCurrentModel") + (assistantLabel ? "（" + assistantLabel + "）" : "")
				),
				groups
			);

			const body = h(
				"div",
				{ className: "kb-newdoc-form" },
				h("textarea", {
					className: "kb-revise-input kb-newdoc-input",
					rows: 5,
					autoFocus: true,
					value: prompt,
					placeholder: t("newDocPromptPlaceholder"),
					disabled: busy,
					onChange: (event) => setPrompt(event.target.value),
				}),
				h("div", { className: "kb-newdoc-hint" }, t("newDocHintSession")),
				h(
					"details",
					{ className: "kb-newdoc-model" },
					h("summary", null, t("modelOptional")),
					modelSelect
				),
				error ? h("div", { className: "kb-banner" }, error) : null,
				busy
					? h("div", { className: "kb-loading" }, h("span", { className: "kb-spinner" }), t("newDocStarting"))
					: null
			);

			const footer = [
				h("button", { key: "cancel", type: "button", className: "kb-btn", onClick: close, disabled: busy }, t("cancel")),
				h("span", { key: "grow", className: "kb-grow" }),
				h(
					"button",
					{
						key: "create",
						type: "button",
						className: "kb-btn kb-btn-primary",
						disabled: busy || !prompt.trim(),
						onClick: () => void start(),
					},
					busy ? t("newDocStarting") : t("newDocStart")
				),
			];

			return h(
				KbDialog,
				{ title: t("newDocument"), glyph: "📄", t, onClose: close, footer, className: "kb-newdoc-modal", closeDisabled: busy },
				body
			);
		}

		/* ---------------------------------------------------------------
		   Central page — document viewer
		   --------------------------------------------------------------- */

		/** owner/repo from a GitHub URL, or null. */
		function repoFromUrl(value) {
			const text = String(value || "").trim();
			if (!text) return null;
			const https = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/[^?#]*)?(?:[?#].*)?$/.exec(text);
			const ssh = /^git@github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(text);
			const hit = https || ssh;
			if (!hit) return null;
			return { owner: hit[1], repo: hit[2].replace(/\.git$/, "") };
		}

		/** Every document path the current source exposes. */
		function treePaths(data) {
			const out = [];
			for (const root of (data && data.roots) || []) {
				for (const file of root.files || []) out.push(file.path);
			}
			return out;
		}

		/* ---- In-document anchors ----
		   The tutorial pages carry a 目录 card whose links point at `#ch0`… and
		   `#case-a`…, but the renderer emits no heading ids, so nothing handled
		   them. Resolve the link against the section list instead of the DOM: in
		   HTML mode a chapter link switches sections, and in Markdown mode the
		   whole document is on screen so it just scrolls. */

		const ANCHOR_CH = /^ch-?(\d+)$/i;
		const ANCHOR_CASE = /^case-?([a-z])$/i;

		/** Lowercase, punctuation collapsed — good enough to compare an id to a title. */
		function anchorSlug(text) {
			return String(text || "")
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, "-")
				.replace(/^-+|-+$/g, "");
		}

		/** Which section an anchor points at; -1 when nothing matches. */
		function sectionForAnchor(id, sections) {
			const ch = ANCHOR_CH.exec(id);
			if (ch) {
				const n = ch[1];
				const re = new RegExp("^ch\\." + n + "(?![0-9])", "i");
				return sections.findIndex((section) => re.test(String(section.title || "").trim()));
			}
			const cs = ANCHOR_CASE.exec(id);
			if (cs) {
				const letter = cs[1].toUpperCase();
				const re = new RegExp("^案例\\s*" + letter, "i");
				return sections.findIndex((section) => re.test(String(section.title || "").trim()));
			}
			const want = anchorSlug(id);
			if (!want) return -1;
			return sections.findIndex((section) => {
				const slug = anchorSlug(section.title);
				return slug === want || slug.indexOf(want + "-") === 0;
			});
		}

		/** Instant scroll of the reading column to one element. */
		function scrollViewTo(root, el) {
			if (!root || !el) return;
			const top =
				el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
			root.scrollTop = Math.max(0, top - 20);
		}

		/** Bind the delegated anchor handler once per reading column. */
		function wireDocAnchors(root, getCtx) {
			if (!root || root.__kbAnchors) return;
			root.__kbAnchors = true;
			root.addEventListener("click", (event) => {
				const target = event.target;
				const link = target && target.closest ? target.closest('a[href^="#"]') : null;
				if (!link) return;
				// An in-document jump is ours to handle; the host must not treat
				// the href as a route change.
				event.preventDefault();
				const context = getCtx() || {};
				// The element the listener is bound to, not one remembered during
				// render: a re-render replaces the column, and scrolling the old
				// node would do nothing.
				const viewRoot = root;
				let id = String(link.getAttribute("href") || "").slice(1);
				try {
					id = decodeURIComponent(id);
				} catch (e) {
					/* keep the raw value */
				}
				if (!id) return;

				// 1) Something on the page already owns this id.
				let local = null;
				try {
					local = viewRoot.querySelector('[id="' + id.replace(/"/g, '\\"') + '"]');
				} catch (e) {
					local = null;
				}
				if (local) {
					scrollViewTo(viewRoot, local);
					return;
				}

				// 2) It names a chapter of this document.
				const sections = context.sections || [];
				const at = sectionForAnchor(id, sections);
				if (at < 0) return;

				if (context.mode === "html") {
					// Only one `#` section is on screen at a time, so jumping to
					// another chapter means switching to it.
					if (context.gotoSection) context.gotoSection(at, -1);
					return;
				}

				// 3) Markdown renders the whole file: scroll to that heading.
				const title = String((sections[at] && sections[at].title) || "").trim();
				if (!title) return;
				const heads = viewRoot.querySelectorAll("h1, h2, h3, h4, h5, h6");
				for (let i = 0; i < heads.length; i += 1) {
					if (String(heads[i].textContent || "").trim().indexOf(title) === 0) {
						scrollViewTo(viewRoot, heads[i]);
						return;
					}
				}
			});
		}

		/** Two headings name the same title when only spacing and punctuation differ. */
		function sameTitle(left, right) {
			const norm = (value) => String(value || "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
			const target = norm(left);
			return target !== "" && target === norm(right);
		}

		/** Compact token counts: 842, 12.4k, 1.8M. */
		function formatTokenCount(value) {
			const total = Number(value) || 0;
			if (total >= 1000000) return (total / 1000000).toFixed(1) + "M";
			if (total >= 1000) return (total / 1000).toFixed(1) + "k";
			return String(Math.round(total));
		}

		/** Relative time for the work list; anything older than a day shows a date. */
		function workTimeLabel(value, t) {
			const at = Number(value) || 0;
			if (!at) return "";
			const diff = Date.now() - at;
			if (diff < 60000) return t("workJustNow");
			if (diff < 3600000) return Math.round(diff / 60000) + t("workMinutesAgo");
			if (diff < 86400000) return Math.round(diff / 3600000) + t("workHoursAgo");
			const date = new Date(at);
			return date.getMonth() + 1 + "/" + date.getDate();
		}

		function KnowledgePage(props) {
			const t = props && props.t ? props.t : (key) => key;
			const openSession = props && props.openSession;

			const [tree, setTree] = useState(null);
			const [cssOk, setCssOk] = useState(true);
			const [styleAudit, setStyleAudit] = useState([]);
			// 阅读进度（0–1）：0 表示还在顶部，1 表示已经到底。
			const [readPct, setReadPct] = useState(0);
			const [config, setConfig] = useState(null);
			const [doc, setDoc] = useState(null);
			const [docError, setDocError] = useState(null);
			const [mode, setMode] = useState(view.mode);
			const [pickerOpen, setPickerOpen] = useState(false);
			const [syncing, setSyncing] = useState(false);
			const [committing, setCommitting] = useState(false);
			const [syncNotice, setSyncNotice] = useState("");
			const [error, setError] = useState(null);
			const [ctxMenu, setCtxMenu] = useState(null);
			// The reading dialog lives in a module-level store, so it survives
			// the panel being switched away and back.
			const [readingState, setReadingState] = useState(() => readingSnapshot());
			const [reviseOpen, setReviseOpen] = useState(false);
			const [reviseSeed, setReviseSeed] = useState({ selection: "", instruction: "" });
			const [newDocOpen, setNewDocOpen] = useState(false);
			const [assistant, setAssistant] = useState(() => readStoredAssistant());
			const [modelCatalog, setModelCatalog] = useState(null);
			// The work drawer: one row per document-site job. Jobs of the same
			// article share its Session, so a row opens the article's conversation.
			const [workOpen, setWorkOpen] = useState(false);
			const [workJobs, setWorkJobs] = useState(null);
			const [workBusy, setWorkBusy] = useState(false);
			const [workError, setWorkError] = useState("");
			const [workQuery, setWorkQuery] = useState("");
			// The row a just-started job owns, so the drawer can point at it.
			const [workFocus, setWorkFocus] = useState(null);
			const workListRef = useRef(null);

			const viewRef = useRef(null);
			const progressRaf = useRef(0);
			// The position to apply once the document's sections exist.
			const pendingPosition = useRef(null);
			const menuRef = useRef(null);
			const noticeTimer = useRef(0);
			const generationRef = useRef(0);
			// The anchor handler outlives any single render, so it reads the live
			// section list through this box instead of a captured closure value.
			const anchorCtx = useRef({});

			useEffect(() => {
				return () => {
					if (noticeTimer.current) clearTimeout(noticeTimer.current);
				};
			}, []);

			// The reading dialog is owned by the module-level store: the page
			// subscribes to it, so a panel switch that unmounts this page does
			// not take the open dialog (or its running answer) with it.
			useEffect(() => subscribeReading(setReadingState), []);

			// The server keeps every answer; use it to fill in what the local
			// copy missed (a reload cut the last turn short).
			useEffect(() => {
				void syncReadingFromServer();
			}, []);

			const setViewNode = useCallback((el) => {
				viewRef.current = el;
				if (el) wireDocAnchors(el, () => anchorCtx.current);
			}, []);

			const loadConfig = useCallback(async () => {
				try {
					setConfig(await api("/config"));
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				}
			}, []);

			/** The drawer's list; also polled while it is open so a running job settles. */
			const loadWork = useCallback(async () => {
				setWorkBusy(true);
				try {
					const out = await api("/jobs");
					setWorkJobs(Array.isArray(out.jobs) ? out.jobs : []);
					setWorkError("");
				} catch (e) {
					setWorkError(e && e.message ? e.message : String(e));
				} finally {
					setWorkBusy(false);
				}
			}, []);

			// The badge needs the list even while the drawer is closed: poll slowly
			// in the background and faster while something is running.
			useEffect(() => {
				void loadWork();
				const timer = window.setInterval(() => void loadWork(), 20000);
				return () => window.clearInterval(timer);
			}, [loadWork]);

			const runningWork = (workJobs || []).filter(
				(job) => job.status === "running" || job.status === "queued"
			).length;
			const shownWork = useMemo(() => {
				const list = workJobs || [];
				const query = workQuery.trim().toLowerCase();
				if (!query) return list;
				return list.filter((job) =>
					[job.title, job.path, job.docRel, job.kind]
						.filter(Boolean)
						.join(" ")
						.toLowerCase()
						.includes(query)
				);
			}, [workJobs, workQuery]);

			// One article is one Session, so every revision of that article shares
			// one row; an unbound create job keeps its own row until it is bound.
			const workGroups = useMemo(() => {
				const groups = new Map();
				for (const job of shownWork) {
					const key =
						job.docRel ||
						(job.kind === "revise" && job.path ? job.path : "") ||
						job.sessionId ||
						job.id;
					let group = groups.get(key);
					if (!group) {
						group = {
							key,
							sessionId: job.sessionId,
							jobs: [],
							latest: job,
							running: false,
							queued: false,
							failed: false,
						};
						groups.set(key, group);
					}
					group.jobs.push(job);
					if (job.status === "running") group.running = true;
					if (job.status === "queued") group.queued = true;
					if (job.status === "failed") group.failed = true;
					// The newest attempt of an article decides how the row reads; an
					// older failure is history, not the current verdict.
					if (Number(job.createdAt) > Number(group.latest.createdAt)) group.latest = job;
				}
				for (const group of groups.values()) {
					group.status = group.running
						? "running"
						: group.queued
						? "queued"
						: group.latest.status === "failed"
						? "failed"
						: group.failed
						? "partial"
						: "done";
					group.failure = group.jobs.find((job) => job.status === "failed");
				}
				return [...groups.values()];
			}, [shownWork]);

			useEffect(() => {
				if (!workOpen && runningWork === 0) return undefined;
				const timer = window.setInterval(() => void loadWork(), 5000);
				return () => window.clearInterval(timer);
			}, [workOpen, runningWork, loadWork]);

			// A job started from a dialog lands at the top; make sure the drawer
			// shows it even when the list was long.
			useEffect(() => {
				if (!workOpen || !workFocus) return;
				const host = workListRef.current;
				if (!host || !host.querySelector) return;
				const row = host.querySelector('[data-job="' + workFocus.id + '"]');
				if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
			}, [workOpen, workFocus, workJobs]);

			/** A dialog just handed its work to a Session: open the drawer on it. */
			const handleWorkStarted = useCallback(
				(out) => {
					const id = out && out.jobId ? out.jobId : "";
					setWorkFocus(id ? { id, at: Date.now() } : null);
					setWorkOpen(true);
					void loadWork();
				},
				[loadWork]
			);

			const closeWork = useCallback(() => {
				setWorkOpen(false);
				setWorkFocus(null);
			}, []);

			// The settings page saves through the same module; adopt its result
			// immediately instead of waiting for a remount.
			useEffect(() => {
				const watcher = (next) => setConfig(next);
				configWatchers.add(watcher);
				return () => configWatchers.delete(watcher);
			}, []);

			// Another window may change the source while this panel stays open.
			useEffect(() => {
				const onFocus = () => void loadConfig();
				window.addEventListener("focus", onFocus);
				return () => window.removeEventListener("focus", onFocus);
			}, [loadConfig]);

			const loadModels = useCallback(async () => {
				try {
					const data = await api("/models");
					setModelCatalog(data);
					const stored = readStoredAssistant();
					const selected = stored || (data && data.selected) || null;
					const known = selected && data && (data.providers || []).some(
						(provider) =>
							provider.id === selected.provider &&
							(provider.models || []).some((entry) => entry.id === selected.model)
					);
					const next = known ? selected : (data && data.selected) || selected;
					if (next) {
						setAssistant(next);
						saveStoredAssistant(next);
					}
				} catch (e) {
					// The picker falls back to the current model; generation still works.
				}
			}, []);

			const chooseAssistant = useCallback((next) => {
				setAssistant(next);
				saveStoredAssistant(next);
			}, []);

			const assistantLabel = useMemo(() => {
				if (!assistant) return "";
				const providers = (modelCatalog && modelCatalog.providers) || [];
				for (const provider of providers) {
					if (provider.id !== assistant.provider) continue;
					const hit = (provider.models || []).find((entry) => entry.id === assistant.model);
					if (hit) return hit.name || hit.id;
				}
				return assistant.model;
			}, [assistant, modelCatalog]);

			const openRevision = useCallback(
				(selection) => {
					const text = String(selection || "").trim().slice(0, 8000);
					setReviseSeed({ selection: text, instruction: "" });
					setReviseOpen(true);
				},
				[t]
			);

			/** Drop the open document and go back to a clean, empty view. */
			const resetDocument = useCallback(() => {
				view.file = "";
				view.scrollTop = 0;
				setDoc(null);
				setDocError(null);
				setSectionIndex(0);
				setActiveBlock(-1);
				if (viewRef.current) viewRef.current.scrollTop = 0;
			}, []);

			const refresh = useCallback(async (force) => {
				try {
					const data = await api("/tree" + (force ? "?refresh=1" : ""));
					setTree(data);
					if (data) generationRef.current = data.generation;
					setError(data.error || null);
					// Never close the open document because a repository update
					// briefly reports a different/empty file set. Source switches
					// reset explicitly; a real deletion is handled by an explicit
					// load, while auto updates must keep the reader in place.
					return data;
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
					return null;
				}
			}, [resetDocument]);

			const loadFile = useCallback(async (path, restoreScroll, keepOnError) => {
				view.file = path;
				rememberLastFile(path);
				setDocError(null);
				// Coming back to the panel restores where the reader was;
				// opening a file from the picker starts it at the top.
				const remembered = restoreScroll ? readPosition(path) : null;
				pendingPosition.current = remembered;
				if (!restoreScroll) rememberPosition(path, { section: 0, block: -1, scrollTop: 0 });
				try {
					const data = await api("/file?path=" + encodeURIComponent(path));
					setDoc(data);
					requestAnimationFrame(() => {
						const el = viewRef.current;
						if (el) {
							initNodeGraphs(el);
							PiMD.initCopy(el);
						}
					});
				} catch (e) {
					// An automatic refresh can race the repository checkout or a
					// scan. Keep the current document instead of blanking the view;
					// only an explicit open reports the failure and clears it.
					if (!keepOnError) {
						setDoc(null);
						setDocError(e && e.message ? e.message : String(e));
					}
				}
			}, []);

			/**
			 * The one refresh path shared by both refresh buttons and by the
			 * post-revision / post-create hooks:
			 *   repo mode: pull main, rescan, reload the open file;
			 *   local mode: rescan and reload only.
			 */
			const refreshAll = useCallback(async () => {
				setSyncing(true);
				let syncError = null;
				let action = "";
				try {
					const repoMode = Boolean(config && config.mode === "repo");
					if (repoMode) {
						try {
							const result = await api("/sync", { method: "POST", body: {} });
							action = result && result.sync ? result.sync.action : "";
						} catch (e) {
							syncError = e;
						}
					}
					const data = await refresh(true);
					const stillThere =
						view.file &&
						data &&
						data.roots &&
						data.roots.length &&
						treePaths(data).indexOf(view.file) >= 0;
					if (stillThere) await loadFile(view.file, true, true);
					if (syncError) setError(syncError && syncError.message ? syncError.message : String(syncError));
					else if (action === "local-changes") setSyncNotice(t("syncSkippedDirty"));
					else if (action === "status-error") setSyncNotice(t("syncSkippedStatus"));
					else if (action === "up-to-date") setSyncNotice(t("syncUpToDate"));
					else if (action === "updated" || action === "cloned") setSyncNotice(t("syncDone"));
					else if (!repoMode) setSyncNotice(t("refreshed"));
					return data;
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
					return null;
				} finally {
					setSyncing(false);
				}
			}, [config, refresh, loadFile, t]);

			/**
			 * Publish the local main on demand: commit every pending change,
			 * replay it on top of the remote, then push. Nothing else in this
			 * mode commits or pushes on its own.
			 */
			const commitLocal = useCallback(async () => {
				if (committing) return;
				setCommitting(true);
				setError(null);
				try {
					const result = await api("/commit", { method: "POST", body: {} });
					if (result && result.action === "clean") setSyncNotice(t("commitNothing"));
					else {
						setSyncNotice(
							t("committed") + (result && result.commit ? " " + String(result.commit).slice(0, 7) : "")
						);
					}
					await refresh(true);
					if (view.file) await loadFile(view.file, true, true);
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				} finally {
					setCommitting(false);
				}
			}, [committing, refresh, loadFile, t]);

			// A stable prefix keeps generated ids unique inside one document.
			const docPrefix = useMemo(
				() => "kb-" + String((doc && doc.name) || "doc").replace(/[^\w]/g, ""),
				[doc]
			);

			// Only Markdown files have Site / Markdown views, a heading outline
			// and revision. Everything else is listed and opened in RAW.
			const docIsMarkdown = !doc || (typeof doc.markdown === "boolean"
				? doc.markdown
				: MARKDOWN_FILE.test(doc.name || doc.path || ""));
			const docIsBinary = Boolean(doc && doc.binary);
			const onlyRaw = Boolean(doc && !docIsMarkdown);
			const shownMode = onlyRaw ? "raw" : mode;

			const docMeta = useMemo(
				() => (doc && docIsMarkdown ? parseFrontmatter(doc.content) : null),
				[doc, docIsMarkdown]
			);
			const currentDocTitle = (docMeta && docMeta.title) || (doc && doc.name) || "";

			// 组件固定文案的语言：只影响渲染结果，不改写作语法。
			const uiLang = (config && config.lang) || "zh";
			// 当前来源的根目录：本地媒体按它解析以 / 开头的路径。
			const rootPath = (config && config.active && config.active.path) || "";
			const renderLabels = useMemo(
				() =>
					uiLang === "en"
						? {
								concept: "◈ Concept",
								trap: "⚠ Pitfall",
								practice: "✓ Practice",
								note: "· Note",
								deep: "◆ Deep dive",
								evidence: "◈ Fact",
								claim: "✓ Self-reported",
								relay: "· Second-hand",
								inference: "◆ Inferred",
								fallback: "· Note",
								copy: "Copy",
								toc: "Contents",
								expand: "Expand",
								figureHint: "Click a node to expand",
								footnotes: "Notes",
								fnBack: "Back to reference",
						  }
						: null,
				[uiLang]
			);

			// 脚注定义可以放在文档任意位置，而 Site 模式按章节分别渲染，
			// 所以整篇的定义先收集好，再随每段一起交给渲染器。
			const docFootnotes = useMemo(() => {
				if (!doc || !docIsMarkdown) return [];
				const lines = String(doc.content || "").split("\n");
				const defs = [];
				for (let i = 0; i < lines.length; i += 1) {
					const m = /^\s*\[\^([^\]]+)\]:\s*(.*)$/.exec(lines[i]);
					if (!m) continue;
					let text = m[2];
					let j = i + 1;
					while (j < lines.length && /^(?:\s{2,}|\t)/.test(lines[j])) {
						text += " " + lines[j].trim();
						j += 1;
					}
					defs.push({ id: m[1], text });
					i = j - 1;
				}
				return defs;
			}, [doc, docIsMarkdown]);

			/* ---- Markdown mode: a plain preview, our tags removed ---- */
			const markdownHtml = useMemo(() => {
				if (!doc || !docIsMarkdown) return "";
				try {
					const plain = stripCustomTags(doc.content);
					// Reference definitions may live anywhere in the file, so they are
					// collected before rendering and passed down.
					const collected = mdCollectRefs(String(plain).split("\n"));
					// Not PiMD: that one demotes headings and rewrites the opening
					// quote, which is wrong for a faithful Markdown preview.
					return rewriteMedia(
						frontmatterHtml(parseFrontmatter(doc.content), true, uiLang) +
							mdRenderPlain(collected.lines.join("\n"), collected.refs),
						doc.path,
						rootPath
					);
				} catch (e) {
					return "<p class='kb-err'>渲染失败：" + PiMD.esc(e && e.message ? e.message : e) + "</p>";
				}
			}, [doc, docPrefix, docIsMarkdown, uiLang, rootPath, docFootnotes, renderLabels]);

			/* ---- HTML mode: split on `#`, then collapse on `##` ---- */
			const sections = useMemo(() => {
				if (!doc || !docIsMarkdown) return [];
				try {
					const meta = parseFrontmatter(doc.content);
					const header = frontmatterHtml(meta, false);
					const sectionList = splitSections(doc.content);
					const outline = sectionList.map((s) => s.title).filter(Boolean);
					return sectionList.map((section, index) => {
						const blocks = splitBlocks(section.lines);
						// A hero section lost its `#` heading to the section split;
						// put it back so renderHero can promote it to the h1.
						const isHero = /^\s*<!--\s*hero\b/.test(section.lines.join("\n"));
						if (isHero && blocks.length) {
							// The heading must sit INSIDE the hero block so renderHero
							// can promote it to h1; insert after the open marker.
							const lines = blocks[0].lines;
							const markerAt = lines.findIndex((l) => /^\s*<!--\s*hero\b/.test(l));
							const at = markerAt >= 0 ? markerAt + 1 : 0;
							lines.splice(at, 0, "# " + section.title);
						}
						const mapped = blocks.map((block, blockIndex) => ({
								title: block.title,
							html: rewriteMedia(
								mdRenderSite(sanitizeFigureLines(block.lines).join("\n"), {
									prefix: docPrefix + "-s" + index + "b" + blockIndex,
									pid: docPrefix + "-s" + index + "b" + blockIndex,
									footnotes: docFootnotes,
									labels: renderLabels,
									outline,
								}),
								doc.path,
								rootPath
							),
						}));

						return {
							title: section.title || (index === 0 && meta && meta.title ? meta.title : ""),
							index: index,
							isHero: isHero,
							// Kept apart from the blocks: a block's heading is rendered
							// by the wrapping <details>, so injecting the header into a
							// block body would put it *below* that heading.
							header: index === 0 ? header : "",
							blocks: mapped,
						};
					});
				} catch (e) {
					return [
						{
							title: "",
							index: 0,
							blocks: [
								{
									title: "",
									html: "<p class='kb-err'>渲染失败：" + PiMD.esc(e && e.message ? e.message : e) + "</p>",
								},
							],
						},
					];
				}
			}, [doc, docPrefix, docIsMarkdown, uiLang, rootPath, docFootnotes, renderLabels]);

			const [sectionIndex, setSectionIndex] = useState(0);
			const [activeBlock, setActiveBlock] = useState(-1);
			/**
			 * The section that carries the document's own title: the first `#`
			 * when it names the document, or the hero page that opens it. It is
			 * the cover page, not a chapter, so the outline lists it apart and the
			 * chapter count skips it.
			 */
			const coverIndex = useMemo(() => {
				if (!sections.length) return -1;
				const first = sections[0];
				if (!first || !first.title) return -1;
				// A hero section IS the title page: it carries the document's title
				// in its hero block, so it is a cover rather than a chapter.
				if (first.isHero) return 0;
				const meta = parseFrontmatter(doc && doc.content ? doc.content : "");
				const title = (meta && meta.title) || "";
				if (title && !sameTitle(first.title, title)) return -1;
				return 0;
			}, [sections, doc]);

			const chapterCount = sections.length - (coverIndex >= 0 ? 1 : 0);

			const activeSection = sections[sectionIndex] || sections[0] || null;

			/**
			 * Only the rendered Site view offers the explanation. Markdown and
			 * RAW stay untouched so their native selection behavior is preserved.
			 */
			const openExplainMenu = useCallback(
				(event) => {
					if (shownMode !== "html" || !doc || !viewRef.current) return;
					const selection = window.getSelection();
					if (!selection || selection.rangeCount === 0) return;
					const text = selection.toString().trim();
					if (!text) return;
					const range = selection.getRangeAt(0);
					const node = range.commonAncestorContainer;
					const element = node && node.nodeType === 3 ? node.parentElement : node;
					if (!element || !viewRef.current.contains(element)) return;
					event.preventDefault();
					const menuWidth = 156;
					const menuHeight = 172;
					const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8));
					const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8));
					setCtxMenu({
						x,
						y,
						text: text.slice(0, 8000),
						section: (activeSection && activeSection.title) || "",
						context: ((viewRef.current.innerText || viewRef.current.textContent || "") + "").slice(
							0,
							12000
						),
						// The reading turns belong to this article's Session.
						path: doc.path,
						docTitle: currentDocTitle,
					});
				},
				[shownMode, doc, activeSection, currentDocTitle]
			);

			useEffect(() => {
				if (!ctxMenu) return undefined;
				const close = (event) => {
					if (menuRef.current && event.target && menuRef.current.contains(event.target)) return;
					setCtxMenu(null);
				};
				const onKey = (event) => {
					if (event.key === "Escape") setCtxMenu(null);
				};
				window.addEventListener("mousedown", close, true);
				window.addEventListener("scroll", close, true);
				window.addEventListener("resize", close);
				window.addEventListener("keydown", onKey);
				return () => {
					window.removeEventListener("mousedown", close, true);
					window.removeEventListener("scroll", close, true);
					window.removeEventListener("resize", close);
					window.removeEventListener("keydown", onKey);
				};
			}, [ctxMenu]);

			// The scroll spy writes the same state the nav writes, so both have to
			// agree on the current block without waiting for a render.
			const blockRef = useRef(-1);
			const spyRaf = useRef(0);

			const markBlock = useCallback((blockIndex) => {
				if (blockRef.current === blockIndex) return;
				blockRef.current = blockIndex;
				setActiveBlock(blockIndex);
				rememberPosition(view.file, { block: blockIndex });
			}, []);

			/**
			 * Highlight the subsection the reader is inside. The blocks are the
			 * ## cards of the section on screen, and "inside" means the last card
			 * whose top has passed the reading line — the same judgement a点击
			 * makes, so the nav reacts identically either way.
			 */
			const syncOutline = useCallback(
				(root) => {
					if (!root || !root.querySelectorAll) return;
					const nodes = root.querySelectorAll("[data-block]");
					if (!nodes.length) {
						markBlock(-1);
						return;
					}
					const line = root.scrollTop + 140;
					let found = -1;
					for (let i = 0; i < nodes.length; i += 1) {
						if (nodes[i].offsetTop <= line) found = Number(nodes[i].getAttribute("data-block"));
						else break;
					}
					// A short last card can never reach the line, so the bottom of
					// the page always belongs to it.
					if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
						found = Number(nodes[nodes.length - 1].getAttribute("data-block"));
					}
					markBlock(found);
				},
				[markBlock]
			);

			/** Switch sections with a fade; land instantly, never smooth-scroll. */
			const gotoSection = useCallback((index, blockIndex) => {
				setSectionIndex(index);
				blockRef.current = blockIndex;
				setActiveBlock(blockIndex);
				view.scrollTop = 0;
				rememberPosition(view.file, { section: index, block: blockIndex, scrollTop: 0 });
				if (viewRef.current) viewRef.current.scrollTop = 0;
				if (blockIndex < 0) return;
				requestAnimationFrame(() => {
					const root = viewRef.current;
					if (!root) return;
					const el = root.querySelector('[data-block="' + blockIndex + '"]');
					if (!el) return;
					el.open = true;
					// Measured against the scroller, not offsetTop: offsetTop is
					// relative to the nearest positioned ancestor, which includes the
					// panel header and put the landing point past the title.
					const top =
						el.getBoundingClientRect().top -
						root.getBoundingClientRect().top +
						root.scrollTop;
					// Clear the card's own top padding so the whole title shows.
					root.scrollTop = Math.max(0, top - 20);
				});
			}, []);

			/**
			 * Where the footer button leads: the next `#` section of this document
			 * first, and only past the last one does it move to the next document.
			 * Stopping at a document boundary alone would skip the sections in
			 * between.
			 */
			const nextStop = useMemo(() => {
				if (!doc) return null;
				const after = sectionIndex + 1;
				if (after >= sections.length) return null;
				const section = sections[after];
				return {
					kind: "section",
					index: after,
					title: (section && section.title) || "§" + (after + 1),
				};
			}, [doc, sections, sectionIndex]);

			/**
			 * The mirror of nextStop: the previous chapter of this document.
			 * The cover is not a chapter, so the first chapter has no previous.
			 */
			const prevStop = useMemo(() => {
				if (!doc) return null;
				const before = sectionIndex - 1;
				if (before < 0 || before === coverIndex) return null;
				const section = sections[before];
				return {
					kind: "section",
					index: before,
					title: (section && section.title) || "§" + (before + 1),
				};
			}, [doc, sections, sectionIndex, coverIndex]);

			anchorCtx.current = {
				sections,
				sectionIndex,
				mode: shownMode,
				gotoSection,
			};

			// Where the reader lands in a document: the remembered position when
			// there is one, the beginning otherwise. The section index is per
			// document, so switching documents starts the new one at its top.
			const docPath = doc && doc.path ? doc.path : "";
			useEffect(() => {
				if (!docPath) return;
				const wanted = pendingPosition.current;
				pendingPosition.current = null;
				const count = sections.length || 1;
				const at = wanted ? Math.max(0, Math.min(wanted.section, count - 1)) : 0;
				const block = wanted ? wanted.block : -1;
				setSectionIndex(at);
				blockRef.current = block;
				setActiveBlock(block);
				view.scrollTop = wanted ? wanted.scrollTop : 0;
				// The section has to be on screen before the scroll lands.
				requestAnimationFrame(() => {
					requestAnimationFrame(() => {
						const el = viewRef.current;
						if (el) el.scrollTop = view.scrollTop;
					});
				});
			}, [docPath, sections]);

			// Which commit the clone sits on, for the header chip.
			const head = (tree && tree.head) || null;
			const commit = head && head.commit ? head.commit : "";
			const shortCommit = commit ? commit.slice(0, 7) : "";

			const html = useMemo(() => {
				if (!activeSection) return "";
				const rendered = activeSection.blocks
					.map((block, blockIndex) =>
						block.title
							? '<details class="kb-block" data-block="' + blockIndex + '" open><summary><h3>' +
							  PiMD.inline(block.title) +
							  '</h3></summary><div class="kb-block-body">' +
							  block.html +
							  "</div></details>"
							: '<div class="kb-block-body">' + block.html + "</div>"
					)
					.join("\n");
				// The first heading names the whole document, so it gets the page's
				// own headline treatment instead of looking like any other chapter.
				const isDocTitle = Boolean(
					activeSection.title &&
						!activeSection.isHero &&
						sectionIndex === coverIndex &&
						coverIndex >= 0
				);
				const headHtml = isDocTitle
					? '<div class="kb-section-head kb-doc-head"><h1 class="kb-doc-title">' +
					  PiMD.inline(activeSection.title) +
					  "</h1></div>\n"
					: activeSection.title && !activeSection.isHero
					? '<div class="kb-section-head"><h2>' +
					  PiMD.inline(activeSection.title) +
					  "</h2></div>\n"
					: "";
				// Headline first, then the metadata card, then the blocks.
				return (
					headHtml +
					(activeSection.header || "") +
					rendered
				);
			}, [activeSection, sectionIndex, coverIndex]);

			useEffect(() => {
				setReadPct(0);
			}, [doc, shownMode]);

			useEffect(() => {
				if (shownMode === "html") {
					requestAnimationFrame(() => {
						initNodeGraphs(viewRef.current);
						PiMD.initCopy(viewRef.current);
						void renderMermaid(viewRef.current);
						setStyleAudit(auditBodyStyles(viewRef.current));
					});
				}
			}, [shownMode, html]);

			// Confirm the sheet actually reached this root. A silently ignored
			// adoptedStyleSheets assignment would otherwise render an unstyled page.
			useEffect(() => {
				let ok = false;
				const probe = (root) => {
					if (!root) return false;
					try {
						if (root.querySelector && root.querySelector('style[data-kb="1"]')) return true;
						if (root.adoptedStyleSheets &&
							Array.prototype.some.call(root.adoptedStyleSheets, (sh) => sh && sh.__kb)) return true;
					} catch (e) {
						return false;
					}
					return false;
				};
				try {
					const node = viewRef.current;
					const root = node && node.getRootNode ? node.getRootNode() : document;
					ok = probe(root);
					if (!ok) {
						const target = root && root.querySelector ? root : document;
						installStyles(target);
						// Only accept the document sheet when the slot really lives in it;
						// otherwise a shadow root would stay unstyled while we report OK.
						ok = probe(target) || (target === document && probe(document));
					}
				} catch (e) {
					ok = false;
				}
				setCssOk(Boolean(ok));
			}, [doc, mode]);

			// Boot: restore the previously open document, or ask for a directory.
			// Runs after every render; the flag is only set by a settings save.
			useEffect(() => {
				if (!view.sourceChanged) return;
				view.sourceChanged = false;
				forgetLastFile();
				resetDocument();
				void refresh(true);
			});

			useEffect(() => {
				let alive = true;
				const restoreOpen = (data, tries) => {
					if (!alive) return;
					const wanted = view.file || readLastFile();
					if (!wanted) {
						setPickerOpen(true);
						return;
					}
					if (treePaths(data).indexOf(wanted) >= 0) {
						view.file = wanted;
						void loadFile(wanted, true);
						return;
					}
					// The Host scans on startup. An empty list while scanning is
					// not evidence that the remembered document disappeared.
					if ((!data || data.scanning) && tries < 24) {
						setTimeout(() => {
							if (!alive) return;
							void refresh(false).then((next) => restoreOpen(next, tries + 1));
						}, 250);
						return;
					}
					setPickerOpen(true);
				};
				void loadConfig();
				void loadModels();
				void refresh(false).then((data) => restoreOpen(data, 0));
				return () => {
					alive = false;
				};
			}, [refresh, loadFile, loadModels]);

			/**
			 * Background refresh: the Host polls the remote on its own interval
			 * and bumps the generation when the file set changed. This only reads
			 * the cached tree, so it costs nothing when nothing moved.
			 */
			useEffect(() => {
				const seconds = (config && config.refresh && config.refresh.interval) || 0;
				if (!seconds) return undefined;
				let alive = true;
				const tick = async () => {
					if (!alive) return;
					try {
						const data = await api("/tree");
						if (!alive || !data) return;
						setTree(data);
						const changed = data.generation !== generationRef.current;
						generationRef.current = data.generation;
						if (changed) {
							setError(data.error || null);
							// The list changed under us; reload the open file only when
							// it is still in the new tree. A scan/update can transiently
							// report it missing; keep the reader in the document.
							if (view.file && treePaths(data).indexOf(view.file) >= 0) {
								await loadFile(view.file, true, true);
							}
						}
					} catch (e) {
						// A failed poll is not worth a banner; the next tick retries.
					}
				};
				const timer = setInterval(() => void tick(), seconds * 1000);
				return () => {
					alive = false;
					clearInterval(timer);
				};
			}, [config, loadFile]);

			/**
			 * Browsing never changes the configured root. The picker is a
			 * read-only explorer; picking a file only opens it.
			 */
			const pickFile = useCallback(
				async (filePath) => {
					setPickerOpen(false);
					await loadFile(filePath, false);
				},
				[loadFile]
			);

			// HTML renders the tutorial's own tag syntax; Markdown hides those tags
			// but stays source; RAW is the file exactly as it is on disk.

			const roots = (tree && tree.roots) || [];
			const activeRoot = roots[0] || null;
			const totalFiles = roots.reduce((n, r) => n + r.files.length, 0);
			const isRepo = Boolean(activeRoot && activeRoot.mode && activeRoot.mode !== "local");
			const readOnly = Boolean(tree && tree.readOnly);

			// Deploy Key work is published by hand; every other mode keeps the
			// refresh button and its automatic pull. Prefer the auth reported by
			// the tree poll, so a settings change lands without a page remount.
			const repoAuth =
				(tree && typeof tree.auth === "string" && tree.auth) ||
				(config && config.repo && config.repo.auth) ||
				"";
			const deployKeyMode =
				(isRepo || Boolean(config && config.mode === "repo")) && repoAuth === "deploy-key";

			// Deploy Key mode replaces the refresh button with a commit button;
			// the tree payload carries the local worktree state for the red dot.
			const workspace = (tree && tree.workspace) || null;
			const pendingCommit = Boolean(workspace && (workspace.dirty || workspace.ahead > 0));
			const commitTitle =
				workspace && workspace.dirty
					? t("commitTipDirty").replace("{n}", String(workspace.files || 0))
					: workspace && workspace.ahead > 0
					? t("commitTipAhead")
					: t("commitTipClean");

			// The configured root, and the open document's path relative to it.
			const defaultPath = (config && config.active && config.active.path) || (activeRoot && activeRoot.path) || "";
			const defaultName =
				(config && config.active && config.active.name) || (activeRoot && activeRoot.name) || "";
			const openPath = (doc && doc.path) || view.file || "";

			let docRel = "";
			let outside = false;
			if (openPath) {
				if (!defaultPath) {
					docRel = openPath;
					outside = true;
				} else if (openPath === defaultPath) {
					docRel = "";
				} else if (openPath.startsWith(defaultPath.replace(/\/$/, "") + "/")) {
					docRel = openPath.slice(defaultPath.replace(/\/$/, "").length + 1);
				} else {
					docRel = openPath;
					outside = true;
				}
			}

			return h(
				"div",
				{ className: "kb-root", ref: attachStyles },
				h(
					"div",
					{ className: "kb-progress", "data-on": readPct > 0.002 ? "1" : undefined },
					h("div", {
						className: "kb-progress-bar",
						style: { width: (readPct * 100).toFixed(2) + "%" },
					})
				),
				h(
					"button",
					{
						type: "button",
						className: "kb-top",
						title: uiLang === "en" ? "Back to top" : "回到顶部",
						"aria-label": uiLang === "en" ? "Back to top" : "回到顶部",
						"data-show": readPct > 0.08 ? "1" : undefined,
						onClick: () => {
							const el = viewRef.current;
							if (!el) return;
							if (typeof el.scrollTo === "function") el.scrollTo({ top: 0, behavior: "smooth" });
							else el.scrollTop = 0;
						},
					},
					"\u2191"
				),
				h(
					"header",
					{ className: "kb-head" },
					h(
						"button",
						{
							type: "button",
							className: "kb-folder",
							title: t("chooseDir"),
							onClick: () => setPickerOpen(true),
						},
						h("span", { className: "kb-folder-icon" }, "📁"),
						h("span", { className: "kb-folder-name" }, defaultName || t("chooseDir")),
						h("span", { className: "kb-folder-caret" }, "▾")
					),
					docRel
						? h(
								"span",
								{ className: "kb-crumb-file", title: openPath },
								outside ? h("span", { className: "kb-crumb-outside" }, t("outsideRoot")) : null,
								h("span", null, docRel)
						  )
						: null,
					cssOk
						? null
						: h("span", { className: "kb-csswarn", style: CSS_WARN_STYLE, title: "样式表未生效" }, "样式未加载"),
					styleAudit.length
						? h(
								"span",
								{
									className: "kb-csswarn",
									style: CSS_WARN_STYLE,
									title: styleAudit.join("\n"),
								},
								"样式污染 " + styleAudit.length
						  )
						: null,
					h("span", { className: "kb-grow" }),
					syncNotice
						? h("span", { className: "kb-sync-note" }, syncNotice)
						: null,
					commit
						? h(
								"span",
								{
									className: "kb-commit",
									title: (head.branch || "") + " · " + head.commit,
								},
								shortCommit
						  )
						: null,
					doc && docIsMarkdown && !readOnly
						? h(
								"button",
								{
									type: "button",
									className: "kb-btn kb-revise-btn",
									title: deployKeyMode ? t("reviseHintPending") : t("reviseHint"),
									onClick: () => openRevision(""),
								},
								h("span", { className: "kb-revise-glyph" }, "✎"),
								t("revise")
						  )
						: null,
					defaultPath
						? deployKeyMode
							? h(
									"button",
									{
										type: "button",
										className: "kb-btn kb-commit-btn",
										title: commitTitle,
										"aria-label": t("commitAction"),
										disabled: syncing || committing || !pendingCommit,
										onClick: () => void commitLocal(),
									},
									h(
										"span",
										{ className: "kb-commit-glyph" + (committing ? " kb-spin-glyph" : "") },
										committing ? "⟳" : "✓"
									),
									committing ? t("committing") : t("commitButton"),
									pendingCommit ? h("span", { className: "kb-dot", "aria-hidden": "true" }) : null
							  )
							: h(
									"button",
									{
										type: "button",
										className: "kb-icon-btn kb-refresh-btn",
										title: t("refreshAll"),
										"aria-label": t("refreshAll"),
										disabled: syncing,
										onClick: () => void refreshAll(),
									},
									h("span", { className: syncing ? "kb-spin-glyph" : "" }, "⟳")
							  )
						: null,
					h(
						"div",
						{ className: "kb-seg" },
						[
							["html", "Site"],
							["markdown", t("modeMarkdown")],
							["raw", "RAW"],
						].map((pair) =>
							h(
								"button",
								{
									key: pair[0],
									type: "button",
									className: "kb-seg-item",
									"data-on": shownMode === pair[0] ? "1" : undefined,
									disabled: onlyRaw && pair[0] !== "raw",
									title:
										onlyRaw && pair[0] !== "raw"
											? t("modeOnlyRaw")
											: t("modeHint_" + pair[0]),
									onClick: () => {
										setMode(pair[0]);
										view.mode = pair[0];
									},
								},
								pair[1]
							)
						)
					),
					h(
						"button",
						{
							type: "button",
							className: "kb-btn kb-work-btn" + (workOpen ? " kb-work-on" : ""),
							title: t("workTitle"),
							"aria-label": t("workTitle"),
							"aria-expanded": workOpen ? "true" : undefined,
							onClick: () => setWorkOpen(!workOpen),
						},
						h("span", { className: "kb-work-glyph" }, "\u{1F5C2}"),
						t("workButton"),
						runningWork
							? h(
									"span",
									{
										className: "kb-work-badge",
										title: t("workRunningCount").replace("{n}", String(runningWork)),
									},
									String(runningWork)
							  )
							: null
					)
				),
				h(
					"div",
					{ className: "kb-layout", "data-outline": shownMode === "html" ? "1" : undefined },
					shownMode === "html" && sections.length
						? h(
								"nav",
								{ className: "kb-outline" },
								h(
									"div",
									{ className: "kb-outline-head" },
									h("span", { className: "kb-outline-title" }, t("outline")),
									h("span", { className: "kb-outline-count" }, chapterCount + " " + t("chaptersUnit")),
									h("span", { className: "kb-grow" }),
									h("span", { className: "kb-outline-hint" }, t("explainHint"))
								),
								h(
									"div",
									{ className: "kb-outline-body" },
									coverIndex >= 0
										? h(
												"div",
												{ className: "kb-outline-cover" },
												h(
													"span",
													{ className: "kb-outline-cover-label" },
													t("outlineDocTitle")
												),
												h(
													"button",
													{
														type: "button",
														className: "kb-outline-cover-item",
														"data-on": sectionIndex === coverIndex ? "1" : undefined,
														onClick: () => gotoSection(coverIndex, -1),
													},
													h("span", { className: "kb-outline-label" }, sections[coverIndex].title)
												)
										  )
										: null,
									sections.map((section, index) => {
										if (index === coverIndex) return null;
										const active = index === sectionIndex;
										// Only the active section shows its ## children, so the
										// nav stays short and the hierarchy stays readable.
										// Each entry keeps its ORIGINAL block index: `data-block`
										// is that index, and a section usually opens with an
										// untitled lead block, so a filtered index would point at
										// the block before the one the reader clicked.
										const subs = active
											? section.blocks
													.map((block, at) => ({ block, at }))
													.filter((entry) => entry.block.title)
											: [];
										return h(
											"div",
											{ key: "s" + index, className: "kb-outline-group" },
											h(
												"button",
												{
													type: "button",
													className: "kb-outline-item",
													"data-on": active ? "1" : undefined,
													"data-has-subs": subs.length ? "1" : undefined,
													onClick: () => gotoSection(index, -1),
												},
												h("span", { className: "kb-outline-label" }, section.title || "§" + (index + 1))
											),
											subs.length
												? h(
														"div",
														{ className: "kb-outline-subs" },
														subs.map((entry) =>
															h(
																"button",
																{
																	key: "b" + entry.at,
																	type: "button",
																	className: "kb-outline-sub",
																	"data-on": entry.at === activeBlock ? "1" : undefined,
																	"data-block": entry.at,
																	onClick: () => gotoSection(index, entry.at),
																},
																h("span", { className: "kb-outline-label" }, entry.block.title)
															)
														)
												  )
												: null
										);
									})
								)
						  )
						: null,
					h(
					"div",
					{
						className: "kb-view",
						"data-mode": shownMode,
						"data-blank": doc ? undefined : "1",
						ref: setViewNode,
						onContextMenu: openExplainMenu,
						onScroll: (e) => {
							const root = e.currentTarget;
							view.scrollTop = root.scrollTop;
							rememberPosition(view.file, { scrollTop: root.scrollTop });
							if (!progressRaf.current) {
								progressRaf.current = requestAnimationFrame(() => {
									progressRaf.current = 0;
									const el = viewRef.current;
									const max = el ? el.scrollHeight - el.clientHeight : 0;
									const next = el && max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0;
									// 每 0.4% 才更新一次：滚动时不必重渲染整块面板。
									setReadPct((prev) => {
										if (next === 0 || next === 1) return next;
										return Math.abs(next - prev) >= 0.004 ? next : prev;
									});
								});
							}
							if (ctxMenu) setCtxMenu(null);
							if (shownMode !== "html") return;
							// One outline update per frame; a raw handler fires far
							// more often than the highlight can change.
							if (spyRaf.current) return;
							spyRaf.current = requestAnimationFrame(() => {
								spyRaf.current = 0;
								syncOutline(viewRef.current);
							});
						},
					},
					error ? h("div", { className: "kb-banner" }, error) : null,
					docError ? h("div", { className: "kb-banner" }, docError) : null,
					!doc
						? h(
								"div",
								{ className: "kb-blank" },
								h("div", { className: "kb-blank-glyph" }, "📖"),
								h(
									"button",
									{
										type: "button",
										className: "kb-btn kb-btn-primary",
										onClick: () => setPickerOpen(true),
									},
									t("chooseDir")
								)
						  )
						: shownMode === "raw"
						? docIsBinary
							? h(
									"div",
									{ className: "kb-binary" },
									h("div", { className: "kb-binary-glyph" }, "📦"),
									h("div", { className: "kb-binary-title" }, doc.name),
									h(
										"div",
										{ className: "kb-binary-note" },
										t("binaryNotice").replace(
											"{size}",
											Math.max(1, Math.round((doc.size || 0) / 1024)) + " KB"
										)
									)
							  )
							: h("pre", { className: "kb-source" }, doc.content)
						: shownMode === "markdown"
						? h("div", {
								className: "kb-doc kb-doc-plain",
								dangerouslySetInnerHTML: { __html: markdownHtml },
						  })
						: h(
								"div",
								{ key: "sec-" + sectionIndex, className: "kb-sec-wrap" },
								h("div", {
									// kb-doc scopes every component style; without it the
									// hero, stats, toc and callout rules never match.
									className: "kb-doc kb-fade",
									dangerouslySetInnerHTML: { __html: html },
								}),
								prevStop || nextStop
									? h(
											"div",
											{ className: "kb-next" },
											h(
												"div",
												{ className: "kb-next-bar" },
												prevStop
													? h(
															"button",
															{
																type: "button",
																className: "kb-next-btn kb-prev",
																"data-kind": prevStop.kind,
																onClick: () =>
																	prevStop.kind === "section"
																		? gotoSection(prevStop.index, -1)
																		: void pickFile(prevStop.path),
															},
															h("span", { className: "kb-next-arrow" }, "\u2190"),
															h(
																"span",
																{ className: "kb-next-text" },
																h(
																	"span",
																	{ className: "kb-next-label" },
																	t("prevChapter")
																),
																h("span", { className: "kb-next-title" }, prevStop.title)
															)
													  )
													: h("span", { className: "kb-next-slot" }),
												nextStop
													? h(
															"button",
															{
																type: "button",
																className: "kb-next-btn kb-next-btn-forward",
																"data-kind": nextStop.kind,
																onClick: () =>
																	nextStop.kind === "section"
																		? gotoSection(nextStop.index, -1)
																		: void pickFile(nextStop.path),
															},
															h(
																"span",
																{ className: "kb-next-text" },
																h(
																	"span",
																	{ className: "kb-next-label" },
																	t("nextChapter")
																),
																h("span", { className: "kb-next-title" }, nextStop.title)
															),
															h("span", { className: "kb-next-arrow" }, "\u2192")
													  )
													: h("span", { className: "kb-next-slot" })
											)
									  )
									: null
						  )
					)
				),
				workOpen
					? h(
							"div",
							{
								className: "kb-work-scrim",
								onMouseDown: (event) => {
									if (event.target === event.currentTarget) closeWork();
								},
							},
							h(
								"aside",
								{ className: "kb-work", role: "dialog", "aria-label": t("workTitle") },
								h(
									"div",
									{ className: "kb-work-head" },
									h("span", { className: "kb-work-glyph-sm" }, "\u{1F5C2}"),
									h("span", { className: "kb-work-title" }, t("workTitle")),
									h("span", { className: "kb-grow" }),
									h(
										"button",
										{
											type: "button",
											className: "kb-icon-btn",
											title: t("workRefresh"),
											"aria-label": t("workRefresh"),
											disabled: workBusy,
											onClick: () => void loadWork(),
										},
										h("span", { className: workBusy ? "kb-spin-glyph" : "" }, "⟳")
									),
									h(
										"button",
										{
											type: "button",
											className: "kb-icon-btn",
											title: t("close"),
											"aria-label": t("close"),
											onClick: closeWork,
										},
										"✕"
									)
								),
								h("div", { className: "kb-work-hint" }, t("workHint")),
								h("input", {
									className: "kb-work-search",
									type: "search",
									value: workQuery,
									placeholder: t("workSearchPlaceholder"),
									"aria-label": t("workSearchPlaceholder"),
									onChange: (event) => setWorkQuery(event.target.value),
								}),
								workFocus && workFocus.id
									? h("div", { className: "kb-work-fresh" }, t("workStartedHint"))
									: null,
								workError ? h("div", { className: "kb-work-error" }, t("workLoadFailed") + workError) : null,
								h(
									"div",
									{ className: "kb-work-list", ref: workListRef },
									workJobs === null && !workError
										? h("div", { className: "kb-work-empty" }, t("workLoading"))
										: shownWork.length
										? workGroups.map((group) => {
											const job = group.latest;
											const focusInGroup =
												workFocus && group.jobs.some((entry) => entry.id === workFocus.id);
											const status = group.status;
											return h(
												"button",
												{
													key: group.key,
													type: "button",
													className: "kb-work-row",
													"data-job": job.id,
													"data-hot": focusInGroup ? "1" : undefined,
													title:
														job.error ||
														(status === "partial" && group.failure
															? group.failure.error || t("workPartial")
															: t("workSessionLink")),
													onClick: () => {
														closeWork();
														if (openSession) openSession(job.sessionId);
													},
												},
												h(
													"span",
													{ className: "kb-work-row-head" },
													h(
														"span",
														{ className: "kb-work-kind", "data-kind": job.kind },
														job.kind === "create" ? t("workNewDoc") : t("workRevise")
													),
													focusInGroup
														? h("span", { className: "kb-work-fresh-tag" }, t("workNewTag"))
														: null,
													group.jobs.length > 1
														? h(
																"span",
																{ className: "kb-work-count" },
																"×" + group.jobs.length
														  )
														: null,
													h(
														"span",
														{ className: "kb-work-status", "data-status": status },
														status === "running"
															? t("workRunning")
															: status === "queued"
															? t("workQueued")
															: status === "done"
															? t("workDone")
															: status === "partial"
															? t("workPartial")
															: t("workFailed")
													)
												),
												h(
													"span",
													{ className: "kb-work-name" },
													job.title || job.path || job.id
												),
												h(
													"span",
													{ className: "kb-work-meta" },
													job.path ? h("span", { className: "kb-work-path" }, job.path) : null,
													job.tokens && job.tokens.total
														? h(
																"span",
																{
																	className: "kb-work-tokens",
																	title: t("workTokensHint")
																		.replace("{in}", formatTokenCount(job.tokens.input))
																		.replace("{out}", formatTokenCount(job.tokens.output))
																		.replace("{cache}", formatTokenCount(job.tokens.cache || 0)),
																},
																t("workTokens").replace("{n}", formatTokenCount(job.tokens.total))
														  )
														: null,
													job.slow
															? h("span", { className: "kb-work-note" }, job.note || t("workSlow"))
															: null,
													h(
														"span",
														{ className: "kb-work-when" },
														workTimeLabel(job.updatedAt || job.createdAt, t)
													)
												)
											);
									  })
: h("div", { className: "kb-work-empty" }, workQuery.trim() ? t("workNoMatch") : t("workEmpty"))
								)
							)
					  )
					: null,
				ctxMenu
					? h(
							"div",
							{
								className: "kb-ctxmenu",
								ref: menuRef,
								role: "menu",
								style: { left: ctxMenu.x + "px", top: ctxMenu.y + "px" },
								onContextMenu: (event) => event.preventDefault(),
							},
							h(
								"button",
								{
									type: "button",
									role: "menuitem",
									className: "kb-ctxmenu-item",
									onClick: () => {
										const target = ctxMenu;
										setCtxMenu(null);
										readingOpen("explain", target, {
											t,
											provider: assistant ? assistant.provider : "",
											model: assistant ? assistant.model : "",
										});
									},
								},
								h("span", { className: "kb-ctxmenu-icon" }, "✦"),
								h("span", null, t("explain"))
							),
							h(
								"button",
								{
									type: "button",
									role: "menuitem",
									className: "kb-ctxmenu-item",
									onClick: () => {
										const target = ctxMenu;
										setCtxMenu(null);
										readingOpen("ask", target, {
											t,
											provider: assistant ? assistant.provider : "",
											model: assistant ? assistant.model : "",
										});
									},
								},
								h("span", { className: "kb-ctxmenu-icon" }, "❓"),
								h("span", null, t("ask"))
							),
							readOnly
								? null
								: h(
										"button",
										{
											type: "button",
											role: "menuitem",
											className: "kb-ctxmenu-item",
											onClick: () => {
												const selection = ctxMenu.text;
												setCtxMenu(null);
												openRevision(selection);
											},
										},
										h("span", { className: "kb-ctxmenu-icon" }, "✎"),
										h("span", null, t("revise"))
								  ),
							h(
								"button",
								{
									type: "button",
									role: "menuitem",
									className: "kb-ctxmenu-item",
									onClick: () => {
										const value = ctxMenu.text;
										setCtxMenu(null);
										writeClipboard(value)
											.then(() => {
												setSyncNotice(t("copied"));
												if (noticeTimer.current) clearTimeout(noticeTimer.current);
												noticeTimer.current = setTimeout(() => setSyncNotice(""), 1800);
											})
											.catch(() => {
												setSyncNotice(t("copyFailed"));
												if (noticeTimer.current) clearTimeout(noticeTimer.current);
												noticeTimer.current = setTimeout(() => setSyncNotice(""), 1800);
											});
									},
								},
								h("span", { className: "kb-ctxmenu-icon" }, "⧉"),
								h("span", null, t("copy"))
							)
					  )
					: null,
				readingState.mode
					? h(ReadingDialog, {
							t,
							assistant,
							assistantLabel,
							modelCatalog,
							onAssistantChange: chooseAssistant,
					  })
					: null,
				newDocOpen
					? h(NewDocumentDialog, {
							t,
							rootPath: defaultPath,
							assistant,
							modelCatalog,
							assistantLabel,
							onClose: () => setNewDocOpen(false),
							onStarted: handleWorkStarted,
					  })
					: null,
				reviseOpen && doc
					? h(ReviseDialog, {
							doc,
							t,
							assistant,
							modelCatalog,
							assistantLabel,
							selection: reviseSeed.selection,
							initialInstruction: reviseSeed.instruction,
							onStarted: handleWorkStarted,
							onAssistantChange: chooseAssistant,
							onOpenSession: openSession,
							onClose: () => setReviseOpen(false),
					  })
					: null,
				pickerOpen
					? h(DirectoryPicker, {
							startPath: defaultPath,
							focusPath: view.file || (doc && doc.path) || "",
							onNewDocument:
								defaultPath && !readOnly
									? () => {
											setPickerOpen(false);
											setNewDocOpen(true);
									  }
									: null,
							onRefresh: refreshAll,
							refreshing: syncing,
							onClose: () => setPickerOpen(false),
							onPickFile: (filePath) => void pickFile(filePath),
							t,
					  })
					: null
			);
		}

		const DICT = {
			zh: {
				panel: "文档站",
				settingsTitle: "文档站",
				nextChapter: "下一章",
				nextSection: "下一节",
				prevChapter: "上一章",
				prevSection: "上一节",
				loading: "读取配置…",
				loadFailed: "读取配置失败：",
				save: "保存",
				saving: "处理中…",
				reload: "重新读取",
				saved: "已保存。",
				saveFailed: "保存失败：",
				savedButSyncFailed: "已保存，但同步仓库失败：",
				repoCloned: "已克隆：",
				repoUpdated: "已更新：",
				loading: "读取中…",
				up: "上一级",
				pickerTitle: "选择目录",
				cancel: "取消",
				outsideRoot: "默认目录之外：",
				noSubdir: "（没有子目录或 Markdown 文件）",
				chooseDir: "选择目录",
				outline: "目录",
				chaptersUnit: "章",
				outlineDocTitle: "文档标题",
				settingsIntro: "选择文档来源，改动立即生效。",
				modeHeading: "文档来源",
				modeDesc: "文档来源。",
				modeLocal: "本地目录",
				localHeading: "本地目录",
				localDesc: "文档所在目录。",
				pickDirectory: "选择目录…",
				pickDirectoryLabel: "目录位置",
				pickFailed: "打开目录选择器失败：",
				pathPlaceholder: "/绝对路径/到/文档目录",
				modeRepo: "GitHub 仓库",
				repoHeading: "GitHub 仓库地址",
				repoDesc: "要阅读的仓库。",
				repoInvalid: "只支持 GitHub 仓库地址，例如 https://github.com/owner/repo",
				deployKeyHeading: "Deploy Key",
				deployKeyHint:
					"仓库是私有的、或者需要用这个仓库写东西时，把公钥加到仓库的 Settings → Deploy keys；需要写入还要勾选 Allow write access。",
				keyGenerating: "生成中…",
				keyMissing: "未生成",
				copyKey: "复制公钥",
				copied: "已复制",
				copyFailed: "复制失败，请手动从 ~/.dsh-doc-vault/keys/id_ed25519.pub 取",
				authHeading: "GitHub 认证",
				authDescToken: "多人协作：写入先提交到 feat 分支，再自动提 PR 合并回 main。",
				authDescDeployKey:
					"只适合私人仓库、单人更新：改动留在本地 main，由你点提交按钮后推送；多人协作请改用 Access Token。",
				authToken: "Access Token",
				authDeployKey: "Deploy Key",
				authNone: "不认证（只读）",
				authDescNone: "只读取公开仓库，不写入、不提交。",
				authNoneNote: "Read-Only：不会修改仓库，修订等写入入口已隐藏。",
				tokenHeading: "Access Token",
				tokenPlaceholder: "github_pat_… 或 ghp_…",
				tokenSave: "保存并校验",
				tokenSaving: "保存中…",
												tokenEmpty: "先粘贴一个 Token 再保存。",
				tokenSaved: "Token 已保存",
				tokenRepoFailed: "仓库校验未通过：",
				tokenKindFine: "细粒度 token",
				tokenKindClassic: "经典 token（账号级）",
				tokenHelpIntro:
					"细粒度 Token 只需授权这个仓库。第一次配置按下面几步做，之后只需在本页粘贴 Token。",
				tokenHelpStep1:
					"打开 GitHub 的 Personal access tokens → Fine-grained tokens，点 Generate new token。",
				tokenHelpStep2Repo:
					"Repository access 选 Only select repositories，只勾选 {repo}。",
				tokenHelpStep2NoRepo:
					"先在上面填写仓库地址；Repository access 选 Only select repositories，只勾这个仓库。",
				tokenHelpStep3:
					"Permissions 里把 Contents 设为 Read and write，把 Pull requests 设为 Read and write；Metadata 会自动是只读。",
				tokenHelpStep4:
					"生成后复制 github_pat_ 开头的一串，粘贴到上面的输入框——失焦或点测试时会自动保存，不需要再点按钮。",
				tokenHelpStep5:
					"点「测试连通性」：读取、写入、仓库权限都是 ✓ 即可；PR 行只验证能否读取 Pull requests，自动合并还需要 Pull requests: Read and write，首次修订时验证。",
				tokenHelpClassic:
					"用经典 token 也行，但要勾 repo（等于整个账号所有私有库的读写权限），不如细粒度 token 安全。",
				tokenHelpOpen: "打开 GitHub 创建页面 ↗",
				tokenHelpClear:
					"要清除已保存的 Token：删除 ~/.dsh-doc-vault/token 即可（或粘贴新 Token 覆盖）。",
				tokenHelpToggle: "第一次配置？如何生成 Token",
				deployHelpToggle: "第一次配置？如何添加 Deploy Key",
				deployKeyIntro:
					"Deploy Key 由本机生成，私钥不出本机，GitHub 只保存公钥；改动会留在本地 main，点右上角提交按钮才会推送。",
				checkNotRun: "未通过连通性测试，配置不生效",
				tokenHelpHide: "收起配置说明",
				tokenReplaceShort: "粘贴新的 Token 覆盖",
				tokenReadOnly:
					"Token 已保存，但只有读权限：Contents 需要 Read and write，否则修订无法推送和自动合并。",
												checkHeading: "连通性",
				checkRun: "测试连通性",
				checking: "检测中…",
				checkGit: "git",
				checkGh: "gh",
				checkRead: "读取",
				checkWrite: "写入",
				checkAuth: "认证",
				checkApi: "仓库权限",
				checkPr: "PR 读取",
				notInstalled: "未安装",
				notLoggedIn: "未登录",
				loggedIn: "已登录",
				checkFailed: "测试失败：",
				checkAt: "上次测试：",
				privateHeading: "GitHub 仓库地址",
				syncing: "同步中…",
				commitAction: "提交并推送",
				commitButton: "提交",
				committing: "提交中…",
				commitTipDirty: "有 {n} 个文件待提交：点击后提交、rebase 并推送",
				commitTipAhead: "有本地提交尚未推送",
				commitTipClean: "没有待提交的改动",
				committed: "已提交并推送",
				commitNothing: "没有待提交的改动",
				syncSkippedDirty: "本地有未提交的改动，已跳过同步",
				syncSkippedStatus: "无法读取本地改动，已跳过同步",
				refreshAll: "刷新",
				refreshed: "已刷新",
				syncUpToDate: "已是最新",
				syncDone: "已更新",
				modeMarkdown: "Markdown",
				modeHint_html: "按教程标签渲染（目录、提示框、图谱、自测）",
				modeHint_markdown: "Markdown 源码，已隐藏自定义标签",
				modeHint_raw: "文件原始内容，包含自定义标签",
				modeOnlyRaw: "非 Markdown 文件只支持 RAW 模式",
				binaryNotice: "这是二进制文件（{size}），文档站只预览文本内容。",
				langHeading: "渲染语言",
				langDesc: "只影响组件里的固定文案（提示框标题、复制、目录、注释等），不改写作语法。",
				langZh: "中文",
				langEn: "English",
				refreshHeading: "自动刷新",
				refreshDesc: "后台定时检查远端是否有新提交，发现更新才拉取内容。手动刷新始终可用。",
				refreshDescDeployKey:
					"后台定时检查远端；本地有未提交的改动时不会拉取。Deploy Key 模式下刷新按钮由提交按钮取代。",
				refreshOff: "关闭",
				refresh10: "每 10 秒",
				refresh30: "每 30 秒",
				refresh60: "每 60 秒",
				refresh120: "每 120 秒",
				rescan: "重新扫描",
				sync: "同步仓库",
				close: "关闭",
				explain: "解释",
				explainHint: "划词右键可解释",
				model: "模型",
				modelLoading: "加载模型…",
				explainTitle: "解释选中内容",
				explainLabel: "解释",
				explainSelection: "解释选中的内容",
				explainStarting: "正在准备解释…",
				askFollowPlaceholder: "继续追问这篇文章…",
				historyTitle: "会话历史",
				historyOpenSession: "打开会话",
				historyOpenSessionHint: "这篇文章的修订、解释和追问都在同一个会话里",
				historyEmpty: "这个会话里还没有记录。",
				historyNoSession: "还没有会话；第一次修订、解释或追问会创建它。",
				historyCreate: "新建",
				historyRevise: "修订",
				historyExplain: "解释",
				historyAsk: "追问",
				historyRunning: "进行中",
				historyRunningHint: "正在回答；完成后会显示在这里。",
				historyQueuedHint: "排队中；等上一条修订结束就开始。",
				historyNoAnswer: "这一轮还没有回答内容。",
				historyNoRevise: "这篇文章还没有修订记录。",
				ask: "追问",
				askTitle: "追问选中的内容",
				askQuestionLabel: "你的问题",
				askPlaceholder: "例如：这里的缓存失效是指什么？为什么不用本地缓存？",
				askSubmit: "提问",
				askLoading: "正在回答…",
				askEmpty: "模型没有返回内容。",
				askStart: "写下一个问题；回答会留在这篇文章的会话里，之后可以接着追问。",
				askInterrupted: "回答中断，已保留收到的部分。",
				readingInterrupted: "页面重新载入过，这一轮回答已经中断；可以重新发起一次。",
				explainLoading: "正在解释…",
				explainEmpty: "模型没有返回解释内容。",
				explainQuote: "选中文字",
				explainCopy: "复制解释",
				explainCopied: "已复制",
				explainInterrupted: "解释连接中断，已保留收到的部分。",
				retry: "重试",
				copy: "复制",
				copied: "已复制",
				copyFailed: "复制失败",
				revise: "修订",
				reviseSelectionLabel: "选中文字",
				reviseTitle: "修订文档",
				reviseHint: "开一个会话，让模型按文档站规则改这篇文档",
				reviseHintPending: "开一个会话；改动落在本地 main，提交按仓库流程走",
				revisePlaceholder: "例如：把开头结论改得更直接；补一段关于缓存失效的说明…",
				reviseStart: "开始修订",
				reviseStarting: "正在打开会话…",
				reviseHintSession:
					"这次修订会继续这篇文章的会话：改动、解释和追问都在里面；它自己读文档站规则和文档库 AGENTS，改文件、跑校验、提交。右侧会弹出工作列表并高亮这一条。",
				newDocument: "新建文档",
				newDocStart: "在会话里新建",
				newDocStarting: "正在打开会话…",
				newDocPromptPlaceholder: "描述你想写的文档，例如：写一篇 Cordis 插件开发入门，面向第一次接触的开发者…",
				newDocHintSession:
					"这次新建在新会话里做：它自己读文档站规则和文档库 AGENTS，定文件名、写内容、跑校验、提交；右侧会弹出工作列表并高亮这一条。",
				modelOptional: "模型（可选）",
				followCurrentModel: "跟随当前模型（默认）",
				workButton: "工作",
				workTitle: "文档站工作",
				workHint: "每篇文章一个会话；修订、解释和追问都在里面。点一条跳到对应会话。",
				workSearchPlaceholder: "搜索文档或路径…",
				workNoMatch: "没有匹配的工作记录。",
				workEmpty: "还没有工作记录。新建或修订文档后，这里会列出对应的会话。",
				workLoading: "读取中…",
				workLoadFailed: "读取失败：",
				workRunning: "进行中",
				workQueued: "排队中",
				workDone: "已完成",
				workFailed: "失败",
				workPartial: "部分失败",
				workSlow: "还在进行",
				workNewDoc: "新建",
				workRevise: "修订",
				workRefresh: "刷新",
				workStartedHint: "已经在会话里开始了；点下面这一条进会话，看它改文件、跑校验、提交。",
				workNewTag: "新的",
				workRunningCount: "{n} 个会话正在工作",
				workTokens: "{n} tokens",
				workTokensHint: "输入 {in} · 输出 {out} · 缓存重读 {cache}（按每次请求的实际用量累加）",
				workSessionLink: "在会话中查看",
				workJustNow: "刚刚",
				workMinutesAgo: " 分钟前",
				workHoursAgo: " 小时前",
			},
			en: {
				panel: "Doc Vault",
				settingsTitle: "Doc Vault",
				nextChapter: "Next chapter",
				nextSection: "Next section",
				prevChapter: "Previous chapter",
				prevSection: "Previous section",
				settingsIntro: "Choose where documents come from; changes apply at once.",
				loading: "Reading configuration…",
				loadFailed: "Could not read configuration: ",
				save: "Save",
				saving: "Working…",
				reload: "Reload",
				saved: "Saved.",
				saveFailed: "Could not save: ",
				savedButSyncFailed: "Saved, but repository sync failed: ",
				repoCloned: "Cloned: ",
				repoUpdated: "Updated: ",
				loading: "Loading…",
				up: "Up one level",
				pickerTitle: "Choose a directory",
				cancel: "Cancel",
				outsideRoot: "Outside the default root: ",
				noSubdir: "(no sub-directory or Markdown file)",
				chooseDir: "Choose directory",
				outline: "Outline",
				chaptersUnit: "chapters",
				outlineDocTitle: "Document title",
				modeHeading: "Document source",
				modeDesc: "Where documents come from.",
				modeLocal: "Local directory",
				modePublic: "Public repository",
				modePrivate: "Private repository",
				localHeading: "Local directory",
				localDesc: "The folder that holds them.",
				pickDirectory: "Choose directory…",
				pickDirectoryLabel: "Directory",
				pickFailed: "Could not open the directory picker: ",
				pathPlaceholder: "/absolute/path/to/docs",
				publicHeading: "GitHub repository URL",
				modeRepo: "GitHub repository",
				repoHeading: "GitHub repository URL",
				repoDesc: "The repository to read from.",
				repoInvalid: "Only GitHub repository URLs work, e.g. https://github.com/owner/repo",
				deployKeyHeading: "Deploy key",
				deployKeyHint:
					"A private repository, or writing to it, needs this key: add the public key under Settings → Deploy keys, and tick Allow write access if you need to push.",
				keyGenerating: "Generating…",
				keyMissing: "Not generated",
				copyKey: "Copy public key",
				copied: "Copied",
				copyFailed: "Copy failed; read ~/.dsh-doc-vault/keys/id_ed25519.pub",
				checkHeading: "Connectivity",
				checkRun: "Test connection",
				checking: "Testing…",
				checkGit: "git",
				checkGh: "gh",
				checkRead: "Read",
				checkWrite: "Write",
				checkAuth: "Auth",
				checkApi: "Repo access",
				checkPr: "PR read",
				notInstalled: "not installed",
				notLoggedIn: "not signed in",
				loggedIn: "signed in",
				checkFailed: "Test failed: ",
				checkAt: "Last checked:",
				privateHeading: "GitHub repository URL",
				authHeading: "GitHub credentials",
				authDescToken:
					"Multiple collaborators: writes go to a feat branch first, then a pull request is opened and merged into main.",
				authDescDeployKey:
					"Private repositories with a single writer only: edits stay in local main and are pushed only when you press the commit button. Use an Access token when more than one person updates the repository.",
				authToken: "Access token",
				authDeployKey: "Deploy key",
				authNone: "No auth (read-only)",
				authDescNone: "Read a public repository only; nothing is written or committed.",
				authNoneNote: "Read-Only: the repository is never modified; write actions such as revision are hidden.",
				tokenHeading: "Access token",
				tokenPlaceholder: "github_pat_… or ghp_…",
				tokenSave: "Save and verify",
				tokenSaving: "Saving…",
												tokenEmpty: "Paste a token before saving.",
				tokenSaved: "Token saved",
				tokenRepoFailed: "Repository check failed: ",
				tokenKindFine: "fine-grained token",
				tokenKindClassic: "classic token (account-wide)",
				tokenHelpIntro:
					"A fine-grained token scoped to this repository is enough. Walk through these steps once; after that you only paste a token here.",
				tokenHelpStep1:
					"Open GitHub's Personal access tokens → Fine-grained tokens and click Generate new token.",
				tokenHelpStep2Repo:
					"Repository access: Only select repositories, and pick {repo}.",
				tokenHelpStep2NoRepo:
					"Fill in the repository URL above first; then set Repository access to Only select repositories and pick it.",
				tokenHelpStep3:
					"Permissions: set Contents to Read and write and Pull requests to Read and write; Metadata stays read-only automatically.",
				tokenHelpStep4:
					"Copy the github_pat_… value and paste it above; it saves automatically when the field loses focus or you run the test.",
				tokenHelpStep5:
					"Run Test connection: read, write and repo access should be ✓. The PR row only proves Pull requests can be read; merging needs Pull requests: Read and write and is exercised by the first revision.",
				tokenHelpClassic:
					"A classic token also works but needs the repo scope, which is account-wide and broader than necessary.",
				tokenHelpOpen: "Open the GitHub token page ↗",
				tokenHelpClear:
					"To clear the saved token, delete ~/.dsh-doc-vault/token (or paste a new one to overwrite it).",
				tokenHelpToggle: "First time? How to create a token",
				deployHelpToggle: "First time? How to add a deploy key",
				deployKeyIntro:
					"The key pair is generated on this machine and only the public half is stored on GitHub; edits stay in local main and are pushed only when you press the commit button.",
				checkNotRun: "Connectivity not tested; the configuration is not active",
				tokenHelpHide: "Hide setup steps",
				tokenReplaceShort: "Paste a new token to replace it",
				tokenReadOnly:
					"Token saved, but it is read-only: Contents needs Read and write, otherwise revisions cannot push or merge.",
												syncing: "Syncing…",
				refreshAll: "Refresh",
				commitAction: "Commit and push",
				commitButton: "Commit",
				committing: "Committing…",
				commitTipDirty: "{n} file(s) to commit: click to commit, rebase and push",
				commitTipAhead: "Local commits are not pushed yet",
				commitTipClean: "Nothing to commit",
				committed: "Committed and pushed",
				commitNothing: "Nothing to commit",
				syncSkippedDirty: "Uncommitted local changes; sync skipped",
				syncSkippedStatus: "Could not read local changes; sync skipped",
				syncUpToDate: "Already up to date",
				syncDone: "Updated",
				modeMarkdown: "Markdown",
				modeHint_html: "Rendered with the tutorial tags: callouts, graphs, quizzes",
				modeHint_markdown: "Markdown source with the custom tags hidden",
				modeHint_raw: "The file exactly as it is on disk, tags included",
				modeOnlyRaw: "Only RAW mode is available for non-Markdown files",
				binaryNotice: "This is a binary file ({size}); Doc Vault previews text content only.",
				langHeading: "Render language",
				langDesc: "Affects built-in labels only (callout titles, copy, contents, notes); authoring syntax is unchanged.",
				langZh: "中文",
				langEn: "English",
				refreshHeading: "Auto refresh",
				refreshDesc: "Checks the remote for a new commit in the background and only fetches when it moved. Manual refresh always works.",
				refreshDescDeployKey:
					"Checks the remote in the background; it does not pull while local changes are uncommitted. In Deploy Key mode the commit button replaces refresh.",
				refreshOff: "Off",
				refresh10: "Every 10s",
				refresh30: "Every 30s",
				refresh60: "Every 60s",
				refresh120: "Every 120s",
				rescan: "Rescan",
				sync: "Sync repository",
				close: "Close",
				explain: "Explain",
				explainHint: "Select text, right-click to explain",
				model: "Model",
				modelLoading: "Loading models…",
				explainTitle: "Explain selection",
				explainLabel: "Explain",
				explainSelection: "Explain the selected text",
				explainStarting: "Preparing the explanation…",
				askFollowPlaceholder: "Ask a follow-up about this article…",
				historyTitle: "Conversation history",
				historyOpenSession: "Open conversation",
				historyOpenSessionHint: "Revisions, explanations and follow-up questions all live in this one conversation.",
				historyEmpty: "No history in this conversation yet.",
				historyNoSession: "No conversation yet; the first revision, explanation or question creates it.",
				historyCreate: "New",
				historyRevise: "Revise",
				historyExplain: "Explain",
				historyAsk: "Ask",
				historyRunning: "Running",
				historyRunningHint: "Answering; the result appears here when it finishes.",
				historyQueuedHint: "Queued; it starts once the previous revision finishes.",
				historyNoAnswer: "This turn has no answer yet.",
				historyNoRevise: "No revisions for this article yet.",
				ask: "Ask",
				askTitle: "Ask about the selection",
				askQuestionLabel: "Your question",
				askPlaceholder: "e.g. what does cache invalidation mean here? why not a local cache?",
				askSubmit: "Ask",
				askLoading: "Answering…",
				askEmpty: "The model returned nothing.",
				askStart: "Ask a question; the answer stays in this article's conversation, and you can keep following up.",
				askInterrupted: "The answer was interrupted; the received part is kept.",
				readingInterrupted: "The page was reloaded, so this answer stopped; ask again.",
				explainLoading: "Explaining…",
				explainEmpty: "The model returned no explanation.",
				explainQuote: "Selected text",
				explainCopy: "Copy explanation",
				explainCopied: "Copied",
				explainInterrupted: "The explanation stream was interrupted; the received part is kept.",
				retry: "Retry",
				copy: "Copy",
				copied: "Copied",
				copyFailed: "Copy failed",
				revise: "Revise",
				reviseSelectionLabel: "Selected text",
				reviseTitle: "Revise document",
				reviseHint: "Open a Session and let the model revise this document",
				reviseHintPending: "Open a Session; edits land in local main and the repository rules decide the commit",
				revisePlaceholder: "e.g. make the opening conclusion more direct; add a note about cache invalidation…",
				reviseStart: "Start revision",
				reviseStarting: "Opening a Session…",
				reviseHintSession:
					"This revision continues the article's conversation: edits, explanations and follow-up questions all live there. The Session reads the doc-site rules and the library's AGENTS, edits files, validates and commits. The work drawer highlights this item.",
				newDocument: "New document",
				newDocStart: "Start in a Session",
				newDocStarting: "Opening a Session…",
				newDocPromptPlaceholder: "Describe the document you want, e.g. a Cordis plugin tutorial for first-time developers…",
				newDocHintSession:
					"This runs in a new Session: it loads the doc-site rules and the library's AGENTS, picks the filename, writes, validates and commits. The work drawer opens with the new item highlighted.",
				modelOptional: "Model (optional)",
				followCurrentModel: "Follow the current model (default)",
				workButton: "Work",
				workTitle: "Doc site work",
				workHint: "One conversation per article; revisions, explanations and follow-up questions all live there. Pick a row to open it.",
				workSearchPlaceholder: "Search documents or paths…",
				workNoMatch: "No matching work.",
				workEmpty: "No work yet. Creating or revising a document lists its conversation here.",
				workLoading: "Loading…",
				workLoadFailed: "Could not read the list: ",
				workRunning: "Running",
				workQueued: "Queued",
				workDone: "Done",
				workFailed: "Failed",
				workPartial: "Partial failure",
				workSlow: "Still running",
				workNewDoc: "New",
				workRevise: "Revise",
				workRefresh: "Refresh",
				workStartedHint: "It has started in the conversation; open the row below to watch it edit, validate and commit.",
				workNewTag: "new",
				workRunningCount: "{n} Session(s) working",
				workTokens: "{n} tokens",
				workTokensHint: "input {in} · output {out} · cache re-read {cache}, summed over every request",
				workSessionLink: "Open in its Session",
				workJustNow: "just now",
				workMinutesAgo: " min ago",
				workHoursAgo: " h ago",
			},
		};

		return {
			inject: ["slots", "locale", "uiWorkspace"],
			apply(ctx) {
				ctx.effect(() => {
					// Idempotent: an earlier activation may already have installed it.
					injectStyles();
					return () => {};
				}, "doc-vault.css");
				ctx.effect(() => ctx.locale.register(NS, DICT), "doc-vault.locale");
				ctx.effect(() => installSidebarHiding(), "doc-vault.sidebar-hide");
				const t = ctx.locale.bind(NS);

				ctx.slots.inject("main", () =>
					ctx.slots.register(
						{
							name: "main",
							key: PANEL_ID,
							locale: NS,
							inject: () => ({
								t,
								pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
								// A work row is a Session: selecting it shows that conversation.
								openSession: (sessionId) => ctx.uiWorkspace.openSession(sessionId),
							}),
						},
						KnowledgePage
					)
				);

				ctx.slots.inject("sidebar.panellist", () =>
					ctx.slots.register(
						{
							name: "sidebar.panellist",
							id: PANEL_ID,
							order: 15,
							locale: NS,
							label: () => t("panel"),
						},
						KnowledgeIcon
					)
				);

				// 设置弹窗里的一个独立页面：导航行 + 内容 + 图标
				ctx.slots.inject("settings.section", () =>
					ctx.slots.register(
						{
							name: "settings.section",
							id: PANEL_ID,
							order: 60,
							locale: NS,
							label: () => t("panel"),
							inject: () => ({
								t,
								pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
							}),
						},
						KnowledgeSettingsSection
					)
				);

				ctx.slots.inject("settings.section.icon", () =>
					ctx.slots.register(
						{
							name: "settings.section.icon",
							id: PANEL_ID,
							order: 60,
							locale: NS,
							label: () => t("panel"),
						},
						KnowledgeIcon
					)
				);
			},
		};
	},
});
