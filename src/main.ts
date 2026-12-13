import fs from "node:fs/promises";
import path from "node:path";
import { Chat } from "./agent.js";
import { loadConfig } from "./config.js";
import { DailyReview } from "./review.js";
import { ReviewStore } from "./review-store.js";
import { Telegram, type Update } from "./telegram.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const COMMANDS = [
	{ command: "new", description: "Start a fresh conversation" },
	{ command: "status", description: "Show model and session status" },
	{ command: "abort", description: "Stop the running turn" },
	{ command: "help", description: "Show available commands" },
	{ command: "reviewon", description: "Enable daily review: /reviewon HH:MM (WIB)" },
	{ command: "reviewoff", description: "Pause daily review" },
];

const HELP = [
	"<b>Antaboga</b> — pi agent on Telegram",
	"",
	...COMMANDS.map(({ command, description }) => `<code>/${command}</code> — ${description}`),
	"",
	"Anything else is a prompt to the agent.",
].join("\n");

async function main(): Promise<void> {
	const cfg = loadConfig();
	const tg = new Telegram(cfg.botToken);
	const chats = new Map<number, Chat>();

	const me = await tg.me();
	console.log(`pi-telegram up as @${me.username ?? me.id} | workspace ${cfg.workspace} | state ${cfg.stateDir}`);
	console.log(`allowlist: ${[...cfg.allowedUserIds].join(", ")}`);
	void tg.setMyCommands(COMMANDS).catch(() => {
		console.warn("Telegram command menu registration failed; typed commands still work");
	});

	const reviews = new DailyReview(new ReviewStore(cfg.stateDir), cfg.allowedUserIds, (id, html) => tg.sendOnce(id, html));
	const tickReviews = () => void reviews.tick().catch(() => console.warn("Daily review tick failed"));
	tickReviews();
	setInterval(tickReviews, 15_000).unref();

	const offsetFile = path.join(cfg.stateDir, "offset.json");
	let offset = 0;
	try {
		const saved = JSON.parse(await fs.readFile(offsetFile, "utf8")) as { offset?: number };
		if (typeof saved.offset === "number") offset = saved.offset;
	} catch {
		/* first run */
	}

	const persistOffset = async (next: number) => {
		offset = next;
		await fs.mkdir(cfg.stateDir, { recursive: true }).catch(() => {});
		await fs.writeFile(offsetFile, JSON.stringify({ offset }), "utf8").catch(() => {});
	};

	const chatFor = (chatId: number): Chat => {
		let chat = chats.get(chatId);
		if (!chat) {
			chat = new Chat(cfg, tg, chatId);
			chats.set(chatId, chat);
		}
		return chat;
	};

	const handle = async (update: Update): Promise<void> => {
		const msg = update.message;
		if (!msg?.text) return;
		const from = msg.from;
		if (!from || from.is_bot) return;

		// Allowlist: everything not from an approved human is ignored, silently.
		if (!cfg.allowedUserIds.has(from.id)) {
			console.warn(`[deny] user ${from.id} (@${from.username ?? "?"}) in chat ${msg.chat.id}`);
			return;
		}

		const text = msg.text.trim();
		if (await reviews.handle({
			chatId: msg.chat.id, chatType: msg.chat.type, userId: from.id, text,
			replyTo: msg.reply_to_message?.message_id,
		}).catch(() => {
			console.warn("Daily review reply could not be processed");
			return true;
		})) return;
		const chat = chatFor(msg.chat.id);

		if (text === "/new") {
			await chat.reset();
			await tg.send(msg.chat.id, "🌱 fresh session — history dropped");
			return;
		}
		if (text === "/status") {
			await tg.send(msg.chat.id, escape(await chat.status()));
			return;
		}
		if (text === "/abort") {
			await chat.abort();
			await tg.send(msg.chat.id, "🛑 aborted");
			return;
		}
		if (text === "/help" || text === "/start") {
			await tg.send(msg.chat.id, HELP);
			return;
		}

		await chat.submit(text);
	};

	let backoff = 1000;
	for (;;) {
		let updates: Update[];
		try {
			updates = await tg.getUpdates(offset, 50);
			backoff = 1000;
		} catch (err) {
			console.error(`poll failed (${String(err)}), retrying in ${backoff}ms`);
			await sleep(backoff);
			backoff = Math.min(backoff * 2, 30_000);
			continue;
		}

		for (const update of updates) {
			// Acknowledge before handling so a restart never replays a message.
			await persistOffset(update.update_id + 1);
			void handle(update).catch((err) => console.error("handle failed:", err));
		}
	}
}

function escape(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));
process.on("uncaughtException", (err) => console.error("uncaughtException:", err));

main().catch((err) => {
	console.error("fatal:", err);
	process.exit(1);
});
