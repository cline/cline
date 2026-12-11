/**
 * Boundary tests for SyncWorker ↔ ClineBlobStorage blob-write error propagation.
 *
 * Regression coverage for #15937: the sync worker's upload loop wraps
 * `blobStorage.store(...)` in try/catch so a failed upload can be marked as
 * failed and retried on the next sync interval (the contract documented in
 * docs/enterprise-solutions/monitoring/prompt-storage.mdx). Because the public
 * `store()` template method swallows errors, the catch was unreachable and
 * failed uploads were marked as synced and dropped from the queue.
 *
 * The tests drive the real boundary — SyncWorker + ClineBlobStorage + a
 * StorageAdapter that rejects (or a real S3 adapter talking to a local HTTP
 * server) — and assert on queue state and worker events, not on internal
 * helpers.
 */
import { afterEach, beforeEach, describe, it } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as assert from "assert"
import { expect } from "chai"
import type { StorageAdapter } from "@/shared/storage/adapters"
import { blobStorage } from "@/shared/storage/ClineBlobStorage"

import { SyncQueue, type SyncQueueItem } from "./queue"
import { SyncWorker, type SyncWorkerEvent } from "./worker"

/** Blob store settings with a bucket/keys that satisfy isConfigured(). */
const BLOB_SETTINGS = {
	adapterType: "s3",
	bucket: "test-bucket",
	accessKeyId: "test-access-key",
	secretAccessKey: "test-secret",
	region: "us-east-1",
}

/** Worker options with a huge interval so only the initial run executes. */
const WORKER_OPTIONS = {
	...BLOB_SETTINGS,
	userDistinctId: "user-1",
	intervalMs: 3_600_000,
	maxRetries: 5,
	batchSize: 10,
	maxQueueSize: 1000,
	backfillEnabled: false,
}

const TASK_KEY = "api_conversation_history.json"

/**
 * Replace the blob storage singleton's adapter. ClineStorage.store() and
 * ClineBlobStorage._store() stay real; only the transport is substituted.
 */
function setAdapter(adapter: StorageAdapter): void {
	;(blobStorage as unknown as { adapter: StorageAdapter }).adapter = adapter
}

function rejectingAdapter(error: unknown): StorageAdapter {
	return {
		read: async () => undefined,
		write: async () => {
			throw error
		},
		remove: async () => {},
	}
}

function resolvingAdapter(): StorageAdapter {
	return {
		read: async () => undefined,
		write: async () => {},
		remove: async () => {},
	}
}

/** Adapter that rejects only for a specific task id, to test mixed batches. */
function selectivelyRejectingAdapter(failingTaskId: string, error: unknown): StorageAdapter {
	return {
		read: async () => undefined,
		write: async (key: string) => {
			if (key.includes(failingTaskId)) {
				throw error
			}
		},
		remove: async () => {},
	}
}

/**
 * Run exactly one sync pass through the public worker lifecycle.
 * `stop()` waits for the in-flight processing run before resolving.
 */
async function runWorkerOnce(queue: SyncQueue): Promise<SyncWorkerEvent[]> {
	const events: SyncWorkerEvent[] = []
	const worker = new SyncWorker(queue, WORKER_OPTIONS)
	worker.onEvent((event) => events.push(event))
	worker.start()
	await worker.stop()
	return events
}

/** The enum behind SyncWorkerEvent is not exported; compare widened types. */
function eventsOfType(events: SyncWorkerEvent[], type: string): Array<Record<string, any>> {
	return events.filter((event) => String(event.type) === type) as Array<Record<string, any>>
}

function singleEvent(events: SyncWorkerEvent[], type: string): Record<string, any> {
	const matches = eventsOfType(events, type)
	expect(matches.length, `expected exactly one '${type}' event`).to.equal(1)
	return matches[0]
}

describe("SyncWorker blob write error propagation", () => {
	let queueDir: string

	beforeEach(() => {
		queueDir = fs.mkdtempSync(path.join(os.tmpdir(), "cline-sync-worker-test-"))
		SyncQueue.reset()
		// Mark the singleton initialized once so per-test adapter swaps keep
		// isReady() true without network access.
		blobStorage.init(BLOB_SETTINGS)
		setAdapter(rejectingAdapter(new Error("S3 write failed")))
	})

	afterEach(() => {
		SyncQueue.reset()
		fs.rmSync(queueDir, { recursive: true, force: true })
	})

	function newQueue(): SyncQueue {
		return SyncQueue.getInstance(path.join(queueDir, "sync-queue.json"))
	}

	it("keeps a failed upload in the queue and marks it failed instead of dropping it", async () => {
		const queue = newQueue()
		queue.enqueue("task-1", TASK_KEY, '{"messages":[]}')

		const events = await runWorkerOnce(queue)

		// The item must survive the failed upload for the next sync interval.
		const item: SyncQueueItem | undefined = queue.getItem("task-1", TASK_KEY)
		expect(item, "failed upload must not be removed from the queue").to.not.be.undefined
		expect(item!.status).to.equal("failed")
		expect(item!.retryCount).to.equal(1)
		expect(item!.lastError).to.equal("S3 write failed")

		const failed = singleEvent(events, "item_failed")
		expect(failed.error).to.equal("S3 write failed")
		expect(eventsOfType(events, "item_synced")).to.have.length(0)

		const completed = singleEvent(events, "sync_completed")
		expect(completed.successCount).to.equal(0)
		expect(completed.failCount).to.equal(1)
	})

	it("records non-Error rejections as the item's last error", async () => {
		const queue = newQueue()
		queue.enqueue("task-1", TASK_KEY, '{"messages":[]}')

		setAdapter(rejectingAdapter("string boom"))
		const events = await runWorkerOnce(queue)

		const item = queue.getItem("task-1", TASK_KEY)
		expect(item, "failed upload must not be removed from the queue").to.not.be.undefined
		expect(item!.status).to.equal("failed")
		expect(item!.lastError).to.equal("string boom")

		const failed = singleEvent(events, "item_failed")
		expect(failed.error).to.equal("string boom")
	})

	it("removes an item from the queue after a successful upload", async () => {
		const queue = newQueue()
		queue.enqueue("task-1", TASK_KEY, '{"messages":[]}')

		setAdapter(resolvingAdapter())
		const events = await runWorkerOnce(queue)

		expect(queue.getItem("task-1", TASK_KEY)).to.be.undefined
		expect(eventsOfType(events, "item_synced")).to.have.length(1)

		const completed = singleEvent(events, "sync_completed")
		expect(completed.successCount).to.equal(1)
		expect(completed.failCount).to.equal(0)
	})

	it("continues the batch after a failed write, syncing the remaining items", async () => {
		const queue = newQueue()
		queue.enqueue("task-a", TASK_KEY, '{"messages":[]}')
		queue.enqueue("task-b", TASK_KEY, '{"messages":[]}')

		setAdapter(selectivelyRejectingAdapter("task-a", new Error("S3 write failed")))
		const events = await runWorkerOnce(queue)

		const failedItem = queue.getItem("task-a", TASK_KEY)
		expect(failedItem, "failed item must stay queued").to.not.be.undefined
		expect(failedItem!.status).to.equal("failed")
		expect(queue.getItem("task-b", TASK_KEY)).to.be.undefined

		const completed = singleEvent(events, "sync_completed")
		expect(completed.successCount).to.equal(1)
		expect(completed.failCount).to.equal(1)
	})

	it("retries a previously failed item on the next sync interval until it succeeds", async () => {
		const queue = newQueue()
		queue.enqueue("task-1", TASK_KEY, '{"messages":[]}')

		// First interval: upload fails, item must stay queued.
		await runWorkerOnce(queue)
		const failedItem = queue.getItem("task-1", TASK_KEY)
		expect(failedItem, "failed item must stay queued for the next interval").to.not.be.undefined
		expect(failedItem!.retryCount).to.equal(1)

		// Second interval: upload succeeds, item is removed.
		setAdapter(resolvingAdapter())
		const events = await runWorkerOnce(queue)

		expect(queue.getItem("task-1", TASK_KEY)).to.be.undefined
		expect(eventsOfType(events, "item_synced")).to.have.length(1)
	})

	it("propagates write errors from _dangerousStore instead of swallowing them", async () => {
		setAdapter(rejectingAdapter(new Error("S3 write failed")))

		await assert.rejects(() => blobStorage._dangerousStore("direct-key", "content"), /S3 write failed/)
	})

	it("marks items failed when the real S3 adapter receives an error response", async () => {
		const requests: Array<{ path: string; body: string }> = []
		// 403 (AccessDenied) rather than 5xx: Bun's global fetch silently retries
		// server-error responses, which would exceed the per-test timeout.
		let status = 403
		const server = Bun.serve({
			port: 0,
			fetch: async (req) => {
				if (req.method !== "PUT") {
					return new Response("method not allowed", { status: 405 })
				}
				requests.push({ path: new URL(req.url).pathname, body: await req.text() })
				return new Response("AccessDenied", { status })
			},
		})

		try {
			// Re-init with a real adapter pointed at the local erroring endpoint.
			blobStorage.init({ ...BLOB_SETTINGS, endpoint: `http://127.0.0.1:${server.port}` })
			const queue = newQueue()
			queue.enqueue("task-1", TASK_KEY, '{"messages":[]}')

			const events = await runWorkerOnce(queue)

			// Wire-level: the upload actually left the process with the expected
			// object key and payload before the failure was handled.
			expect(requests).to.have.length(1)
			expect(requests[0].path).to.equal("/test-bucket/tasks/user-1/task-1/api_conversation_history.json")
			expect(requests[0].body).to.equal('{"messages":[]}')

			const item = queue.getItem("task-1", TASK_KEY)
			expect(item, "failed upload must not be removed from the queue").to.not.be.undefined
			expect(item!.status).to.equal("failed")
			expect(item!.lastError).to.include("Failed to write")
			expect(item!.lastError).to.include("403")

			const completed = singleEvent(events, "sync_completed")
			expect(completed.successCount).to.equal(0)
			expect(completed.failCount).to.equal(1)

			// Same real adapter, successful response: the item syncs and is removed.
			status = 200
			const successEvents = await runWorkerOnce(queue)
			expect(queue.getItem("task-1", TASK_KEY)).to.be.undefined
			expect(eventsOfType(successEvents, "item_synced")).to.have.length(1)
		} finally {
			server.stop(true)
		}
	})
})
