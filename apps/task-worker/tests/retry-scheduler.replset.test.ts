import "./test-env.js";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

/**
 * Runs the real retry scanner against a single-node replica set, so the scan
 * goes through `session.withTransaction`. Every write the scanner makes to the
 * claimed task must join that transaction: a write outside it waits on the
 * transaction's document lock while the transaction waits on the write, until
 * MongoDB aborts the transaction and the retry's outbox event is lost.
 */

// Matches the auth integration tests and the CI binary cache key.
const MONGO_BINARY_VERSION = "7.0.37";
// Short, so a deadlocked transaction is aborted well inside the test timeout.
const TRANSACTION_LIFETIME_SECONDS = 5;

let replSet: MongoMemoryReplSet | undefined;

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        binary: { version: MONGO_BINARY_VERSION },
        replSet: {
            count: 1,
            storageEngine: "wiredTiger",
            args: ["--setParameter", `transactionLifetimeLimitSeconds=${TRANSACTION_LIFETIME_SECONDS}`],
        },
    });
    process.env.MONGODB_URI = replSet.getUri("retry_scheduler_test");
    await mongoose.connect(process.env.MONGODB_URI);
});

after(async () => {
    await mongoose.disconnect();
    await replSet?.stop();
});

test("retry scan promotes a due task and enqueues its retry in one transaction", { timeout: 60_000 }, async () => {
    const [{ default: TaskModel }, { default: TaskActionModel }, { default: OutboxEventModel }, { runRetryScannerOnce }] =
        await Promise.all([
            import("@semantask/db/models/Task"),
            import("@semantask/db/models/TaskAction"),
            import("@semantask/db/models/OutboxEvent"),
            import("../services/retry-scheduler.js"),
        ]);
    await Promise.all([TaskModel.init(), TaskActionModel.init(), OutboxEventModel.init()]);

    const dueAt = new Date(Date.now() - 1_000);
    const task = await TaskModel.create({
        conversationId: new mongoose.Types.ObjectId(),
        organizationId: null,
        title: "Retry after a provider error",
        status: "partial",
        lifecycleState: "retry_scheduled",
        createdBy: new mongoose.Types.ObjectId(),
        source: "manual",
        confidence: 1,
        dedupeKey: `retry-replset-${Date.now()}`,
        retryCount: 1,
        maxRetries: 3,
        nextRetryAt: dueAt,
        lastRetryReason: "LLM_ERROR: provider unavailable",
        executionState: {
            kind: "retry_scheduled",
            retryCount: 1,
            maxRetries: 3,
            nextRetryAt: dueAt.toISOString(),
        },
    });
    const taskId = task._id.toString();

    const startedAt = Date.now();
    const promoted = await runRetryScannerOnce("retry-replset-test");
    const elapsedMs = Date.now() - startedAt;

    assert.equal(promoted, 1, "the due task should be promoted");
    assert.ok(
        elapsedMs < TRANSACTION_LIFETIME_SECONDS * 1_000,
        `the scan should not wait for the transaction to be aborted (took ${elapsedMs}ms)`,
    );

    const event = await OutboxEventModel.findOne({
        dedupeKey: `task.execution.requested:${taskId}:retry:1`,
    }).lean();
    assert.ok(event, "the retry's outbox event should be committed");
    assert.equal(event.topic, "task.execution.requested");
    assert.equal(event.status, "pending");

    const updated = await TaskModel.findById(task._id).lean();
    assert.equal(updated?.lifecycleState, "ready");
    assert.equal((updated?.executionState as { kind?: string } | null)?.kind, "queued");

    const queuedRows = await TaskActionModel.countDocuments({ taskId: task._id, executionState: "queued" });
    assert.equal(queuedRows, 1, "exactly one queued audit row");

    // A second scan finds nothing due and enqueues nothing more.
    assert.equal(await runRetryScannerOnce("retry-replset-test"), 0);
    assert.equal(await OutboxEventModel.countDocuments({ dedupeKey: { $regex: `^task.execution.requested:${taskId}:retry:` } }), 1);
});

test("an audit row left by an aborted scan does not block the retry", { timeout: 60_000 }, async () => {
    const [{ default: TaskModel }, { default: TaskActionModel }, { default: OutboxEventModel }, { runRetryScannerOnce }] =
        await Promise.all([
            import("@semantask/db/models/Task"),
            import("@semantask/db/models/TaskAction"),
            import("@semantask/db/models/OutboxEvent"),
            import("../services/retry-scheduler.js"),
        ]);

    const dueAt = new Date(Date.now() - 1_000);
    const task = await TaskModel.create({
        conversationId: new mongoose.Types.ObjectId(),
        organizationId: null,
        title: "Retry with an orphaned audit row",
        status: "partial",
        lifecycleState: "retry_scheduled",
        createdBy: new mongoose.Types.ObjectId(),
        source: "manual",
        confidence: 1,
        dedupeKey: `retry-replset-orphan-${Date.now()}`,
        retryCount: 2,
        maxRetries: 3,
        nextRetryAt: dueAt,
        executionState: {
            kind: "retry_scheduled",
            retryCount: 2,
            maxRetries: 3,
            nextRetryAt: dueAt.toISOString(),
        },
    });
    const taskId = task._id.toString();

    // Before the fix, an aborted scan still committed this row (it was written
    // outside the transaction) while the outbox event was rolled back.
    await TaskActionModel.create({
        taskId: task._id,
        conversationId: task.conversationId,
        actorType: "system",
        actorId: null,
        actionType: "none",
        toolName: "none",
        parameters: { retryCount: 2 },
        executionState: "queued",
        summary: "Autonomous retry #2 enqueued.",
        reason: "Scheduled retry",
        idempotencyKey: `task.execution.requested:${taskId}:retry:2:action`,
    });

    assert.equal(await runRetryScannerOnce("retry-replset-test"), 1);
    assert.ok(
        await OutboxEventModel.exists({ dedupeKey: `task.execution.requested:${taskId}:retry:2` }),
        "the retry's outbox event should be committed despite the existing audit row",
    );
    assert.equal(await TaskActionModel.countDocuments({ taskId: task._id, executionState: "queued" }), 1);
});
