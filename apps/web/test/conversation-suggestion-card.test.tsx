/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WorkSuggestionRecord } from "@semantask/types";

const acceptWorkSuggestionApi = jest.fn();
const dismissWorkSuggestionApi = jest.fn();
const requestTaskExecutionApi = jest.fn();
const getTaskExecutionAvailabilityApi = jest.fn();
const applySuggestion = jest.fn();
const push = jest.fn();

jest.mock("next/navigation", () => ({
    useRouter: () => ({ push }),
}));

jest.mock("@/lib/utils/api", () => ({
    acceptWorkSuggestionApi: (...args: unknown[]) => acceptWorkSuggestionApi(...args),
    dismissWorkSuggestionApi: (...args: unknown[]) => dismissWorkSuggestionApi(...args),
    requestTaskExecutionApi: (...args: unknown[]) => requestTaskExecutionApi(...args),
    getTaskExecutionAvailabilityApi: (...args: unknown[]) => getTaskExecutionAvailabilityApi(...args),
}));

jest.mock("@/store/work-suggestion-store", () => {
    const store = (selector: (state: { applySuggestion: typeof applySuggestion }) => unknown) =>
        selector({ applySuggestion });
    return { __esModule: true, default: store };
});

const alice = { _id: "user-1", username: "Alice" };
const bob = { _id: "user-2", username: "Bob" };

jest.mock("@/store/chat-store", () => ({
    __esModule: true,
    default: (selector: (state: unknown) => unknown) =>
        selector({ selectedConversation: { participants: [alice, bob] } }),
}));

jest.mock("@/context/UserContext", () => ({
    useUser: () => ({ user: bob }),
}));

import { ConversationSuggestionCard } from "@/components/chat/conversation-suggestion-card";
import useTaskStore from "@/store/task-store";
import { startNewAccountGeneration } from "@/store/account-generation";

function buildSuggestion(overrides: Partial<WorkSuggestionRecord> = {}): WorkSuggestionRecord {
    return {
        _id: "sug-1",
        messageId: "msg-1",
        conversationId: "conv-1",
        organizationId: null,
        intentId: null,
        status: "proposed",
        title: "Send the Q3 update",
        summary: "Email the team the Q3 numbers",
        requestedOutcome: "Email the team the Q3 numbers",
        confidence: 0.82,
        suggestedTool: "send_email",
        candidates: {
            assigneeCandidates: ["user-1"],
            dueAtCandidate: "2026-09-30T00:00:00.000Z",
            priorityCandidate: "high",
        },
        dismissReason: null,
        convertedTaskId: null,
        extractorVersion: "v1",
        createdAt: "2026-09-23T10:00:00.000Z",
        updatedAt: "2026-09-23T10:00:00.000Z",
        ...overrides,
    };
}

function buildTask(overrides: Record<string, unknown> = {}) {
    return {
        _id: "task-1",
        conversationId: "conv-1",
        title: "Send the Q3 update",
        assignees: ["user-1"],
        dueAt: "2026-09-30T00:00:00.000Z",
        priority: "high",
        createdBy: "user-2",
        version: 1,
        ...overrides,
    };
}

describe("ConversationSuggestionCard", () => {
    beforeEach(() => {
        acceptWorkSuggestionApi.mockReset();
        dismissWorkSuggestionApi.mockReset();
        requestTaskExecutionApi.mockReset();
        getTaskExecutionAvailabilityApi.mockReset();
        getTaskExecutionAvailabilityApi.mockResolvedValue({ executionMode: "require_approval", canRequest: true, workspace: "organization" });
        applySuggestion.mockReset();
        push.mockReset();
        useTaskStore.setState({ tasksById: {}, tasksByConversation: {} });
    });

    it("shows suggestion fields and creates the task only after the review step", async () => {
        const converted = buildSuggestion({
            status: "converted",
            convertedTaskId: "task-1",
        });
        acceptWorkSuggestionApi.mockResolvedValue({
            suggestion: converted,
            task: buildTask(),
        });

        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);

        expect(screen.getByTestId("conversation-suggestion-note")).toHaveTextContent(
            "This is a suggestion, not a task yet."
        );
        expect(screen.getByTestId("conversation-suggestion-outcome")).toHaveTextContent(
            "Email the team the Q3 numbers"
        );
        expect(screen.getByText("Alice")).toBeInTheDocument();
        expect(screen.getByText("high")).toBeInTheDocument();
        expect(screen.getByText("82%")).toBeInTheDocument();
        expect(screen.queryByTestId("conversation-suggestion-tools")).toBeNull();

        const review = screen.getByRole("button", { name: "Review" });
        fireEvent.click(review);
        expect(acceptWorkSuggestionApi).not.toHaveBeenCalled();

        // Pre-filled with the AI's guesses.
        expect(screen.getByLabelText("Title")).toHaveValue("Send the Q3 update");
        expect(screen.getByLabelText("Title")).toHaveFocus();
        expect(screen.getByLabelText("Owner")).toHaveValue("user-1");
        expect(screen.getByRole("option", { name: "Bob (me)" })).toBeInTheDocument();
        expect(screen.getByLabelText("Priority")).toHaveValue("high");
        // The same day in every time zone.
        expect(screen.getByLabelText("Due date")).toHaveValue("2026-09-30");

        fireEvent.click(screen.getByRole("button", { name: "Create task" }));

        // An untouched title and date are left to the server, which has the originals.
        await waitFor(() => {
            expect(acceptWorkSuggestionApi).toHaveBeenCalledWith("sug-1", {
                assignees: ["user-1"],
                priority: "high",
            });
        });
        expect(acceptWorkSuggestionApi).toHaveBeenCalledTimes(1);
        expect(requestTaskExecutionApi).not.toHaveBeenCalled();
        expect(applySuggestion).toHaveBeenCalledWith("conv-1", converted);
        expect(screen.queryByTestId("conversation-suggestion-error")).toBeNull();
        expect(useTaskStore.getState().tasksById["task-1"]).toMatchObject({ version: 1 });
    });

    it("sends the corrected fields, and the due date as a calendar day", async () => {
        acceptWorkSuggestionApi.mockResolvedValue({
            suggestion: buildSuggestion({ status: "converted", convertedTaskId: "task-1" }),
            task: buildTask({
                title: "Send the Q4 update",
                assignees: ["user-2"],
                dueAt: "2026-12-31T00:00:00.000Z",
                priority: "low",
            }),
        });
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        fireEvent.click(screen.getByRole("button", { name: "Review" }));

        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "  Send the Q4 update " } });
        fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "user-2" } });
        fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2026-12-31" } });
        fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "low" } });
        fireEvent.submit(screen.getByTestId("conversation-suggestion-review"));

        await waitFor(() => {
            expect(acceptWorkSuggestionApi).toHaveBeenCalledWith("sug-1", {
                title: "Send the Q4 update",
                assignees: ["user-2"],
                dueAt: "2026-12-31T00:00:00.000Z",
                priority: "low",
            });
        });
        await waitFor(() => expect(applySuggestion).toHaveBeenCalled());
        expect(screen.queryByTestId("conversation-suggestion-error")).toBeNull();
    });

    it("says so when an existing task was reused and the choices were not applied", async () => {
        acceptWorkSuggestionApi.mockResolvedValue({
            suggestion: buildSuggestion({ status: "converted", convertedTaskId: "task-1" }),
            task: buildTask(),
        });
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        fireEvent.click(screen.getByRole("button", { name: "Review" }));
        fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Send the Q4 update" } });
        fireEvent.click(screen.getByRole("button", { name: "Create task" }));

        expect(await screen.findByTestId("conversation-suggestion-error")).toHaveTextContent(
            "This suggestion already had a task, so your changes were not applied."
        );
        expect(applySuggestion).toHaveBeenCalled();
    });

    it("drops the accept response when the account changed meanwhile", async () => {
        acceptWorkSuggestionApi.mockImplementation(async () => {
            startNewAccountGeneration();
            return { suggestion: buildSuggestion({ status: "converted" }), task: buildTask() };
        });
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        fireEvent.click(screen.getByRole("button", { name: "Review" }));
        fireEvent.click(screen.getByRole("button", { name: "Create task" }));

        await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toBeEnabled());
        expect(acceptWorkSuggestionApi).toHaveBeenCalledTimes(1);
        expect(applySuggestion).not.toHaveBeenCalled();
        expect(useTaskStore.getState().tasksById).toEqual({});
    });

    it("keeps a newer task that arrived before the accept response", async () => {
        useTaskStore.setState({ tasksById: { "task-1": buildTask({ version: 2, title: "Renamed" }) as never } });
        acceptWorkSuggestionApi.mockResolvedValue({
            suggestion: buildSuggestion({ status: "converted", convertedTaskId: "task-1" }),
            task: buildTask(),
        });
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        fireEvent.click(screen.getByRole("button", { name: "Review" }));
        fireEvent.click(screen.getByRole("button", { name: "Create task" }));

        await waitFor(() => expect(applySuggestion).toHaveBeenCalled());
        expect(useTaskStore.getState().tasksById["task-1"]).toMatchObject({ version: 2, title: "Renamed" });
    });

    it("sends an explicit empty owner and due date when they are cleared", async () => {
        acceptWorkSuggestionApi.mockRejectedValue(new Error("Conversation is archived"));
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        fireEvent.click(screen.getByRole("button", { name: "Review" }));

        fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "" } });
        fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "" } });
        fireEvent.click(screen.getByRole("button", { name: "Create task" }));

        await waitFor(() => {
            expect(acceptWorkSuggestionApi).toHaveBeenCalledWith("sug-1", {
                assignees: [],
                dueAt: null,
                priority: "high",
            });
        });
        // A failure keeps the form and what was entered.
        expect(await screen.findByTestId("conversation-suggestion-error")).toHaveTextContent("Conversation is archived");
        expect(screen.getByLabelText("Owner")).toHaveValue("");
        expect(applySuggestion).not.toHaveBeenCalled();
    });

    it("blocks a title that is too short, and Cancel creates nothing", async () => {
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        fireEvent.click(screen.getByRole("button", { name: "Review" }));

        fireEvent.change(screen.getByLabelText("Title"), { target: { value: " a " } });
        expect(screen.getByRole("button", { name: "Create task" })).toBeDisabled();
        expect(screen.getByText("Use at least 3 characters.")).toBeInTheDocument();
        fireEvent.submit(screen.getByTestId("conversation-suggestion-review"));

        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByTestId("conversation-suggestion-review")).toBeNull();
        await waitFor(() => expect(screen.getByRole("button", { name: "Review" })).toHaveFocus());
        expect(acceptWorkSuggestionApi).not.toHaveBeenCalled();
    });

    it("keeps a suggested owner who is not in the participant list", () => {
        render(
            <ConversationSuggestionCard
                suggestion={buildSuggestion({
                    candidates: { assigneeCandidates: ["user-9"], dueAtCandidate: null, priorityCandidate: "" },
                })}
            />
        );
        fireEvent.click(screen.getByRole("button", { name: "Review" }));
        expect(screen.getByLabelText("Owner")).toHaveDisplayValue("Suggested person");
        expect(screen.getByLabelText("Priority")).toHaveValue("medium");
    });

    it("shows the task's title once converted, but not a placeholder's", () => {
        const converted = buildSuggestion({ status: "converted", convertedTaskId: "task-1" });
        const task = { _id: "task-1", conversationId: "conv-1", title: "Task", createdBy: "" };
        useTaskStore.setState({ tasksById: { "task-1": task as never } });
        const { rerender } = render(<ConversationSuggestionCard suggestion={converted} />);
        expect(screen.getByText("Send the Q3 update")).toBeInTheDocument();

        useTaskStore.setState({
            tasksById: { "task-1": { ...task, title: "Send the Q4 update", createdBy: "user-2" } as never },
        });
        rerender(<ConversationSuggestionCard suggestion={converted} />);
        expect(screen.getByText("Send the Q4 update")).toBeInTheDocument();
        expect(screen.queryByText("Send the Q3 update")).toBeNull();
    });

    it("requires a reason before dismiss", async () => {
        dismissWorkSuggestionApi.mockResolvedValue(buildSuggestion({ status: "dismissed" }));
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);

        fireEvent.click(screen.getByTestId("conversation-suggestion-dismiss"));
        const reason = screen.getByTestId("conversation-suggestion-dismiss-reason");
        expect(screen.getByTestId("conversation-suggestion-dismiss")).toBeDisabled();

        fireEvent.change(reason, { target: { value: "Already handled" } });
        fireEvent.click(screen.getByTestId("conversation-suggestion-dismiss"));

        await waitFor(() => {
            expect(dismissWorkSuggestionApi).toHaveBeenCalledWith("sug-1", "Already handled");
        });
        expect(requestTaskExecutionApi).not.toHaveBeenCalled();
    });

    it("links a converted suggestion to the task and keeps tool review separate", async () => {
        requestTaskExecutionApi.mockResolvedValue({
            taskAction: { _id: "approval-1" },
            enqueued: false,
            alreadyPending: false,
        });

        render(
            <ConversationSuggestionCard
                suggestion={buildSuggestion({
                    status: "converted",
                    convertedTaskId: "task-9",
                })}
            />
        );

        expect(screen.getByTestId("conversation-suggestion-task-link")).toHaveAttribute(
            "href",
            "/work/task-9"
        );
        expect(screen.queryByTestId("conversation-suggestion-review-open")).toBeNull();
        expect(screen.getByTestId("conversation-suggestion-tools")).toHaveTextContent("Send email");

        const review = screen.getByTestId("conversation-suggestion-review-action");
        await waitFor(() => expect(review).toBeEnabled());
        fireEvent.click(review);

        await waitFor(() => {
            expect(requestTaskExecutionApi).toHaveBeenCalledWith("task-9", {
                reason: "Review action from the conversation suggestion card",
            });
        });
        expect(push).toHaveBeenCalledWith("/inbox/approvals");
    });

    it("disables Review action and says why when the workspace is suggest_only", async () => {
        getTaskExecutionAvailabilityApi.mockResolvedValue({
            executionMode: "suggest_only",
            canRequest: false,
            workspace: "personal",
        });

        render(
            <ConversationSuggestionCard
                suggestion={buildSuggestion({
                    status: "converted",
                    convertedTaskId: "task-9",
                })}
            />
        );

        expect(await screen.findByTestId("conversation-suggestion-tools-blocked")).toHaveTextContent(
            "AI tools are off in personal workspaces (Suggest only)."
        );
        const review = screen.getByTestId("conversation-suggestion-review-action");
        expect(review).toBeDisabled();
        fireEvent.click(review);
        expect(requestTaskExecutionApi).not.toHaveBeenCalled();
        expect(getTaskExecutionAvailabilityApi).toHaveBeenCalledWith("task-9");
    });

    it("does not look up execution for a suggestion that is still proposed", () => {
        render(<ConversationSuggestionCard suggestion={buildSuggestion()} />);
        expect(getTaskExecutionAvailabilityApi).not.toHaveBeenCalled();
    });

    it("leaves Review action enabled when the lookup fails, since the server still decides", async () => {
        getTaskExecutionAvailabilityApi.mockRejectedValue(new Error("network"));

        render(
            <ConversationSuggestionCard
                suggestion={buildSuggestion({
                    status: "converted",
                    convertedTaskId: "task-9",
                })}
            />
        );

        const review = screen.getByTestId("conversation-suggestion-review-action");
        await waitFor(() => expect(review).toBeEnabled());
        expect(screen.queryByTestId("conversation-suggestion-tools-blocked")).toBeNull();
    });
});
