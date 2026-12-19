import "./test-env.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { z } from "zod";
import { AgentContext } from "../services/agent/context.js";
import { ToolExecutor, isVerifiedReplay } from "../services/agent/tool-executor.js";
import ToolRegistry, { type Tool } from "../services/tools/tool-registry.js";

/**
 * A redelivered event replays a side effect that already ran. The replay has no
 * provider response, so it counts as verified only when the earlier run's
 * verification passed and was recorded on the idempotency row. Runs
 * ToolExecutor against a single-node replica set.
 */

const MONGO_BINARY_VERSION = "7.0.37";

let replSet: MongoMemoryReplSet | undefined;

async function taskActions() {
    const { default: TaskActionModel } = await import("@semantask/db/models/TaskAction");
    await TaskActionModel.init();
    return TaskActionModel;
}

before(async () => {
    replSet = await MongoMemoryReplSet.create({
        binary: { version: MONGO_BINARY_VERSION },
        replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    process.env.MONGODB_URI = replSet.getUri("verified_replay_test");
    await mongoose.connect(process.env.MONGODB_URI);
});

let taskId = new mongoose.Types.ObjectId().toString();

beforeEach(async () => {
    taskId = new mongoose.Types.ObjectId().toString();
    await (await taskActions()).deleteMany({});
});

after(async () => {
    await mongoose.disconnect();
    await replSet?.stop();
});

class CountingTool implements Tool {
    readonly name = "send_email";
    readonly description = "Send email";
    readonly inputSchema = z.object({}).passthrough();
    calls = 0;

    async execute() {
        this.calls += 1;
        return { summary: "Email sent", adapterSuccess: true, evidence: { id: "e-1" } };
    }
}

const conversationId = new mongoose.Types.ObjectId().toString();
const userId = new mongoose.Types.ObjectId().toString();
const parameters = { to: ["dana@northwind-labs.io"], subject: "Launch", body: "Notes attached" };

function setup(validatorPasses: boolean) {
    const tool = new CountingTool();
    const registry = new ToolRegistry();
    registry.register(tool);
    const validated: unknown[] = [];
    const executor = new ToolExecutor(new AgentContext({
        toolRegistry: registry,
        taskModel: { findById: async () => null } as any,
        internalBaseUrl: "http://mock-internal",
        taskSuccessRegistry: {
            validate: (_toolName: string, _task: unknown, result: unknown) => {
                validated.push(result);
                return {
                    validator: "test",
                    passed: validatorPasses,
                    checks: [{ name: "provider_id", passed: validatorPasses }],
                    evaluatedAt: new Date().toISOString(),
                };
            },
        } as any,
    }));
    const payload = {
        taskId,
        conversationId,
        messageId: null,
        toolName: "send_email",
        parameters,
        executionState: "approved",
        stepId: "step-1",
        attempt: 1,
        idempotencyKey: executor.buildToolIdempotencyKey({ taskId, stepId: "step-1", toolName: "send_email", params: parameters }),
    };
    const options = { userId, participantEmails: parameters.to, contactEmails: [] as string[] };
    const context = (result: unknown) => ({
        task: { _id: { toString: () => taskId } },
        action: payload,
        retryCount: 0,
        maxRetries: 0,
        attemptPayload: payload,
        observed: result,
        verification: null,
    }) as any;
    return { tool, executor, payload, options, context, validated };
}

test("a replay of a verified side effect counts as verified without repeating it", async () => {
    const { tool, executor, payload, options, context, validated } = setup(true);

    const first = await executor.execute(payload, options);
    const firstVerification = await executor.verify(first, context(first));
    assert.equal(firstVerification.success, true);

    const row = await (await taskActions()).findOne({ idempotencyKey: payload.idempotencyKey }).lean();
    assert.equal((row?.patch?.after as Record<string, unknown>)?.verified, true, "the passing verification is recorded");

    const replay = await executor.execute(payload, options);
    assert.equal(tool.calls, 1, "the side effect is not repeated");
    assert.equal(isVerifiedReplay(replay), true);

    validated.length = 0;
    const replayVerification = await executor.verify(replay, context(replay));
    assert.equal(replayVerification.success, true);
    assert.equal(replayVerification.validationLog?.validator, "idempotent_replay");
    assert.equal(validated.length, 0, "the replay is not re-validated against a response it does not have");
});

test("a replay of a side effect that failed verification still fails verification", async () => {
    // A same-run retry after a failed verification reuses the key. It must not
    // turn that failure into a pass.
    const { tool, executor, payload, options, context } = setup(false);

    const first = await executor.execute(payload, options);
    assert.equal((await executor.verify(first, context(first))).success, false);

    const row = await (await taskActions()).findOne({ idempotencyKey: payload.idempotencyKey }).lean();
    assert.notEqual((row?.patch?.after as Record<string, unknown>)?.verified, true);

    const replay = await executor.execute(payload, options);
    assert.equal(tool.calls, 1);
    assert.equal(isVerifiedReplay(replay), false);
    assert.equal((await executor.verify(replay, context(replay))).success, false);
});

test("isVerifiedReplay needs adapter success, a replay, and the verified mark", () => {
    const evidence = { toolName: "send_email", idempotentReplay: true, verified: true };
    assert.equal(isVerifiedReplay({ summary: "", adapterSuccess: true, evidence }), true);
    assert.equal(isVerifiedReplay({ summary: "", adapterSuccess: false, evidence }), false);
    assert.equal(isVerifiedReplay({ summary: "", adapterSuccess: true, evidence: { ...evidence, verified: false } }), false);
    assert.equal(isVerifiedReplay({ summary: "", adapterSuccess: true, evidence: { ...evidence, idempotentReplay: false } }), false);
    assert.equal(isVerifiedReplay({ summary: "", adapterSuccess: true, evidence: null }), false);
});
