import "./test-env.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

/**
 * Recovery of retries stranded by the old scanner deadlock, against a
 * single-node replica set so recovery runs inside a transaction. Each test
 * seeds the state that bug left behind: the claim and outbox event rolled
 * back, then the FSM write landed, so the task is `ready`/`queued` with its
 * scheduling-time `lastRetryAt`, an audit row, and no outbox event.
 */

const MONGO_BINARY_VERSION = "7.0.37";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let replSet: MongoMemoryReplSet | undefined;

async function load() {
    const [{ default: TaskModel }, { default: TaskActionModel }, { default: OutboxEventModel }, scheduler] =
        await Promise.all([
            import("@semantask/db/models/Task"),
            import("@semantask/db/models/TaskAction"),
            import("@semantask/db/models/OutboxEvent"),
            import("../services/retry-scheduler.js"),
        ]);
    await Promise.all([TaskModel.init(), TaskActionModel.init(), OutboxEventModel.init()]);
    return { TaskModel, TaskActionModel, OutboxEventModel, ...scheduler };
}

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        binary: { version: MONGO_BINARY_VERSION },
        replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    process.env.MONGODB_URI = replSet.getUri("retry_stranded_test");
    await mongoose.connect(process.env.MONGODB_URI);
});

beforeEach(async () => {
    const { TaskModel, TaskActionModel, OutboxEventModel } = await load();
    await Promise.all([TaskModel.deleteMany({}), TaskActionModel.deleteMany({}), OutboxEventModel.deleteMany({})]);
});

after(async () => {
    await mongoose.disconnect();
    await replSet?.stop();
});

type Seed = {
    dueAgoMs: number;
    lastRetryAt?: Date | null;
    nextRetryAt?: Date | null;
    cancelRequestedAt?: Date | null;
    leaseOwner?: string | null;
    leaseExpiresAt?: Date | null;
    withAuditRow?: boolean;
};

async function seedStrandedTask(seed: Seed) {
    const { TaskModel, TaskActionModel } = await load();
    const nextRetryAt = seed.nextRetryAt === undefined ? new Date(Date.now() - seed.dueAgoMs) : seed.nextRetryAt;
    const retryCount = 1;
    const task = await TaskModel.create({
        conversationId: new mongoose.Types.ObjectId(),
        organizationId: null,
        title: "Retry lost by the old scanner",
        status: "partial",
        lifecycleState: "ready",
        createdBy: new mongoose.Types.ObjectId(),
        source: "manual",
        confidence: 1,
        dedupeKey: `stranded-${new mongoose.Types.ObjectId().toString()}`,
        retryCount,
        maxRetries: 3,
        nextRetryAt,
        // Scheduling stamps lastRetryAt before the backoff elapses.
        lastRetryAt: seed.lastRetryAt === undefined
            ? (nextRetryAt ? new Date(nextRetryAt.getTime() - 5_000) : null)
            : seed.lastRetryAt,
        lastRetryReason: "LLM_ERROR: provider unavailable",
        cancelRequestedAt: seed.cancelRequestedAt ?? null,
        leaseOwner: seed.leaseOwner ?? null,
        leaseExpiresAt: seed.leaseExpiresAt ?? null,
        executionState: { kind: "queued", queuedAt: new Date().toISOString() },
    });
    if (seed.withAuditRow !== false) {
        await TaskActionModel.create({
            taskId: task._id,
            conversationId: task.conversationId,
            actorType: "system",
            actorId: null,
            actionType: "none",
            toolName: "none",
            parameters: { retryCount },
            executionState: "queued",
            summary: `Autonomous retry #${retryCount} enqueued.`,
            reason: "Scheduled retry",
            idempotencyKey: `task.execution.requested:${task._id.toString()}:retry:${retryCount}:action`,
        });
    }
    return task;
}

test("re-enqueues a recently stranded retry once", { timeout: 60_000 }, async () => {
    const { TaskModel, TaskActionModel, OutboxEventModel, recoverStrandedRetriesOnce } = await load();
    const task = await seedStrandedTask({ dueAgoMs: 10 * MINUTE });
    const taskId = task._id.toString();

    const result = await recoverStrandedRetriesOnce("stranded-test");

    assert.deepEqual(result, { recovered: 1, stale: 0 });
    const event = await OutboxEventModel.findOne({ dedupeKey: `task.execution.requested:${taskId}:retry:1` }).lean();
    assert.ok(event, "the lost retry event is written again");
    assert.equal(event.topic, "task.execution.requested");
    assert.equal(event.status, "pending");
    assert.equal((event.payload as Record<string, unknown>).taskId, taskId);
    assert.equal((event.payload as Record<string, unknown>).isRetry, true);
    assert.equal((event.payload as Record<string, unknown>).needsApproval, false);
    assert.equal((event.payload as Record<string, unknown>).explicitManagerRequest, undefined);

    const updated = await TaskModel.findById(task._id).lean();
    assert.equal(updated?.lifecycleState, "ready");
    assert.equal((updated?.executionState as { kind?: string } | null)?.kind, "queued");
    assert.ok(updated?.lastRetryAt && updated.nextRetryAt && updated.lastRetryAt >= updated.nextRetryAt,
        "lastRetryAt is stamped past nextRetryAt, as a real claim would");
    assert.equal(await TaskActionModel.countDocuments({ taskId: task._id, executionState: "queued" }), 1,
        "the existing audit row is reused, not duplicated");

    // Recovered tasks no longer match, so a second pass does nothing.
    assert.deepEqual(await recoverStrandedRetriesOnce("stranded-test"), { recovered: 0, stale: 0 });
    assert.equal(await OutboxEventModel.countDocuments({}), 1);
});

test("leaves a retry stranded longer than the max age alone", { timeout: 60_000 }, async () => {
    const { TaskModel, OutboxEventModel, recoverStrandedRetriesOnce, STRANDED_RETRY_MAX_AGE_MS } = await load();
    const task = await seedStrandedTask({ dueAgoMs: STRANDED_RETRY_MAX_AGE_MS + DAY });
    const before = await TaskModel.findById(task._id).lean();

    const result = await recoverStrandedRetriesOnce("stranded-test");

    assert.deepEqual(result, { recovered: 0, stale: 1 });
    assert.equal(await OutboxEventModel.countDocuments({}), 0, "an old retry is not re-run");
    const afterScan = await TaskModel.findById(task._id).lean();
    assert.deepEqual(afterScan?.lastRetryAt, before?.lastRetryAt);
    assert.equal(afterScan?.lifecycleState, "ready");
});

test("recovers the recent retry and skips the old one in the same pass", { timeout: 60_000 }, async () => {
    const { OutboxEventModel, recoverStrandedRetriesOnce, STRANDED_RETRY_MAX_AGE_MS } = await load();
    const recent = await seedStrandedTask({ dueAgoMs: MINUTE });
    await seedStrandedTask({ dueAgoMs: STRANDED_RETRY_MAX_AGE_MS + MINUTE });

    assert.deepEqual(await recoverStrandedRetriesOnce("stranded-test"), { recovered: 1, stale: 1 });
    const events = await OutboxEventModel.find({}).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0]?.dedupeKey, `task.execution.requested:${recent._id.toString()}:retry:1`);
});

test("does not touch ready tasks that are not stranded retries", { timeout: 60_000 }, async () => {
    const { TaskModel, OutboxEventModel, recoverStrandedRetriesOnce } = await load();
    const dueAt = new Date(Date.now() - 10 * MINUTE);

    // A retry the scanner claimed normally: lastRetryAt is the scan time.
    await seedStrandedTask({ dueAgoMs: 0, nextRetryAt: dueAt, lastRetryAt: new Date(dueAt.getTime() + 1_000) });
    // A task that never retried, such as a new coordination task.
    await seedStrandedTask({ dueAgoMs: 0, nextRetryAt: null, lastRetryAt: null, withAuditRow: false });
    // Cancellation requested.
    await seedStrandedTask({ dueAgoMs: 10 * MINUTE, cancelRequestedAt: new Date() });
    // A live lease: a worker is on it.
    await seedStrandedTask({
        dueAgoMs: 10 * MINUTE,
        leaseOwner: "worker-live",
        leaseExpiresAt: new Date(Date.now() + MINUTE),
    });
    const before = await TaskModel.find({}).sort({ _id: 1 }).lean();

    assert.deepEqual(await recoverStrandedRetriesOnce("stranded-test"), { recovered: 0, stale: 0 });
    assert.equal(await OutboxEventModel.countDocuments({}), 0);
    const afterScan = await TaskModel.find({}).sort({ _id: 1 }).lean();
    assert.deepEqual(afterScan.map((task) => task.lastRetryAt), before.map((task) => task.lastRetryAt));
});

test("does not enqueue a second event when the retry's event exists", { timeout: 60_000 }, async () => {
    const { TaskModel, OutboxEventModel, recoverStrandedRetriesOnce } = await load();
    // Due earlier, so the scan reaches it first.
    const task = await seedStrandedTask({ dueAgoMs: 20 * MINUTE });
    const stranded = await seedStrandedTask({ dueAgoMs: 10 * MINUTE });
    const dedupeKey = `task.execution.requested:${task._id.toString()}:retry:1`;
    await OutboxEventModel.create({
        topic: "task.execution.requested",
        dedupeKey,
        payload: { taskId: task._id.toString() },
        status: "pending",
        attempts: 0,
        availableAt: new Date(),
    });

    // Skipping the first does not end the pass: the second is still recovered.
    assert.deepEqual(await recoverStrandedRetriesOnce("stranded-test"), { recovered: 1, stale: 0 });
    assert.equal(await OutboxEventModel.countDocuments({ dedupeKey }), 1);
    assert.ok(await OutboxEventModel.exists({ dedupeKey: `task.execution.requested:${stranded._id.toString()}:retry:1` }));

    // Stamped, so it is not checked again on the next pass.
    const updated = await TaskModel.findById(task._id).lean();
    assert.ok(updated?.lastRetryAt && updated.nextRetryAt && updated.lastRetryAt >= updated.nextRetryAt);
});
