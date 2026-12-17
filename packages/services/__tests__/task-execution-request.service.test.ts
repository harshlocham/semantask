import { Types } from "mongoose";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined as never),
}));

const taskFindById = jest.fn<any>();
jest.mock("@semantask/db/models/Task", () => ({
    __esModule: true,
    default: { findById: (...args: unknown[]) => taskFindById(...args) },
}));

jest.mock("../authorization.service", () => ({
    assertCanDecideTaskExecutionApproval: jest.fn<any>().mockResolvedValue(undefined),
}));

jest.mock("../organization-policy.service", () => ({
    getOrganizationPolicy: jest.fn<any>().mockResolvedValue(null),
    getEffectiveExecutionMode: () => "suggest_only",
}));

const createTaskAction = jest.fn<any>();
const getInFlightExplicitRequestTaskAction = jest.fn<any>();
const countSettledExplicitRequestTaskActions = jest.fn<any>();
jest.mock("../repositories/task.repo", () => ({
    EXPLICIT_REQUEST_FLOW_VERSION: 2,
    buildTaskActionIdempotencyKey: (taskId: string, actionType: string, sourceId?: string | null) =>
        [taskId, actionType, sourceId ?? ""].join("::"),
    createTaskAction: (...args: unknown[]) => createTaskAction(...args),
    getInFlightExplicitRequestTaskAction: (...args: unknown[]) => getInFlightExplicitRequestTaskAction(...args),
    countSettledExplicitRequestTaskActions: (...args: unknown[]) => countSettledExplicitRequestTaskActions(...args),
}));

const enqueueTaskExecutionRequested = jest.fn<any>();
jest.mock("../task-execution-enqueue.service", () => ({
    enqueueTaskExecutionRequested: (...args: unknown[]) => enqueueTaskExecutionRequested(...args),
}));

import { requestTaskExecution } from "../task-execution-request.service";

const taskId = new Types.ObjectId().toString();
const actorUserId = new Types.ObjectId().toString();
const task = {
    _id: new Types.ObjectId(taskId),
    conversationId: new Types.ObjectId(),
    organizationId: null,
    title: "Email the launch notes",
    description: "",
    sourceMessageIds: [],
};

const exec = (value: unknown) => ({ exec: () => Promise.resolve(value) });

function actionRow(id = new Types.ObjectId()) {
    return { _id: id, executionState: "requested" };
}

beforeEach(() => {
    jest.clearAllMocks();
    taskFindById.mockReturnValue(exec(task));
    getInFlightExplicitRequestTaskAction.mockResolvedValue(null);
    countSettledExplicitRequestTaskActions.mockResolvedValue(0);
    enqueueTaskExecutionRequested.mockResolvedValue({ enqueued: true, blocked: false });
});

describe("requestTaskExecution", () => {
    it("ties the outbox event to its own request row so the worker can settle it", async () => {
        const row = actionRow();
        createTaskAction.mockResolvedValue(row);

        const result = await requestTaskExecution({ taskId, actorUserId });

        expect(result).toMatchObject({ enqueued: true, alreadyPending: false });
        const [created] = createTaskAction.mock.calls[0] as [any];
        expect(created.executionState).toBe("requested");
        expect(created.patch.after).toMatchObject({ explicitManagerRequest: true, explicitRequestFlowVersion: 2 });
        expect(created.idempotencyKey).toBe(`${taskId}::requested:none::explicit-gen-0`);

        const [enqueue] = enqueueTaskExecutionRequested.mock.calls[0] as [any];
        expect(enqueue.dedupeKey).toBe(`task.execution.requested:${taskId}:explicit:${row._id.toString()}`);
        expect(enqueue.payload.requestTaskActionId).toBe(row._id.toString());
        expect(enqueue.payload.explicitManagerRequest).toBe(true);
        expect(enqueue.payload.humanApprovedExecution).toBeUndefined();
    });

    it("lets the same manager request again once the previous request settled", async () => {
        countSettledExplicitRequestTaskActions.mockResolvedValue(1);
        const next = actionRow();
        createTaskAction.mockResolvedValue(next);

        const result = await requestTaskExecution({ taskId, actorUserId });

        expect(result.alreadyPending).toBe(false);
        const [created] = createTaskAction.mock.calls[0] as [any];
        expect(created.idempotencyKey).toBe(`${taskId}::requested:none::explicit-gen-1`);
        const [enqueue] = enqueueTaskExecutionRequested.mock.calls[0] as [any];
        expect(enqueue.dedupeKey).toBe(`task.execution.requested:${taskId}:explicit:${next._id.toString()}`);
    });

    it("returns the in-flight request instead of enqueueing another", async () => {
        const inFlight = { ...actionRow(), executionState: "approval_pending" };
        getInFlightExplicitRequestTaskAction.mockResolvedValue(inFlight);

        const result = await requestTaskExecution({ taskId, actorUserId });

        expect(result).toEqual({ taskAction: inFlight, enqueued: false, alreadyPending: true });
        expect(createTaskAction).not.toHaveBeenCalled();
        expect(enqueueTaskExecutionRequested).not.toHaveBeenCalled();
    });

    it("returns the winner when a concurrent request takes the same generation key", async () => {
        const winner = actionRow();
        getInFlightExplicitRequestTaskAction.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
        createTaskAction.mockRejectedValue(Object.assign(new Error("dup"), { code: 11000 }));

        const result = await requestTaskExecution({ taskId, actorUserId });

        expect(result).toEqual({ taskAction: winner, enqueued: false, alreadyPending: true });
        expect(enqueueTaskExecutionRequested).not.toHaveBeenCalled();
    });

    it("retries with the next generation when the colliding request already settled", async () => {
        // The winner took gen-0 and settled before the loser looked for it.
        countSettledExplicitRequestTaskActions.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
        const row = actionRow();
        createTaskAction
            .mockRejectedValueOnce(Object.assign(new Error("dup"), { code: 11000 }))
            .mockResolvedValueOnce(row);

        const result = await requestTaskExecution({ taskId, actorUserId });

        expect(result).toMatchObject({ taskAction: row, enqueued: true, alreadyPending: false });
        const keys = createTaskAction.mock.calls.map(([created]) => (created as any).idempotencyKey);
        expect(keys).toEqual([
            `${taskId}::requested:none::explicit-gen-0`,
            `${taskId}::requested:none::explicit-gen-1`,
        ]);
    });

    it("gives up after one retry rather than looping", async () => {
        createTaskAction.mockRejectedValue(Object.assign(new Error("dup"), { code: 11000 }));

        await expect(requestTaskExecution({ taskId, actorUserId })).rejects.toThrow("dup");
        expect(createTaskAction).toHaveBeenCalledTimes(2);
        expect(enqueueTaskExecutionRequested).not.toHaveBeenCalled();
    });
});
