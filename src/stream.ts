import { closeFence, renderMarkdown, splitMarkdown } from "./format.js";
import { MAX_MESSAGE, Telegram } from "./telegram.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Streams one agent run into one Telegram message: a single "live" message
 * edited in place at a throttled rate, replaced by the formatted final answer.
 */
export class ReplyStream {
	private text = "";
	private messageId: number | undefined;
	private lastFlush = 0;
	private timer: NodeJS.Timeout | undefined;
	private closed = false;

	constructor(
		private readonly tg: Telegram,
		private readonly chatId: number,
		private readonly throttleMs = 1600,
	) {}

	get message() {
		return this.messageId;
	}

	push(delta: string): void {
		if (this.closed) return;
		this.text += delta;
		this.schedule();
	}

	private schedule(): void {
		if (this.closed || this.timer) return;
		const wait = Math.max(0, this.throttleMs - (Date.now() - this.lastFlush));
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.flush().catch(() => {});
		}, wait);
	}

	private async flush(): Promise<void> {
		if (this.closed) return;
		this.lastFlush = Date.now();
		const visible = tail(this.text, MAX_MESSAGE);
		const { html, state } = renderMarkdown(visible);
		const body = html + closeFence(state);

		if (this.messageId === undefined) {
			this.messageId = await this.tg.send(this.chatId, body || "…");
			return;
		}
		await this.tg.edit(this.chatId, this.messageId, body || "…");
	}

	/** Replace the live message with the formatted final answer. */
	async finish(finalText: string): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		if (this.timer) clearTimeout(this.timer);

		const text = finalText.trim() || this.text.trim() || "(no output)";
		const chunks = splitMarkdown(text, MAX_MESSAGE - 100);
		const rendered = chunks.map((c) => renderMarkdown(c).html);

		if (this.messageId === undefined) {
			for (const html of rendered) await this.tg.send(this.chatId, html);
			return;
		}

		const [first, ...rest] = rendered;
		await this.tg.edit(this.chatId, this.messageId, first ?? "");
		for (const html of rest) {
			await this.tg.send(this.chatId, html);
			await sleep(50);
		}
	}

	/** Abort path: leave whatever streamed, append a short marker. */
	async fail(message: string): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		if (this.timer) clearTimeout(this.timer);

		const body = `${this.text.trim()}\n\n⚠️ ${message}`.trim();
		if (this.messageId === undefined) {
			await this.tg.send(this.chatId, escape(body));
			return;
		}
		await this.tg.edit(this.chatId, this.messageId, escape(body));
	}
}

function escape(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Keep the most recent part of a long stream, on a line boundary. */
function tail(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const cut = text.slice(-limit);
	const nl = cut.indexOf("\n");
	return nl === -1 ? cut : cut.slice(nl + 1);
}
