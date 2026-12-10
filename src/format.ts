/**
 * Model markdown → Telegram HTML.
 *
 * Telegram supports a small subset: <b> <i> <u> <s> <code> <pre> <a href>.
 * We render bold, inline code and fenced code; everything else is escaped
 * plain text so partial model output never breaks a message.
 */

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface RenderState {
	/** Open fence language, if a chunk ended inside a code block. */
	fence: string | null;
}

export function renderMarkdown(markdown: string, state: RenderState = { fence: null }): { html: string; state: RenderState } {
	const out: string[] = [];
	const lines = markdown.split("\n");
	let fence = state.fence;
	let buffer: string[] = [];

	const flushBuffer = () => {
		if (buffer.length === 0) return;
		out.push(inline(buffer.join("\n")));
		buffer = [];
	};

	for (const line of lines) {
		const m = /^\s*```([\w+-]*)\s*$/.exec(line);
		if (m) {
			flushBuffer();
			if (fence === null) {
				fence = m[1] || "";
				out.push(`<pre><code${fence ? ` class="language-${escapeHtml(fence)}"` : ""}>`);
			} else {
				out.push("</code></pre>");
				fence = null;
			}
			continue;
		}
		if (fence !== null) out.push(escapeHtml(line) + "\n");
		else buffer.push(line);
	}
	flushBuffer();

	return { html: out.join(""), state: { fence } };
}

function inline(text: string): string {
	const parts = text.split(/(`[^`\n]+`)/g);
	return parts
		.map((part) => {
			if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
				return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
			}
			return escapeHtml(part).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
		})
		.join("");
}

/** Close an unterminated fence so a partial stream edit is always valid HTML. */
export function closeFence(state: RenderState): string {
	return state.fence !== null ? "</code></pre>" : "";
}

/**
 * Split raw markdown into chunks that each render under the Telegram limit.
 * Splits on newlines where possible; tracks fence state across chunks.
 */
export function splitMarkdown(markdown: string, limit = 3500): string[] {
	const chunks: string[] = [];
	let current = "";
	let fence: string | null = null;

	const push = (line: string) => {
		const candidate = current ? `${current}\n${line}` : line;
		if (candidate.length > limit && current) {
			chunks.push(current);
			current = line;
		} else {
			current = candidate;
		}
	};

	for (const line of markdown.split("\n")) {
		const m = /^\s*```([\w+-]*)\s*$/.exec(line);
		if (m) {
			if (fence === null) {
				fence = m[1] || "";
				// A fence opened inside a chunk that is about to close must reopen next chunk.
				if (current.length > limit - 20) {
					chunks.push(current);
					current = "```" + fence;
				}
				push(line);
			} else {
				fence = null;
				push(line);
			}
			continue;
		}
		push(line);
	}
	if (current) chunks.push(current);
	return chunks.length > 0 ? chunks : [""];
}
