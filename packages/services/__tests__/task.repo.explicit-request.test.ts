import { Types } from "mongoose";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined as never),
}));

const findOne = jest.fn<any>();
const countDocuments = jest.fn<any>();
const findOneAndUpdate = jest.fn<any>();
const updateOne = jest.fn<any>();
jest.mock("@semantask/db/models/TaskAction", () => ({
    __esModule: true,
    default: {
        findOne: (...args: unknown[]) => findOne(...args),
        countDocuments: (...args: unknown[]) => countDocuments(...args),
        findOneAndUpdate: (...args: unknown[]) => findOneAndUpdate(...args),
        updateOne: (...args: unknown[]) => updateOne(...args),
    },
}));

jest.mock("@semantask/db/models/Task", () => ({ __esModule: true, default: {} }));
jest.mock("@semantask/db/models/Message", () => ({ __esModule: true, default: {} }));
jest.mock("@semantask/db/models/Conversation", () => ({ Conversation: {} }));

import {
    EXPLICIT_REQUEST_FLOW_VERSION,
    getInFlightExplicitRequestTaskAction,
    countSettledExplicitRequestTaskActions,
    promoteExplicitRequestToApprovalPending,
    settleExplicitRequest,
} from "../repositories/task.repo";

const taskId = new Types.ObjectId().toString();
const taskActionId = new Types.ObjectId().toString();
const exec = (value: unknown) => ({ exec: () => Promise.resolve(value) });
const sorted = (value: unknown) => ({ sort: () => exec(value) });

beforeEach(() => {
    jest.clearAllMocks();
});

describe("explicit request rows", () => {
    it("counts a requested row as in flight only when the worker will settle it", async () => {
        findOne.mockReturnValue(sorted(null));

        await getInFlightExplicitRequestTaskAction(taskId);

        const [filter] = findOne.mock.calls[0] as [any];
        expect(filter["patch.after.explicitManagerRequest"]).toBe(true);
        expect(filter.$or).toEqual([
            { executionState: "approval_pending" },
            {
                executionState: "requested",
                "patch.after.explicitRequestFlowVersion": EXPLICIT_REQUEST_FLOW_VERSION,
            },
        ]);
    });

    it("derives a request generation by counting only settled request rows", async () => {
        countDocuments.mockReturnValue(exec(3));

        const generation = await countSettledExplicitRequestTaskActions(taskId);

        expect(generation).toBe(3);
        const [filter] = countDocuments.mock.calls[0] as [any];
        expect(filter.taskId.toString()).toBe(taskId);
        expect(filter["patch.after.explicitManagerRequest"]).toBe(true);
        // Only rows requestTaskExecution wrote. A clarification resume's
        // approval row is also explicit, but it can settle while a request is
        // in flight; counting it would hand a concurrent request a fresh key.
        expect(filter["patch.after.explicitRequestFlowVersion"]).toBe(EXPLICIT_REQUEST_FLOW_VERSION);
        // In-flight rows never count, so the count cannot move under a request.
        expect(filter.executionState).toEqual({ $nin: ["requested", "approval_pending"] });
    });

    it("promotes a requested row to approval_pending, keeping its explicit marker", async () => {
        const promoted = { _id: taskActionId, executionState: "approval_pending" };
        findOneAndUpdate.mockReturnValue(exec(promoted));

        const result = await promoteExplicitRequestToApprovalPending({
            taskActionId,
            taskId,
            policyDecision: { outcome: "blocked" },
            reason: "needs approval",
        });

        expect(result).toBe(promoted);
        const [filter, update] = findOneAndUpdate.mock.calls[0] as [any, any];
        expect(filter).toMatchObject({
            executionState: "requested",
            "patch.after.explicitManagerRequest": true,
        });
        expect(filter._id.toString()).toBe(taskActionId);
        expect(filter.taskId.toString()).toBe(taskId);
        expect(update.$set).toEqual({
            executionState: "approval_pending",
            reason: "needs approval",
            "patch.after.status": "approval_pending",
            "patch.after.policyDecision": { outcome: "blocked" },
        });
        expect(JSON.stringify(update)).not.toContain("explicitManagerRequest");
    });

    it("on redelivery returns the row already promoted instead of reporting none", async () => {
        const existing = { _id: taskActionId, executionState: "approval_pending" };
        findOneAndUpdate.mockReturnValue(exec(null));
        findOne.mockReturnValue(exec(existing));

        const result = await promoteExplicitRequestToApprovalPending({ taskActionId, taskId, policyDecision: null, reason: "r" });

        expect(result).toBe(existing);
        expect(findOne.mock.calls[0]?.[0]).not.toHaveProperty("executionState");
    });

    it("returns null for an id that is not an ObjectId", async () => {
        const result = await promoteExplicitRequestToApprovalPending({ taskActionId: "nope", taskId, policyDecision: null, reason: "r" });

        expect(result).toBeNull();
        expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it("settles only a row still in requested", async () => {
        updateOne.mockReturnValue(exec({ acknowledged: true }));

        await settleExplicitRequest({ taskActionId, taskId, executionState: "blocked", error: "Execution blocked by policy." });

        const [filter, update] = updateOne.mock.calls[0] as [any, any];
        expect(filter).toMatchObject({ executionState: "requested", "patch.after.explicitManagerRequest": true });
        expect(update.$set).toEqual({ executionState: "blocked", error: "Execution blocked by policy." });
    });
});
