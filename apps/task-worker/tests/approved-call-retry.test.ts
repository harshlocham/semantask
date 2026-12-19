import "./test-env.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { z } from "zod";
import { AgentContext } from "../services/agent/context.js";
import { ToolExecutor } from "../services/agent/tool-executor.js";
import ToolRegistry, { type Tool } from "../services/tools/tool-registry.js";
import type { ApprovedToolCall } from "../services/approved-tool-call.js";

/**
 * A reviewer-approved single call that ran and failed may not run again under
 * the same approval: the failure may have been ambiguous, so another attempt
 * needs a fresh approval. Runs ToolExecutor's real idempotency guard against
 * a single-node replica set.
 */

const MONGO_BINARY_VERSION = "7.0.37";

let replSet: MongoMemoryReplSet | undefined;

async function models() {
    const [{ default: TaskActionModel }, { default: ExecutionAuditLogModel }] = await Promise.all([
        import("@semantask/db/models/TaskAction"),
        import("@semantask/db/models/ExecutionAuditLog"),
    ]);
    await Promise.all([TaskActionModel.init(), ExecutionAuditLogModel.init()]);
    return { TaskActionModel, ExecutionAuditLogModel };
}

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        binary: { version: MONGO_BINARY_VERSION },
        replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    process.env.MONGODB_URI = replSet.getUri("approved_call_retry_test");
    await mongoose.connect(process.env.MONGODB_URI);
});

beforeEach(async () => {
    // The audit log is append-only, so each test gets its own task instead.
    taskId = new mongoose.Types.ObjectId().toString();
    const { TaskActionModel } = await models();
    await TaskActionModel.deleteMany({});
});

after(async () => {
    await mongoose.disconnect();
    await replSet?.stop();
});

class FlakyTool implements Tool {
    readonly name = "send_email";
    readonly description = "Send email";
    readonly inputSchema = z.object({}).passthrough();
    calls = 0;
    constructor(private readonly outcomes: boolean[]) {}

    async execute() {
        const success = this.outcomes[this.calls] ?? true;
        this.calls += 1;
        return success
            ? { summary: "Email sent", adapterSuccess: true, evidence: { id: "e-1" } }
            : { summary: "Provider error", adapterSuccess: false, evidence: {}, error: "provider returned 502" };
    }
}

let taskId = new mongoose.Types.ObjectId().toString();
const conversationId = new mongoose.Types.ObjectId().toString();
const userId = new mongoose.Types.ObjectId().toString();
const parameters = { to: ["dana@northwind-labs.io"], subject: "Launch", body: "Notes attached" };
const approved: ApprovedToolCall = { taskActionId: "approval-1", toolName: "send_email", parameters };

function setup(outcomes: boolean[]) {
    const tool = new FlakyTool(outcomes);
    const registry = new ToolRegistry();
    registry.register(tool);
    const executor = new ToolExecutor(new AgentContext({
        toolRegistry: registry,
        taskModel: { findById: async () => null } as any,
        internalBaseUrl: "http://mock-internal",
    }));
    const stepId = `approved:${approved.taskActionId}`;
    const payload = {
        taskId,
        conversationId,
        messageId: null,
        toolName: "send_email",
        parameters,
        executionState: "approved",
        stepId,
        attempt: 1,
        idempotencyKey: executor.buildToolIdempotencyKey({ taskId, stepId, toolName: "send_email", params: parameters }),
    };
    // Recipients are known, so prompt-guard does not look up the conversation.
    const options = { userId, participantEmails: parameters.to, contactEmails: [] as string[] };
    return { tool, executor, payload, options };
}

test("an approved call that failed is not run again under the same approval", async () => {
    const { tool, executor, payload, options } = setup([false, true]);

    const first = await executor.execute(payload, { ...options, approvedToolCall: approved });
    assert.equal(first.adapterSuccess, false);
    assert.equal(tool.calls, 1);

    const redelivered = await executor.execute(payload, { ...options, approvedToolCall: approved });
    assert.equal(tool.calls, 1, "the adapter is not called a second time");
    assert.equal(redelivered.adapterSuccess, false);
    const evidence = redelivered.evidence as Record<string, unknown>;
    assert.equal(evidence.reason, "APPROVED_CALL_ALREADY_FAILED");
    assert.equal(evidence.approvedTaskActionId, "approval-1");
    assert.match(String(redelivered.error), /already ran and failed: provider returned 502\. Request approval again/);

    const { TaskActionModel, ExecutionAuditLogModel } = await models();
    const reservation = await TaskActionModel.findOne({ idempotencyKey: payload.idempotencyKey }).lean();
    assert.equal(reservation?.executionState, "failed", "the failed reservation is not reclaimed");
    const denial = await ExecutionAuditLogModel.findOne({ taskId, decision: "APPROVED_CALL_ALREADY_FAILED" }).lean();
    assert.ok(denial, "the blocked retry is audited");
    assert.equal(denial?.action, "denied");
});

test("both guard steps refuse a failed approved call", async () => {
    // Covers the race where the reservation turns failed after the early
    // lookup and before the claim.
    const { executor, payload } = setup([false]);
    const { TaskActionModel } = await models();
    await TaskActionModel.create({
        taskId,
        conversationId,
        actorType: "agent",
        actionType: "send_email",
        toolName: "send_email",
        parameters,
        executionState: "failed",
        summary: "Provider error",
        error: "provider returned 502",
        reason: "execution_idempotency_guard",
        idempotencyKey: payload.idempotencyKey,
    });

    const early = await (executor as any).lookupIdempotentToolExecution(payload, approved);
    assert.equal(early.proceed, false);
    assert.equal(early.cached.evidence.reason, "APPROVED_CALL_ALREADY_FAILED");

    const guard = await (executor as any).reserveIdempotentToolExecution(payload, userId, approved);
    assert.equal(guard.proceed, false);
    assert.equal(guard.cached.evidence.reason, "APPROVED_CALL_ALREADY_FAILED");
    const reservation = await TaskActionModel.findOne({ idempotencyKey: payload.idempotencyKey }).lean();
    assert.equal(reservation?.executionState, "failed");
});

test("an approved call that succeeded is replayed, not run again", async () => {
    const { tool, executor, payload, options } = setup([true, true]);

    await executor.execute(payload, { ...options, approvedToolCall: approved });
    const redelivered = await executor.execute(payload, { ...options, approvedToolCall: approved });

    assert.equal(tool.calls, 1);
    assert.equal(redelivered.adapterSuccess, true);
    assert.equal((redelivered.evidence as Record<string, unknown>).idempotentReplay, true);
});

test("a call outside an approval still retries after a failure", async () => {
    const { tool, executor, payload, options } = setup([false, true]);

    await executor.execute(payload, options);
    const retried = await executor.execute(payload, options);

    assert.equal(tool.calls, 2);
    assert.equal(retried.adapterSuccess, true);
});

test("a fresh approval of the same values gets its own key and may run", async () => {
    const { tool, executor, payload, options } = setup([false, true]);
    await executor.execute(payload, { ...options, approvedToolCall: approved });

    const reapproved: ApprovedToolCall = { ...approved, taskActionId: "approval-2" };
    const stepId = `approved:${reapproved.taskActionId}`;
    const fresh = await executor.execute({
        ...payload,
        stepId,
        idempotencyKey: executor.buildToolIdempotencyKey({ taskId, stepId, toolName: "send_email", params: parameters }),
    }, { ...options, approvedToolCall: reapproved });

    assert.equal(tool.calls, 2);
    assert.equal(fresh.adapterSuccess, true);
});
