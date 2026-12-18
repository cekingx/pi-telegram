import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const built = (file) => pathToFileURL(path.resolve(process.env.TEST_DIST_DIR ?? "dist", file));
const { DailyReview } = await import(built("review.js"));
const { ReviewStore } = await import(built("review-store.js"));
const { Telegram } = await import(built("telegram.js"));
const time = (day = "10", minute = "30") => new Date("2026-01-" + day + "T00:" + minute + ":00Z");
const chat = (text, replyTo) => ({ chatId: 7, userId: 7, chatType: "private", text, replyTo });

async function fixture(t) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-review-"));
	t.after(() => fs.rm(dir, { recursive: true, force: true }));
	const store = new ReviewStore(dir);
	await fs.writeFile(path.join(dir, "review-deck.json"), JSON.stringify([
		{ id: "recall", question: "Why <recall>?", answer: "Test & check.", source: "4_main-notes/Example.md" },
	]));
	const sent = [];
	const mock = async (id, text) => (sent.push({ id, text }), sent.length);
	const service = (transport = mock, ids = [7]) => new DailyReview(store, new Set(ids), transport, () => {}, () => {});
	return { store, sent, mock, service };
}

test("opt-in is private, uses WIB, and survives restart without a duplicate", async (t) => {
	const { service, sent, store } = await fixture(t);
	const review = service();
	await review.tick(time);
	assert.equal(sent.length, 0);
	assert.equal(await review.handle({ ...chat("/reviewon 07:30"), userId: 99 }), false);
	assert.equal(await review.handle({ ...chat("/reviewon 07:30"), chatType: "group" }), true);
	assert.deepEqual(await store.load(), {});
	await review.handle(chat("/reviewon 07:30"));
	await review.tick(() => time("10", "31"));
	assert.equal(sent.length, 2);
	await Promise.all([review.tick(time), review.tick(time)]);
	assert.match(sent[2].text, /&lt;recall&gt;/);
	assert.equal(sent[2].id, 7);
	await service().tick(time);
	assert.equal(sent.length, 3);
});

test("only a reply to the current review advances it, and a rating persists", async (t) => {
	const { service, sent, store } = await fixture(t);
	const review = service();
	await review.handle(chat("/reviewon 07:30"));
	await review.tick(time);
	assert.equal(await service().handle(chat("regular chat", 1)), false);
	assert.equal(await service().handle(chat("my answer", 2)), true);
	assert.match(sent[2].text, /Test &amp; check/);
	assert.equal(await service().handle(chat("easy", 3), time()), true);
	assert.equal((await store.load())[7].due.recall, "2026-01-17");
	await review.tick(() => time("11"));
	assert.equal(sent.length, 4);
	await review.tick(() => time("17"));
	assert.match(sent[4].text, /Daily review/);
});

test("a failed acknowledgment is not retried; pause and revoked access prevent sends", async (t) => {
	const { service, sent, store } = await fixture(t);
	await service().handle(chat("/reviewon 07:30"));
	let attempts = 0;
	await service(async () => { attempts++; throw new Error("lost acknowledgment"); }).tick(time);
	assert.equal(attempts, 1);
	assert.equal((await store.load())[7].lastAttempt, "2026-01-10");
	await service().tick(time);
	await service(undefined, []).tick(() => time("11"));
	assert.equal(sent.length, 1);
	await service().handle(chat("/reviewoff"));
	await service().tick(() => time("11"));
	assert.equal(sent.length, 2);
});

test("Telegram sends only once when fetch loses acknowledgment", async (t) => {
	let requests = 0;
	t.mock.method(globalThis, "fetch", async () => { requests++; throw new Error("sensitive transport error"); });
	await assert.rejects(new Telegram("mock").sendOnce(7, "test"), /^Error: Telegram did not acknowledge sendMessage$/);
	assert.equal(requests, 1);
});
