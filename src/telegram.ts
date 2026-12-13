/** Telegram message limits. */
export const MAX_MESSAGE = 4000; // 4096 hard limit, keep headroom
const MAX_CAPTION = 1000;

export interface Update {
	update_id: number;
	message?: {
		message_id: number;
		from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
		chat: { id: number; type: string };
		reply_to_message?: { message_id: number };
		text?: string;
		date: number;
	};
}

export interface TgError {
	ok: false;
	error_code: number;
	description: string;
	parameters?: { retry_after?: number; migrate_to_chat_id?: number };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Telegram {
	private readonly base: string;

	constructor(token: string) {
		this.base = `https://api.telegram.org/bot${token}`;
	}

	private request(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
		return fetch(`${this.base}/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(params),
			...(signal ? { signal } : {}),
		});
	}

	async call<T>(method: string, params: Record<string, unknown> = {}, attempt = 0): Promise<T> {
		let res: Response;
		try {
			res = await this.request(method, params);
		} catch (err) {
			if (attempt >= 4) throw err;
			await sleep(1000 * 2 ** attempt);
			return this.call<T>(method, params, attempt + 1);
		}

		const body = (await res.json().catch(() => null)) as { ok: boolean; result?: T; description?: string; parameters?: TgError["parameters"] } | null;

		if (body?.ok) return body.result as T;

		// Rate limit: wait the amount Telegram asks for, then retry.
		if (res.status === 429) {
			const wait = (body?.parameters?.retry_after ?? 1) * 1000;
			await sleep(wait);
			if (attempt >= 4) throw new Error(`telegram 429 after retries: ${body?.description ?? method}`);
			return this.call<T>(method, params, attempt + 1);
		}

		// 5xx: transient, retry with backoff.
		if (res.status >= 500) {
			if (attempt >= 4) throw new Error(`telegram ${res.status} on ${method}: ${body?.description ?? "unknown"}`);
			await sleep(1000 * 2 ** attempt);
			return this.call<T>(method, params, attempt + 1);
		}

		throw new Error(`telegram ${res.status} on ${method}: ${body?.description ?? "unknown"}`);
	}

	setMyCommands(commands: { command: string; description: string }[]): Promise<true> {
		return this.call<true>("setMyCommands", { commands });
	}

	getUpdates(offset: number, timeoutSec = 50): Promise<Update[]> {
		return this.call<Update[]>("getUpdates", {
			offset,
			timeout: timeoutSec,
			allowed_updates: ["message"],
		});
	}

	async sendOnce(chatId: number, html: string): Promise<number> {
		try {
			const response = await this.request("sendMessage", {
				chat_id: chatId,
				text: html,
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
			}, AbortSignal.timeout(10_000));
			const body = await response.json() as { ok: boolean; result?: { message_id: number } };
			if (response.ok && body.ok && body.result && Number.isSafeInteger(body.result.message_id)) return body.result.message_id;
		} catch {
			// Transport errors can embed the bot-token URL; report only the outcome.
		}
		throw new Error("Telegram did not acknowledge sendMessage");
	}

	async send(chatId: number, html: string, replyTo?: number): Promise<number> {
		try {
			const msg = await this.call<{ message_id: number }>("sendMessage", {
				chat_id: chatId,
				text: html,
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
				...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
			});
			return msg.message_id;
		} catch (err) {
			if (!String(err).includes("can't parse entities")) throw err;
			const msg = await this.call<{ message_id: number }>("sendMessage", {
				chat_id: chatId,
				text: stripTags(html),
				link_preview_options: { is_disabled: true },
			});
			return msg.message_id;
		}
	}

	async edit(chatId: number, messageId: number, html: string): Promise<void> {
		try {
			await this.call("editMessageText", {
				chat_id: chatId,
				message_id: messageId,
				text: html,
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
			});
		} catch (err) {
			const s = String(err);
			// Editing to identical content is a no-op error; not a failure.
			if (s.includes("message is not modified")) return;
			if (!s.includes("can't parse entities")) throw err;
			await this.call("editMessageText", {
				chat_id: chatId,
				message_id: messageId,
				text: stripTags(html),
			});
		}
	}

	async typing(chatId: number): Promise<void> {
		try {
			await this.call("sendChatAction", { chat_id: chatId, action: "typing" });
		} catch {
			/* cosmetic; never fail a run over it */
		}
	}

	async me(): Promise<{ id: number; username?: string }> {
		return this.call("getMe");
	}
}

export { MAX_CAPTION };

function stripTags(html: string): string {
	return html
		.replace(/<[^>]+>/g, "")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}
