import mongoose, { Types } from "mongoose";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined as never),
}));

const taskFindById = jest.fn<any>();
const taskFindOneAndUpdate = jest.fn<any>();
const taskUpdateOne = jest.fn<any>();
jest.mock("@semantask/db/models/Task", () => ({
    __esModule: true,
    default: {
        findById: (...args: unknown[]) => taskFindById(...args),
        findOneAndUpdate: (...args: unknown[]) => taskFindOneAndUpdate(...args),
        updateOne: (...args: unknown[]) => taskUpdateOne(...args),
    },
}));

const assertCanDecideTaskExecutionApproval = jest.fn<any>();
jest.mock("../authorization.service", () => ({
    assertCanDecideTaskExecutionApproval: (...args: unknown[]) => assertCanDecideTaskExecutionApproval(...args),
}));

jest.mock("../organization-policy.service", () => ({
    getOrganizationPolicy: jest.fn<any>().mockResolvedValue(null),
    getEffectiveExecutionMode: () => "suggest_only",
}));

jest.mock("../repositories/task.repo", () => ({
    buildTaskActionIdempotencyKey: jest.fn(),
    createTaskAction: jest.fn(),
    getInFlightExplicitRequestTaskAction: jest.fn(),
}));

const enqueueTaskExecutionRequested = jest.fn<any>();
jest.mock("../task-execution-enqueue.service", () => ({
    enqueueTaskExecutionRequested: (...args: unknown[]) => enqueueTaskExecutionRequested(...args),
}));

import { answerTaskClarification, TASK_CLARIFICATION_SOURCE } from "../task-execution-request.service";
import { ConflictError, ValidationError } from "../organization-errors";

const taskId = new Types.ObjectId();
const conversationId = new Types.ObjectId();
const messageId = new Types.ObjectId();
const actorUserId = new Types.ObjectId().toString();
const askedAt = new Date("2026-12-17T09:00:00.000Z");

function pausedTask(overrides: Record<string, unknown> = {}) {
    return {
        _id: taskId,
        conversationId,
        organizationId: null,
        title: "Email the launch notes",
        description: "Send to the team",
        status: "waiting_for_input",
        cancelRequestedAt: null,
        sourceMessageIds: [messageId],
        clarification: { question: "Who should receive the email?", reply: null, askedAt },
        ...overrides,
    };
}

const exec = (value: unknown) => ({ exec: () => Promise.resolve(value) });

let session: { withTransaction: jest.Mock<any>; endSession: jest.Mock<any> };

beforeEach(() => {
    jest.clearAllMocks();
    assertCanDecideTaskExecutionApproval.mockResolvedValue(undefined);
    enqueueTaskExecutionRequested.mockResolvedValue({ enqueued: true, blocked: false });
    taskFindById.mockReturnValue(exec(pausedTask()));
    taskFindOneAndUpdate.mockReturnValue(exec(pausedTask({
        clarification: { question: "Who should receive the email?", reply: "ops@chatapp.dev", askedAt },
    })));
    taskUpdateOne.mockReturnValue(exec({ acknowledged: true }));
    session = {
        withTransaction: jest.fn<any>(async (fn: () => Promise<unknown>) => fn()),
        endSession: jest.fn<any>().mockResolvedValue(undefined),
    };
    jest.spyOn(mongoose, "startSession").mockResolvedValue(session as never);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe("answerTaskClarification", () => {
    it("stores the reply and re-enqueues through the gated enqueue boundary in one transaction", async () => {
        const result = await answerTaskClarification({ taskId: taskId.toString(), actorUserId, reply: "  ops@chatapp.dev " });

        expect(result.enqueued).toBe(true);
        expect(session.withTransaction).toHaveBeenCalledTimes(1);

        const [filter, update, options] = taskFindOneAndUpdate.mock.calls[0] as [any, any, any];
        expect(filter).toMatchObject({
            _id: taskId,
            status: "waiting_for_input",
            "clarification.question": "Who should receive the email?",
            "clarification.reply": null,
            "clarification.askedAt": askedAt,
        });
        expect(update.$set["clarification.reply"]).toBe("ops@chatapp.dev");
        expect(update.$set["clarification.answeredBy"].toString()).toBe(actorUserId);
        expect(options.session).toBe(session);

        const [enqueue] = enqueueTaskExecutionRequested.mock.calls[0] as [any];
        expect(enqueue.session).toBe(session);
        expect(enqueue.executionMode).toBe("suggest_only");
        expect(enqueue.explicitManagerRequest).toBe(true);
        expect(enqueue.source).toBe(TASK_CLARIFICATION_SOURCE);
        expect(enqueue.dedupeKey).toMatch(new RegExp(`^task\\.execution\\.requested:${taskId}:clarification:[0-9a-f]{24}$`));
        expect(enqueue.payload).toMatchObject({
            taskId: taskId.toString(),
            triggerMessageId: messageId.toString(),
            requestedById: actorUserId,
            needsApproval: true,
            explicitManagerRequest: true,
            clarificationResumeId: enqueue.dedupeKey.split(":").at(-1),
        });
        // Answering is a manager request, never a pre-approved run.
        expect(enqueue.payload.humanApprovedExecution).toBeUndefined();
    });

    it("checks the same permission as requesting execution before writing", async () => {
        assertCanDecideTaskExecutionApproval.mockRejectedValue(new Error("Forbidden"));

        await expect(
            answerTaskClarification({ taskId: taskId.toString(), actorUserId, reply: "ops@chatapp.dev" })
        ).rejects.toThrow("Forbidden");
        expect(assertCanDecideTaskExecutionApproval).toHaveBeenCalledWith(
            actorUserId,
            { conversationId: conversationId.toString(), organizationId: null },
            undefined
        );
        expect(taskFindOneAndUpdate).not.toHaveBeenCalled();
        expect(enqueueTaskExecutionRequested).not.toHaveBeenCalled();
    });

    it.each([
        ["not paused for input", { status: "executing" }],
        ["already answered", { clarification: { question: "Who?", reply: "someone@chatapp.dev", askedAt } }],
        ["missing a question", { clarification: null }],
        ["cancelled", { cancelRequestedAt: new Date() }],
    ])("rejects a task that is %s", async (_label, overrides) => {
        taskFindById.mockReturnValue(exec(pausedTask(overrides)));

        await expect(
            answerTaskClarification({ taskId: taskId.toString(), actorUserId, reply: "ops@chatapp.dev" })
        ).rejects.toBeInstanceOf(ConflictError);
        expect(enqueueTaskExecutionRequested).not.toHaveBeenCalled();
    });

    it("rejects when a newer question replaced the one being answered", async () => {
        taskFindOneAndUpdate.mockReturnValue(exec(null));

        await expect(
            answerTaskClarification({ taskId: taskId.toString(), actorUserId, reply: "ops@chatapp.dev" })
        ).rejects.toBeInstanceOf(ConflictError);
        expect(enqueueTaskExecutionRequested).not.toHaveBeenCalled();
    });

    it.each([
        ["empty", "   "],
        ["too long", "x".repeat(2001)],
    ])("rejects an %s reply", async (_label, reply) => {
        await expect(
            answerTaskClarification({ taskId: taskId.toString(), actorUserId, reply })
        ).rejects.toBeInstanceOf(ValidationError);
        expect(taskFindById).not.toHaveBeenCalled();
    });

    it("without transactions, undoes the stored reply when enqueue fails", async () => {
        session.withTransaction.mockRejectedValue(new Error("Transaction numbers are only allowed on a replica set member"));
        enqueueTaskExecutionRequested.mockRejectedValue(new Error("outbox unavailable"));

        await expect(
            answerTaskClarification({ taskId: taskId.toString(), actorUserId, reply: "ops@chatapp.dev" })
        ).rejects.toThrow("outbox unavailable");

        expect(taskFindOneAndUpdate).toHaveBeenCalledTimes(1);
        const [filter, update] = taskUpdateOne.mock.calls[0] as [any, any];
        expect(filter).toMatchObject({ _id: taskId, "clarification.reply": "ops@chatapp.dev", "clarification.resumedAt": null });
        expect(update.$set["clarification.reply"]).toBeNull();
        expect(session.endSession).toHaveBeenCalled();
    });
});
