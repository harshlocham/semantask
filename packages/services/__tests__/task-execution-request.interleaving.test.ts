/**
 * Regression test for the request-generation race, run through the real
 * requestTaskExecution and task.repo over an in-memory TaskAction store that
 * enforces the unique idempotencyKey and evaluates the repo's real filters.
 */
import { Types } from "mongoose";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Row = Record<string, any>;

const mockStore: { rows: Row[]; beforeCount: (() => Promise<void>) | null } = {
    rows: [],
    beforeCount: null,
};

function mockGet(row: Row, path: string): unknown {
    return path.split(".").reduce<any>((value, key) => (value == null ? undefined : value[key]), row);
}

function mockSame(a: unknown, b: unknown): boolean {
    if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
        return String(a) === String(b);
    }
    return a === b;
}

function mockMatches(row: Row, filter: Row): boolean {
    return Object.entries(filter).every(([key, condition]) => {
        if (key === "$or") return (condition as Row[]).some((sub) => mockMatches(row, sub));
        if (key === "$nor") return !(condition as Row[]).some((sub) => mockMatches(row, sub));
        const value = mockGet(row, key);
        if (condition && typeof condition === "object" && "$nin" in condition) {
            return !(condition.$nin as unknown[]).some((item) => mockSame(value, item));
        }
        return mockSame(value, condition);
    });
}

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined as never),
}));

jest.mock("@semantask/db/models/TaskAction", () => {
    class MockTaskAction {
        [key: string]: any;
        constructor(doc: Row) {
            Object.assign(this, doc, { _id: new Types.ObjectId(), createdAt: new Date() });
        }
        async save() {
            if (mockStore.rows.some((row) => row.idempotencyKey === this.idempotencyKey)) {
                throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
            }
            mockStore.rows.push(this);
            return this;
        }
        static findOne(filter: Row) {
            const found = () => mockStore.rows.filter((row) => mockMatches(row, filter)).at(-1) ?? null;
            return {
                sort: () => ({ exec: async () => found() }),
                exec: async () => found(),
            };
        }
        static countDocuments(filter: Row) {
            return {
                exec: async () => {
                    const hook = mockStore.beforeCount;
                    mockStore.beforeCount = null;
                    if (hook) await hook();
                    return mockStore.rows.filter((row) => mockMatches(row, filter)).length;
                },
            };
        }
    }
    return { __esModule: true, default: MockTaskAction };
});

const mockTask = {
    _id: new Types.ObjectId(),
    conversationId: new Types.ObjectId(),
    organizationId: null,
    title: "Email the launch notes",
    description: "",
    sourceMessageIds: [],
};

jest.mock("@semantask/db/models/Task", () => ({
    __esModule: true,
    default: { findById: () => ({ exec: async () => mockTask }) },
}));
jest.mock("@semantask/db/models/Message", () => ({ __esModule: true, default: {} }));
jest.mock("@semantask/db/models/Conversation", () => ({ Conversation: {} }));

jest.mock("../authorization.service", () => ({
    assertCanDecideTaskExecutionApproval: jest.fn<any>().mockResolvedValue(undefined),
}));

jest.mock("../organization-policy.service", () => ({
    getOrganizationPolicy: jest.fn<any>().mockResolvedValue(null),
    getEffectiveExecutionMode: () => "require_approval",
}));

const mockEnqueue = jest.fn<any>();
jest.mock("../task-execution-enqueue.service", () => ({
    enqueueTaskExecutionRequested: (...args: unknown[]) => mockEnqueue(...args),
}));

import { requestTaskExecution } from "../task-execution-request.service";
import TaskActionModel from "@semantask/db/models/TaskAction";

const taskId = mockTask._id.toString();
const managerA = new Types.ObjectId().toString();
const managerB = new Types.ObjectId().toString();

beforeEach(() => {
    mockStore.rows = [];
    mockStore.beforeCount = null;
    mockEnqueue.mockReset();
    mockEnqueue.mockResolvedValue({ enqueued: true, blocked: false });
});

describe("requestTaskExecution generation race", () => {
    it("keeps a concurrent request on A's generation when a clarification approval settles in between", async () => {
        let requestA: Awaited<ReturnType<typeof requestTaskExecution>> | null = null;

        // B has already passed its in-flight lookup (nothing in flight). Before
        // B counts settled requests, A is created and a clarification resume's
        // approval row is written and settled.
        mockStore.beforeCount = async () => {
            requestA = await requestTaskExecution({ taskId, actorUserId: managerA });
            const Model = TaskActionModel as unknown as new (doc: Row) => { save(): Promise<Row> };
            const clarificationRow = await new Model({
                taskId: mockTask._id,
                executionState: "approval_pending",
                patch: { before: null, after: { explicitManagerRequest: true, status: "approval_pending" } },
                idempotencyKey: `${taskId}:none:msg:approval_pending:resume-1`,
            }).save();
            clarificationRow.executionState = "approved";
        };

        const requestB = await requestTaskExecution({ taskId, actorUserId: managerB });

        expect(requestA).toMatchObject({ enqueued: true, alreadyPending: false });
        const rowA = requestA!.taskAction;
        expect(rowA.idempotencyKey).toBe(`${taskId}::requested:none::explicit-gen-0`);

        // B took A's generation, collided, and returned A without enqueueing.
        expect(requestB).toEqual({ taskAction: rowA, enqueued: false, alreadyPending: true });
        expect(mockEnqueue).toHaveBeenCalledTimes(1);
        const requestRows = mockStore.rows.filter((row) => row.patch?.after?.explicitRequestFlowVersion);
        expect(requestRows).toHaveLength(1);
    });

    it("gives the next request a fresh generation once A settles", async () => {
        const first = await requestTaskExecution({ taskId, actorUserId: managerA });
        first.taskAction.executionState = "blocked";

        const second = await requestTaskExecution({ taskId, actorUserId: managerB });

        expect(second).toMatchObject({ enqueued: true, alreadyPending: false });
        expect(second.taskAction.idempotencyKey).toBe(`${taskId}::requested:none::explicit-gen-1`);
        expect(mockEnqueue).toHaveBeenCalledTimes(2);
    });
});
