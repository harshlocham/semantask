/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskRecord } from "@semantask/types";

const getTask = jest.fn();
const requestTaskExecutionApi = jest.fn();
const authenticatedFetch = jest.fn();
const answerTaskClarificationApi = jest.fn();
const getTaskExecutionAvailabilityApi = jest.fn();

class ApiHttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
        this.name = "ApiHttpError";
    }
}

jest.mock("@/lib/utils/api", () => ({
    ApiHttpError,
    getTask: (...args: unknown[]) => getTask(...args),
    requestTaskExecutionApi: (...args: unknown[]) => requestTaskExecutionApi(...args),
    authenticatedFetch: (...args: unknown[]) => authenticatedFetch(...args),
    answerTaskClarificationApi: (...args: unknown[]) => answerTaskClarificationApi(...args),
    getTaskExecutionAvailabilityApi: (...args: unknown[]) => getTaskExecutionAvailabilityApi(...args),
}));

import { WorkTaskDetailView } from "@/components/work/work-task-detail";

function buildTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
    return {
        _id: "task-1",
        conversationId: "conv-1",
        conversationLabel: "Hiring",
        parentTaskId: null,
        suggestionId: "sug-1",
        title: "Send welcome email to new hire",
        description: "Send a professional welcome email to the new hire by Friday.",
        status: "pending",
        boardStatus: "todo",
        lifecycleState: "waiting_for_approval",
        priority: "medium",
        assignees: ["user-1"],
        coordinationStatus: "AWAITING_APPROVAL",
        ownerRef: { id: "user-1", username: "Alex" },
        executionActions: [
            {
                _id: "action-1",
                taskId: "task-1",
                conversationId: "conv-1",
                actorType: "user",
                actorId: "user-1",
                actionType: "send_email",
                toolName: "send_email",
                messageId: "msg-1",
                parameters: {},
                executionState: "approval_pending",
                summary: "Proposed send email",
                error: null,
                patch: { before: null, after: null },
                reason: "Approval required",
                idempotencyKey: "idem-1",
                createdAt: "2026-08-26T10:00:00.000Z",
            },
        ],
        dueAt: "2026-08-28T00:00:00.000Z",
        createdBy: "user-1",
        source: "ai",
        sourceMessageIds: ["msg-1"],
        latestContextMessageId: "msg-1",
        confidence: 0.9,
        tags: [],
        dedupeKey: "d1",
        subTasks: [],
        dependencyIds: [],
        retryCount: 0,
        maxRetries: 2,
        progress: 0,
        checkpoints: [],
        executionHistory: { attempts: 0, failures: 0, results: [] },
        result: { success: false, confidence: 0, evidence: null },
        version: 1,
        closedAt: null,
        archivedAt: null,
        updatedBy: null,
        createdAt: "2026-08-26T10:00:00.000Z",
        updatedAt: "2026-08-26T10:00:00.000Z",
        ...overrides,
    };
}

describe("WorkTaskDetailView", () => {
    beforeEach(() => {
        getTask.mockReset();
        requestTaskExecutionApi.mockReset();
        authenticatedFetch.mockReset();
        answerTaskClarificationApi.mockReset();
        getTaskExecutionAvailabilityApi.mockReset();
        getTaskExecutionAvailabilityApi.mockResolvedValue({ executionMode: "require_approval", canRequest: true, workspace: "organization" });
    });

    it("renders owner, derived status, source, and timeline", async () => {
        getTask.mockResolvedValue(buildTask());
        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-detail")).toBeInTheDocument();
        expect(screen.getByTestId("work-task-status")).toHaveTextContent("Awaiting approval");
        expect(screen.getByTestId("work-task-owner")).toHaveTextContent("Alex");
        expect(screen.getByTestId("work-task-source")).toHaveAttribute("href", "/c/conv-1?msg=msg-1");
        expect(screen.getByTestId("work-task-timeline")).toHaveTextContent("Approval requested");
    });

    it("says a task made by hand was created manually and offers no source message", async () => {
        getTask.mockResolvedValue(
            buildTask({ suggestionId: null, sourceMessageIds: [], executionActions: [], coordinationStatus: "OPEN" })
        );
        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-timeline")).toHaveTextContent("Created manually");
        expect(screen.getByTestId("work-task-timeline")).not.toHaveTextContent("Suggestion created");
        expect(screen.queryByTestId("work-task-source")).toBeNull();
    });

    it("keeps the suggestion line for a task from a suggestion with no actions yet", async () => {
        getTask.mockResolvedValue(buildTask({ executionActions: [], coordinationStatus: "OPEN" }));
        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-timeline")).toHaveTextContent("Suggestion created → Accepted");
        expect(screen.getByTestId("work-task-source")).toHaveAttribute("href", "/c/conv-1?msg=msg-1");
    });

    it("retries a failed execution through the existing request API", async () => {
        getTask
            .mockResolvedValueOnce(
                buildTask({
                    coordinationStatus: "OPEN",
                    executionActions: [
                        {
                            _id: "action-1",
                            taskId: "task-1",
                            conversationId: "conv-1",
                            actorType: "agent",
                            actorId: null,
                            actionType: "send_email",
                            toolName: "send_email",
                            messageId: null,
                            parameters: {},
                            executionState: "failed",
                            summary: "Send failed",
                            error: "SMTP timeout",
                            patch: { before: null, after: null },
                            reason: "failed",
                            idempotencyKey: "idem-1",
                            createdAt: "2026-08-26T10:00:00.000Z",
                        },
                    ],
                })
            )
            .mockResolvedValue(buildTask());
        requestTaskExecutionApi.mockResolvedValue({ enqueued: true });

        render(<WorkTaskDetailView taskId="task-1" />);
        const retry = await screen.findByTestId("work-task-retry");
        await waitFor(() => expect(retry).toBeEnabled());
        fireEvent.click(retry);

        await waitFor(() => {
            expect(requestTaskExecutionApi).toHaveBeenCalledWith("task-1", {
                reason: "Retry failed execution.",
            });
        });
    });

    it("disables Retry and says why when the workspace is suggest_only", async () => {
        getTask.mockResolvedValue(
            buildTask({
                coordinationStatus: "OPEN",
                executionActions: [
                    {
                        _id: "action-1",
                        taskId: "task-1",
                        conversationId: "conv-1",
                        actorType: "agent",
                        actorId: null,
                        actionType: "send_email",
                        toolName: "send_email",
                        messageId: null,
                        parameters: {},
                        executionState: "failed",
                        summary: "Send failed",
                        error: "SMTP timeout",
                        patch: { before: null, after: null },
                        reason: "failed",
                        idempotencyKey: "idem-1",
                        createdAt: "2026-08-26T10:00:00.000Z",
                    },
                ],
            })
        );
        getTaskExecutionAvailabilityApi.mockResolvedValue({
            executionMode: "suggest_only",
            canRequest: false,
            workspace: "organization",
        });

        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-retry-blocked")).toHaveTextContent(
            "An organization admin can change the execution mode."
        );
        const retry = screen.getByTestId("work-task-retry");
        expect(retry).toBeDisabled();
        fireEvent.click(retry);
        expect(requestTaskExecutionApi).not.toHaveBeenCalled();
    });

    it("offers Allow AI tools on an open task that never ran, through the existing request API", async () => {
        // A task created by hand is coordination only: no execution rows.
        const manual = buildTask({
            suggestionId: null,
            source: "manual",
            status: "pending",
            lifecycleState: "ready",
            coordinationStatus: "OPEN",
            executionActions: [],
        });
        getTask.mockResolvedValueOnce(manual).mockResolvedValue(buildTask());
        requestTaskExecutionApi.mockResolvedValue({ enqueued: true });

        render(<WorkTaskDetailView taskId="task-1" />);
        const allow = await screen.findByTestId("work-task-allow-ai");
        expect(allow).toHaveTextContent("Allow AI tools");
        expect(screen.queryByTestId("work-task-retry")).not.toBeInTheDocument();
        await waitFor(() => expect(allow).toBeEnabled());
        fireEvent.click(allow);

        await waitFor(() => {
            expect(requestTaskExecutionApi).toHaveBeenCalledWith("task-1", {
                reason: "Requested from task detail.",
            });
        });
        expect(getTaskExecutionAvailabilityApi).toHaveBeenCalledWith("task-1");
    });

    it("disables Allow AI tools and says why when the workspace is suggest_only", async () => {
        getTask.mockResolvedValue(buildTask({
            status: "pending",
            lifecycleState: "ready",
            coordinationStatus: "OPEN",
            executionActions: [],
        }));
        getTaskExecutionAvailabilityApi.mockResolvedValue({
            executionMode: "suggest_only",
            canRequest: false,
            workspace: "organization",
        });

        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-allow-ai-blocked")).toHaveTextContent(
            "An organization admin can change the execution mode."
        );
        const allow = screen.getByTestId("work-task-allow-ai");
        expect(allow).toBeDisabled();
        fireEvent.click(allow);
        expect(requestTaskExecutionApi).not.toHaveBeenCalled();
    });

    it.each([
        ["awaiting approval", { coordinationStatus: "AWAITING_APPROVAL" as const }],
        ["completed", { coordinationStatus: "COMPLETED" as const, status: "completed" as const }],
        ["waiting on a clarification", { status: "waiting_for_input" as const }],
        ["cancel requested", { cancelRequestedAt: "2026-08-26T11:00:00.000Z" }],
    ])("does not offer Allow AI tools on a task that is %s", async (_label, overrides) => {
        getTask.mockResolvedValue(buildTask({
            status: "pending",
            lifecycleState: "ready",
            coordinationStatus: "OPEN",
            executionActions: [],
            ...overrides,
        }));

        render(<WorkTaskDetailView taskId="task-1" />);
        expect(await screen.findByTestId("work-task-detail")).toBeInTheDocument();
        expect(screen.queryByTestId("work-task-allow-ai")).not.toBeInTheDocument();
        expect(getTaskExecutionAvailabilityApi).not.toHaveBeenCalled();
    });

    it("does not offer Allow AI tools once the task has an execution row", async () => {
        const task = buildTask({ coordinationStatus: "OPEN", status: "pending", lifecycleState: "ready" });
        getTask.mockResolvedValue({
            ...task,
            executionActions: [{ ...task.executionActions![0], executionState: "succeeded" }],
        });

        render(<WorkTaskDetailView taskId="task-1" />);
        expect(await screen.findByTestId("work-task-detail")).toBeInTheDocument();
        expect(screen.queryByTestId("work-task-allow-ai")).not.toBeInTheDocument();
        expect(screen.queryByTestId("work-task-retry")).not.toBeInTheDocument();
    });

    it("shows the agent's question and sends the answer", async () => {
        const paused = buildTask({
            status: "waiting_for_input",
            lifecycleState: "paused",
            coordinationStatus: "OPEN",
            executionActions: [],
            clarification: {
                question: "Who should receive the email?",
                reply: null,
                stepId: null,
                askedAt: "2026-12-17T09:00:00.000Z",
                answeredAt: null,
                answeredBy: null,
            },
        });
        getTask.mockResolvedValueOnce(paused).mockResolvedValue(buildTask({ status: "executing", executionActions: [] }));
        answerTaskClarificationApi.mockResolvedValue({ enqueued: true });

        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-clarification-question")).toHaveTextContent(
            "Who should receive the email?"
        );
        const submit = screen.getByTestId("work-task-clarification-submit");
        expect(submit).toBeDisabled();

        fireEvent.change(screen.getByTestId("work-task-clarification-input"), {
            target: { value: "  ops@chatapp.dev " },
        });
        fireEvent.click(submit);

        await waitFor(() => {
            expect(answerTaskClarificationApi).toHaveBeenCalledWith("task-1", "ops@chatapp.dev");
        });
        await waitFor(() => {
            expect(screen.queryByTestId("work-task-clarification")).not.toBeInTheDocument();
        });
    });

    it("hides the answer form once a reply is stored", async () => {
        getTask.mockResolvedValue(
            buildTask({
                status: "waiting_for_input",
                executionActions: [],
                clarification: {
                    question: "Who should receive the email?",
                    reply: "ops@chatapp.dev",
                    stepId: null,
                    askedAt: "2026-12-17T09:00:00.000Z",
                    answeredAt: "2026-12-17T09:05:00.000Z",
                    answeredBy: "user-1",
                },
            })
        );

        render(<WorkTaskDetailView taskId="task-1" />);

        expect(await screen.findByTestId("work-task-detail")).toBeInTheDocument();
        expect(screen.queryByTestId("work-task-clarification")).not.toBeInTheDocument();
    });
});
