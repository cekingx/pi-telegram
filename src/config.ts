import path from "node:path";

export interface Config {
	botToken: string;
	allowedUserIds: ReadonlySet<number>;
	/** Working directory the agent operates in (the VM workspace). */
	workspace: string;
	/** Where per-chat session JSONL and poll offset live. */
	stateDir: string;
	/** Model override; empty = use the VM's pi settings. */
	model: string;
}

function required(name: string): string {
	const v = process.env[name];
	if (!v) {
		throw new Error(`missing required env var ${name} (see .env.example)`);
	}
	return v;
}

export function loadConfig(): Config {
	const ids = (process.env.TELEGRAM_ALLOWED_USER_IDS ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => {
			const n = Number(s);
			if (!Number.isSafeInteger(n) || n <= 0) {
				throw new Error(`TELEGRAM_ALLOWED_USER_IDS: "${s}" is not a numeric Telegram user id`);
			}
			return n;
		});
	if (ids.length === 0) {
		throw new Error("TELEGRAM_ALLOWED_USER_IDS is empty — refusing to run an open bot");
	}

	const workspace = path.resolve(process.env.AGENT_WORKSPACE ?? path.join(process.env.HOME ?? ".", "agent-workspace"));
	const stateDir = path.resolve(process.env.AGENT_STATE_DIR ?? path.join(process.env.HOME ?? ".", ".pi-telegram"));

	return {
		botToken: required("TELEGRAM_BOT_TOKEN"),
		allowedUserIds: new Set(ids),
		workspace,
		stateDir,
		model: process.env.PI_MODEL ?? "",
	};
}
