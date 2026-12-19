import { describe, expect, it } from "@jest/globals";
import { deriveCoordinationStatus } from "@semantask/types";

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@semantask/db/models/TaskAction", () => ({
    __esModule: true,
    default: { find: jest.fn() },
}));

jest.mock("../conversation-label.service", () => ({
    resolveConversationLabels: jest.fn(),
}));

jest.mock("../user-ref.service", () => ({
    resolveUserRefs: jest.fn(),
    userRefOrFallback: jest.fn(),
}));

import { hasPendingApproval } from "../task-product.service";

type State = "requested" | "approval_pending" | "approved" | "rejected" | "queued" | "running"
    | "succeeded" | "failed" | "blocked" | "expired" | null;

const rows = (...states: State[]) => states.map((executionState) => ({ executionState }));

describe("hasPendingApproval", () => {
    it("is pending while a reviewer must act on a row", () => {
        expect(hasPendingApproval(rows("approval_pending"))).toBe(true);
        expect(hasPendingApproval(rows("succeeded", "approval_pending", null))).toBe(true);
    });

    it("does not count requested rows, which may never settle", () => {
        // A classification-path row, a row from older manual task creation,
        // or an explicit request from before the worker settled them.
        expect(hasPendingApproval(rows("requested"))).toBe(false);
        expect(hasPendingApproval(rows("requested", "requested", null))).toBe(false);
    });

    it("is not pending once every approval is decided", () => {
        expect(hasPendingApproval(rows())).toBe(false);
        expect(hasPendingApproval(rows("approved", "rejected", "expired", "blocked", "failed", "succeeded"))).toBe(false);
    });

    it("an orphaned requested row no longer holds the task in awaiting approval", () => {
        expect(deriveCoordinationStatus({
            status: "pending",
            boardStatus: "todo",
            lifecycleState: "ready",
            pendingApproval: hasPendingApproval(rows("requested")),
        })).toBe("OPEN");
    });
});
