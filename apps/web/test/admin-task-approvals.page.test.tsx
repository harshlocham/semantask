/**
 * @jest-environment jsdom
 */
// Smoke: admin approval UI remains functional and still uses task-approvals helpers.
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const getTaskApprovals = jest.fn();
const decideTaskApproval = jest.fn();

jest.mock("@/lib/utils/api", () => ({
    getTaskApprovals: (...args: unknown[]) => getTaskApprovals(...args),
    decideTaskApproval: (...args: unknown[]) => decideTaskApproval(...args),
}));

import AdminTaskApprovalsPage from "../app/admin/task-approvals/page";

describe("AdminTaskApprovalsPage", () => {
    beforeEach(() => {
        getTaskApprovals.mockReset();
        decideTaskApproval.mockReset();
        getTaskApprovals.mockResolvedValue({ approvals: [] });
    });

    it("loads the admin approval queue via getTaskApprovals", async () => {
        render(<AdminTaskApprovalsPage />);

        await waitFor(() => {
            expect(getTaskApprovals).toHaveBeenCalled();
        });
        expect(screen.getByText("Approval queue")).toBeInTheDocument();
        expect(screen.getByText(/No pending approvals/i)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: /Back to admin dashboard/i })).toHaveAttribute(
            "href",
            "/admin"
        );
    });

    it("refetches only for an empty or complete conversation id", async () => {
        render(<AdminTaskApprovalsPage />);
        await waitFor(() => expect(getTaskApprovals).toHaveBeenCalledTimes(1));

        const input = screen.getByPlaceholderText("Filter by conversation");
        fireEvent.change(input, { target: { value: "507f" } });
        fireEvent.change(input, { target: { value: "507f1f77bcf86cd79943901" } });
        expect(screen.getByTestId("admin-approvals-conversation-hint")).toBeInTheDocument();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(getTaskApprovals).toHaveBeenCalledTimes(1);

        fireEvent.change(input, { target: { value: "507f1f77bcf86cd799439014" } });
        await waitFor(() => expect(getTaskApprovals).toHaveBeenCalledTimes(2));
        expect(getTaskApprovals).toHaveBeenLastCalledWith({ conversationId: "507f1f77bcf86cd799439014" });
    });

    it("ignores a slow response for a filter that has since changed", async () => {
        const FIRST = "507f1f77bcf86cd799439014";
        const SECOND = "507f1f77bcf86cd799439024";
        const approval = (id: string, conversationId: string) => ({
            _id: id,
            taskId: `task-${id}`,
            taskTitle: null,
            conversationId,
            conversationLabel: null,
            actorType: "agent",
            actorId: null,
            actionType: "tool_call",
            toolName: "send_email",
            messageId: null,
            parameters: {},
            executionState: "approval_pending",
            summary: null,
            error: null,
            agentRun: false,
            policyReasons: null,
            reason: "Approval required",
            createdAt: "2026-08-08T10:00:00.000Z",
        });
        let resolveFirst: (value: unknown) => void = () => undefined;
        getTaskApprovals.mockImplementation((options: unknown) => {
            const conversationId = (options as { conversationId?: string }).conversationId;
            if (conversationId === FIRST) {
                return new Promise((resolve) => {
                    resolveFirst = resolve;
                });
            }
            if (conversationId === SECOND) {
                return Promise.resolve({ approvals: [approval("a2", SECOND)] });
            }
            return Promise.resolve({ approvals: [] });
        });

        render(<AdminTaskApprovalsPage />);
        await waitFor(() => expect(getTaskApprovals).toHaveBeenCalledTimes(1));

        const input = screen.getByPlaceholderText("Filter by conversation");
        fireEvent.change(input, { target: { value: FIRST } });
        await waitFor(() => expect(getTaskApprovals).toHaveBeenCalledTimes(2));
        fireEvent.change(input, { target: { value: SECOND } });
        expect(await screen.findByText(`Conversation: ${SECOND}`)).toBeInTheDocument();

        await act(async () => {
            resolveFirst({ approvals: [approval("a1", FIRST)] });
            await new Promise((resolve) => setTimeout(resolve, 20));
        });

        expect(screen.getByText(`Conversation: ${SECOND}`)).toBeInTheDocument();
        expect(screen.queryByText(`Conversation: ${FIRST}`)).not.toBeInTheDocument();
        expect(screen.getByText("Pending Requests (1)")).toBeInTheDocument();
    });

    it("reloads with the current filter when a decision finishes after the filter changed", async () => {
        const FIRST = "507f1f77bcf86cd799439014";
        const SECOND = "507f1f77bcf86cd799439024";
        const approval = (id: string, conversationId: string) => ({
            _id: id,
            taskId: `task-${id}`,
            taskTitle: null,
            conversationId,
            conversationLabel: null,
            actorType: "agent",
            actorId: null,
            actionType: "tool_call",
            toolName: "send_email",
            messageId: null,
            parameters: {},
            executionState: "approval_pending",
            summary: null,
            error: null,
            agentRun: false,
            policyReasons: null,
            reason: "Approval required",
            createdAt: "2026-08-08T10:00:00.000Z",
        });
        getTaskApprovals.mockImplementation((options: unknown) => {
            const conversationId = (options as { conversationId?: string }).conversationId;
            if (conversationId === FIRST) {
                return Promise.resolve({ approvals: [approval("a1", FIRST)] });
            }
            if (conversationId === SECOND) {
                return Promise.resolve({ approvals: [approval("a2", SECOND)] });
            }
            return Promise.resolve({ approvals: [] });
        });
        let finishDecision: (value: unknown) => void = () => undefined;
        decideTaskApproval.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finishDecision = resolve;
                })
        );

        render(<AdminTaskApprovalsPage />);
        const input = screen.getByPlaceholderText("Filter by conversation");
        fireEvent.change(input, { target: { value: FIRST } });
        expect(await screen.findByText(`Conversation: ${FIRST}`)).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Approve" }));
        await waitFor(() => expect(decideTaskApproval).toHaveBeenCalledTimes(1));

        fireEvent.change(input, { target: { value: SECOND } });
        expect(await screen.findByText(`Conversation: ${SECOND}`)).toBeInTheDocument();

        await act(async () => {
            finishDecision({});
            await new Promise((resolve) => setTimeout(resolve, 20));
        });

        expect(getTaskApprovals).toHaveBeenLastCalledWith({ conversationId: SECOND });
        expect(screen.getByText(`Conversation: ${SECOND}`)).toBeInTheDocument();
        expect(screen.queryByText(`Conversation: ${FIRST}`)).not.toBeInTheDocument();
    });
});
