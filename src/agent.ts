import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	createAgentSession,
	createCodemodeExtension,
	createMcpExtension,
	createToolSearchExtension,
	DefaultResourceLoader,
	getAgentDir,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { Config } from "./config.js";
import { ANTABOGA } from "./persona.js";
import { ReplyStream } from "./stream.js";
import type { Telegram } from "./telegram.js";

type Session = Awaited<ReturnType<typeof createAgentSession>>["session"];

/**
 * One Telegram chat ↔ one persistent pi AgentSession.
 * Messages are serialized: a message that arrives mid-run steers the run
 * instead of racing it.
 */
export class Chat {
	private session: Session | undefined;
	private queue: Promise<void> = Promise.resolve();
	private busy = false;

	constructor(
		private readonly cfg: Config,
		private readonly tg: Telegram,
		private readonly chatId: number,
	) {}

	async submit(text: string): Promise<void> {
		// Mid-run: steer the current turn rather than starting a second one.
		if (this.busy && this.session) {
			const outcome = await this.session.steer(text);
			if (outcome === "queued") return;
		}
		this.queue = this.queue.then(() => this.run(text)).catch((err) => {
			console.error(`[chat ${this.chatId}] run failed:`, err);
		});
		return this.queue;
	}

	private async run(text: string): Promise<void> {
		const session = await this.ensure();
		const stream = new ReplyStream(this.tg, this.chatId);
		this.busy = true;

		const unsubscribe = session.subscribe((event) => {
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				stream.push(event.assistantMessageEvent.delta);
			}
		});

		const typing = setInterval(() => void this.tg.typing(this.chatId), 4500);
		void this.tg.typing(this.chatId);

		try {
			await session.prompt(text);
			await stream.finish(session.getLastAssistantText() ?? "");
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			await stream.fail(message).catch(() => {});
		} finally {
			clearInterval(typing);
			unsubscribe();
			this.busy = false;
		}
	}

	/** Abort the running turn, if any. */
	async abort(): Promise<void> {
		await this.session?.abort();
	}

	/** Drop the conversation: dispose the session and start fresh next message. */
	async reset(): Promise<void> {
		await this.abort();
		this.session?.dispose();
		this.session = undefined;
	}

	async status(): Promise<string> {
		const s = this.session;
		if (!s) return "no session yet — first message creates one";
		const lines = [
			`model: ${s.model?.id ?? "unknown"}`,
			`thinking: ${s.thinkingLevel ?? "default"}`,
			`session: ${s.sessionFile ? path.basename(s.sessionFile) : "(in-memory)"}`,
			`messages: ${s.messages.length}`,
			`tools: ${s.getActiveToolNames().length}`,
		];
		return lines.join("\n");
	}

	private async ensure(): Promise<Session> {
		if (this.session) return this.session;

		const sessionDir = path.join(this.cfg.stateDir, "sessions", String(this.chatId));
		await fs.mkdir(sessionDir, { recursive: true });
		await fs.mkdir(this.cfg.workspace, { recursive: true });

		// Same built-ins the CLI loads: codemode + tool search + MCP (e.g. amem).
		// Skills shipped in this repo travel with the deploy: the session cwd is the
		// VM workspace, so repo skills must be added explicitly, not discovered.
		const loader = new DefaultResourceLoader({
			cwd: this.cfg.workspace,
			agentDir: getAgentDir(),
			extensionFactories: [createCodemodeExtension(), createToolSearchExtension(), createMcpExtension()],
			additionalSkillPaths: [fileURLToPath(new URL("../.pi/skills", import.meta.url))],
			appendSystemPromptOverride: (base) => [...base, ANTABOGA],
		});
		await loader.reload();

		// `+name` keeps the default tools and adds these on top.
		const settingsManager = SettingsManager.create(this.cfg.workspace);
		settingsManager.applyOverrides({ defaultTools: ["+codemode", "+tool_search"] });

		const { session, modelFallbackMessage } = await createAgentSession({
			cwd: this.cfg.workspace,
			resourceLoader: loader,
			settingsManager,
			sessionManager: SessionManager.continueRecent(this.cfg.workspace, sessionDir),
		});
		if (modelFallbackMessage) console.warn(`[chat ${this.chatId}] ${modelFallbackMessage}`);

		await session.bindExtensions({});
		this.session = session;
		return session;
	}
}
