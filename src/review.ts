import { ReviewStore } from "./review-store.js";

const wib = new Intl.DateTimeFormat("sv-SE", {
	timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
	hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function reviewTime(now: Date) {
	const part = Object.fromEntries(wib.formatToParts(now).map(({ type, value }) => [type, value]));
	return { day: part.year + "-" + part.month + "-" + part.day, time: part.hour + ":" + part.minute };
}

function later(day: string, days: number) {
	const date = new Date(day + "T00:00:00Z");
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

interface ReviewMessage {
	chatId: number;
	chatType: string;
	userId: number;
	text: string;
	replyTo: number | undefined;
}

type SendOnce = (chatId: number, html: string) => Promise<number>;

export class DailyReview {
	private tail: Promise<unknown> = Promise.resolve();
	private ticking = false;

	constructor(
		private readonly store: ReviewStore,
		private readonly allowed: ReadonlySet<number>,
		private readonly sendOnce: SendOnce,
		private readonly warn: (message: string) => void = console.warn,
		private readonly info: (message: string) => void = console.info,
	) {}

	private serial<T>(work: () => Promise<T>): Promise<T> {
		const next = this.tail.then(work);
		this.tail = next.catch(() => {});
		return next;
	}

	async handle(msg: ReviewMessage, now = new Date()): Promise<boolean> {
		if (!this.allowed.has(msg.userId)) return false;
		const on = /^\/reviewon(?:\s+(.*))?$/.exec(msg.text);
		const off = msg.text === "/reviewoff";
		if (!on && !off && !msg.replyTo) return false;
		if (msg.chatType !== "private") {
			if (!on && !off) return false;
			await this.sendOnce(msg.chatId, "Review reminders can only be configured in a private chat.");
			return true;
		}

		return this.serial(async () => {
			const state = await this.store.load();
			const existing = state[msg.chatId];
			if (existing && existing.userId !== msg.userId) return false;
			if (on || off) {
				const time = on?.[1];
				if (!off && (!time || !timePattern.test(time))) {
					await this.sendOnce(msg.chatId, "Usage: <code>/reviewon 07:30</code> (WIB)");
					return true;
				}
				const chat = existing ?? { userId: msg.userId, time: null, due: {} };
				chat.time = off ? null : time!;
				if (off) delete chat.pending;
				state[msg.chatId] = chat;
				await this.store.save(state);
				this.info(off ? `Daily review paused chat=${msg.chatId}` : `Daily review enabled chat=${msg.chatId} time=${time} WIB`);
				await this.sendOnce(msg.chatId, off ? "Review reminders paused." : "Review reminders enabled for " + time + " WIB.");
				return true;
			}

			const pending = existing?.pending;
			if (!existing?.time || !pending || pending.messageId !== msg.replyTo) return false;
			if (pending.stage === "rating") {
				const rating = msg.text.toLowerCase();
				if (rating !== "easy" && rating !== "hard") {
					await this.sendOnce(msg.chatId, "Reply to the reference answer with <code>easy</code> or <code>hard</code>.");
					return true;
				}
				const due = later(reviewTime(now).day, rating === "easy" ? 7 : 1);
				existing.due[pending.cardId] = due;
				delete existing.pending;
				await this.store.save(state);
				this.info(`Daily review rated chat=${msg.chatId} card=${pending.cardId} rating=${rating} next=${due}`);
				await this.sendOnce(msg.chatId, "Next review: " + due + ".");
				return true;
			}

			const card = (await this.store.deck()).find(({ id }) => id === pending.cardId);
			if (!card) {
				delete existing.pending;
				await this.store.save(state);
				await this.sendOnce(msg.chatId, "That question is no longer in the review deck.");
				return true;
			}
			const id = await this.sendOnce(msg.chatId, "<b>Reference answer</b>\n\n" + escape(card.answer) +
				"\n\nSource: " + escape(card.source) + "\nReply to this message with <code>easy</code> or <code>hard</code>.");
			existing.pending = { cardId: card.id, messageId: id, stage: "rating" };
			await this.store.save(state);
			return true;
		});
	}

	async tick(clock: () => Date = () => new Date()): Promise<void> {
		if (this.ticking) return;
		this.ticking = true;
		try {
			await this.serial(async () => {
				const state = await this.store.load();
				let deck: Awaited<ReturnType<ReviewStore["deck"]>> | undefined;
				for (const [chatId, chat] of Object.entries(state)) {
					const { day, time } = reviewTime(clock());
					if (Number(chatId) !== chat.userId || !this.allowed.has(chat.userId) ||
						chat.time !== time || chat.lastAttempt === day) continue;
					deck ??= await this.store.deck();
					const due = (id: string) => Object.hasOwn(chat.due, id) ? chat.due[id] ?? "" : "";
					const card = deck.filter(({ id }) => due(id) <= day)
						.sort((a, b) => due(a.id).localeCompare(due(b.id)))[0];
					if (!card) {
						this.info(`Daily review skipped chat=${chatId} time=${time} reason=no-card-due`);
						continue;
					}
					// Claim before dispatch: a missing acknowledgment must not trigger a resend.
					chat.lastAttempt = day;
					await this.store.save(state);
					try {
						const messageId = await this.sendOnce(Number(chatId), "<b>Daily review</b>\n\n" +
							escape(card.question) + "\n\nReply to this message to see the reference answer.");
						chat.pending = { cardId: card.id, messageId, stage: "answer" };
						await this.store.save(state);
						this.info(`Daily review sent chat=${chatId} card=${card.id} messageId=${messageId}`);
					} catch {
						this.warn(`Daily review delivery failed chat=${chatId} card=${card.id}; the scheduled attempt will not be repeated.`);
					}
				}
			});
		} finally {
			this.ticking = false;
		}
	}
}
