import fs from "node:fs/promises";
import path from "node:path";

export interface ReviewCard {
	id: string;
	question: string;
	answer: string;
	source: string;
}

export interface ChatReview {
	userId: number;
	time: string | null;
	lastAttempt?: string;
	due: Record<string, string>;
	pending?: { cardId: string; messageId: number; stage: "answer" | "rating" };
}

export class ReviewStore {
	constructor(private readonly dir: string) {}

	private async read(name: string): Promise<unknown> {
		try {
			return JSON.parse(await fs.readFile(path.join(this.dir, name), "utf8"));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw err;
		}
	}

	async load(): Promise<Record<string, ChatReview>> {
		const saved = await this.read("review-state.json");
		if (saved === undefined) return {};
		if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("Invalid review state");
		return saved as Record<string, ChatReview>;
	}

	async save(state: Record<string, ChatReview>): Promise<void> {
		await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
		const file = path.join(this.dir, "review-state.json");
		await fs.writeFile(file + ".tmp", JSON.stringify(state), { mode: 0o600, flush: true });
		await fs.rename(file + ".tmp", file);
	}

	async deck(): Promise<ReviewCard[]> {
		const raw = await this.read("review-deck.json");
		if (raw === undefined) return [];
		if (!Array.isArray(raw)) throw new Error("Invalid review deck");
		const seen = new Set<string>();
		for (const card of raw) {
			if (!card || typeof card.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(card.id) ||
				seen.has(card.id) ||
				typeof card.question !== "string" || !card.question.trim() || card.question.length > 250 ||
				typeof card.answer !== "string" || !card.answer.trim() || card.answer.length > 500 ||
				typeof card.source !== "string" || !card.source.startsWith("4_main-notes/") ||
				!card.source.endsWith(".md") || card.source.length > 250 || card.source.split("/").includes("..")) {
				throw new Error("Invalid review card");
			}
			seen.add(card.id);
		}
		return raw as ReviewCard[];
	}
}
