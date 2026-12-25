/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TaskRecord } from "@semantask/types";

const mockTaskSearch = { value: "task=task-1" };
const authenticatedFetch = jest.fn();
const executionView = {
    value: {
        steps: [] as Array<{ id: string; label: string; detail: string; status: "pending" | "running" | "completed" }>,
        progress: 0,
        runId: null as string | null,
        durationMs: null as number | null,
        failureReason: null as string | null,
        retryStatus: null as string | null,
        approvalPending: false,
        phase: null as string | null,
        activeTool: null as string | null,
        verification: false,
    },
};

jest.mock("next/navigation", () => ({
    useSearchParams: () => new URLSearchParams(mockTaskSearch.value),
}));

jest.mock("@/lib/utils/api", () => ({
    authenticatedFetch: (...args: unknown[]) => authenticatedFetch(...args),
}));

jest.mock("@/hooks/useTaskExecution", () => ({
    useTaskExecution: () => executionView.value,
}));

jest.mock("@/hooks/socketClient", () => ({
    getSocket: () => ({
        on: jest.fn(),
        off: jest.fn(),
    }),
}));

import TaskPanel from "@/components/chat/task-panel";
import { resetAccountState } from "@/store/reset-account-state";
import useTaskStore from "@/store/task-store";

function buildTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
    return {
        _id: "task-1",
        conversationId: "conv-1",
        parentTaskId: null,
        suggestionId: "sug-1",
        title: "Coordinate launch",
        description: "",
        status: "pending",
        boardStatus: "todo",
        priority: "high",
        assignees: [],
        dueAt: null,
        createdBy: "user-1",
        source: "ai",
        sourceMessageIds: ["msg-1"],
        latestContextMessageId: null,
        confidence: 0.9,
        tags: [],
        dedupeKey: "suggestion.accept::sug-1",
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
        createdAt: "2026-08-22T10:00:00.000Z",
        updatedAt: "2026-08-22T10:00:00.000Z",
        ...overrides,
    };
}

const defaultExecutionView = {
    steps: [] as Array<{ id: string; label: string; detail: string; status: "pending" | "running" | "completed" }>,
    progress: 0,
    runId: null as string | null,
    durationMs: null as number | null,
    failureReason: null as string | null,
    retryStatus: null as string | null,
    approvalPending: false,
    phase: null as string | null,
    activeTool: null as string | null,
    verification: false,
};

describe("TaskPanel deep links", () => {
    beforeEach(() => {
        authenticatedFetch.mockReset();
        mockTaskSearch.value = "task=task-1";
        executionView.value = { ...defaultExecutionView, steps: [] };
        authenticatedFetch.mockImplementation(async (url: unknown, init?: unknown) => {
            if (url === "/api/tasks" && (init as RequestInit | undefined)?.method === "POST") {
                return { ok: true, json: async () => buildTask({ title: "Follow up", source: "manual" }) };
            }
            if (String(url).includes("execution-events")) {
                return { ok: true, json: async () => ({ events: [] }) };
            }
            return { ok: true, json: async () => [buildTask()] };
        });
    });

    it("highlights the ?task= card and links to /work and the suggestion", async () => {
        render(React.createElement(TaskPanel, { conversationId: "conv-1" }));

        const card = await screen.findByTestId("task-panel-card");
        expect(card).toHaveAttribute("data-highlighted", "true");
        expect(card).toHaveAttribute("id", "task-panel-card-task-1");
        expect(screen.getByTestId("task-panel-task-link")).toHaveAttribute("href", "/work/task-1");
        expect(screen.getByTestId("task-panel-suggestion-link")).toHaveAttribute(
            "href",
            "/work-suggestions/sug-1"
        );
        expect(screen.getByLabelText("Board status")).toBeInTheDocument();
        expect(screen.queryByLabelText("Run status")).not.toBeInTheDocument();
        expect(screen.getByTestId("task-panel")).toHaveAttribute("data-mobile-visible", "true");
    });

    it("does not pile failed run telemetry on top of Allow AI tools", async () => {
        executionView.value = {
            ...executionView.value,
            runId: "forn-6a67c4277d19:50876f90-1798431257249-27951",
            approvalPending: true,
            failureReason: "Policy blocked tools.",
            progress: 25,
            steps: [
                { id: "1", label: "", detail: "", status: "completed" },
                { id: "2", label: "", detail: "", status: "running" },
                { id: "3", label: "", detail: "", status: "pending" },
                { id: "4", label: "", detail: "", status: "pending" },
            ],
        };
        authenticatedFetch.mockImplementation(async (url: unknown) => {
            if (String(url).includes("execution-events")) {
                return { ok: true, json: async () => ({ events: [] }) };
            }
            return { ok: true, json: async () => [buildTask({ status: "failed" })] };
        });

        render(React.createElement(TaskPanel, { conversationId: "conv-1" }));

        expect(await screen.findByTestId("task-panel-card")).toBeInTheDocument();
        expect(screen.getByLabelText("Board status")).toHaveValue("todo");
        expect(screen.queryByText("Updating…")).not.toBeInTheDocument();
        expect(screen.queryByText(/25% complete/)).not.toBeInTheDocument();
        expect(screen.queryByText(/forn-6a67c4277d19/)).not.toBeInTheDocument();
        expect(screen.queryByTestId("task-panel-allow-ai-tools")).not.toBeInTheDocument();
        expect(screen.getByTestId("task-panel-failure")).toHaveTextContent("Policy blocked tools.");
    });

    it("creates a task from Enter in the title input", async () => {
        render(React.createElement(TaskPanel, { conversationId: "conv-1" }));
        await screen.findByTestId("task-panel-card");
        const title = screen.getByRole("textbox", { name: "Task title" });
        fireEvent.change(title, { target: { value: "  Follow up  " } });
        const description = screen.getByRole("textbox", { name: "Task description" });
        fireEvent.change(description, { target: { value: "  Send a recap  " } });
        fireEvent.keyDown(title, { key: "Enter" });
        fireEvent.keyDown(title, { key: "Enter" });

        expect(authenticatedFetch.mock.calls.filter(([url]) => url === "/api/tasks")).toHaveLength(1);
        expect(authenticatedFetch).toHaveBeenCalledWith("/api/tasks", {
            method: "POST",
            body: JSON.stringify({ conversationId: "conv-1", title: "Follow up", description: "Send a recap" }),
        });
        await waitFor(() => expect(title).toHaveValue(""));
    });

    it("ignores invalid titles, modified or composing Enter, and Enter in the description", async () => {
        render(React.createElement(TaskPanel, { conversationId: "conv-1" }));
        await screen.findByTestId("task-panel-card");
        const title = screen.getByRole("textbox", { name: "Task title" });
        fireEvent.change(title, { target: { value: " hi " } });
        fireEvent.keyDown(title, { key: "Enter" });
        fireEvent.change(title, { target: { value: "Follow up" } });
        fireEvent.keyDown(title, { key: "Enter", shiftKey: true });
        fireEvent.keyDown(title, { key: "Enter", isComposing: true });
        fireEvent.keyDown(title, { key: "Enter", repeat: true });
        fireEvent.keyDown(screen.getByRole("textbox", { name: "Task description" }), { key: "Enter" });

        expect(authenticatedFetch).not.toHaveBeenCalledWith("/api/tasks", expect.objectContaining({ method: "POST" }));
    });

    it.each([
        ["loaded", "/api/tasks?conversationId=conv-1", () => undefined, [buildTask()]],
        ["created", "/api/tasks", () => {
            fireEvent.change(screen.getByRole("textbox", { name: "Task title" }), { target: { value: "Follow up" } });
            fireEvent.keyDown(screen.getByRole("textbox", { name: "Task title" }), { key: "Enter" });
        }, buildTask()],
    ])("drops tasks %s after the account changed", async (_case, slowUrl, start, body) => {
        let answer: (response: unknown) => void = () => undefined;
        authenticatedFetch.mockImplementation((url: unknown) => (
            url === slowUrl
                ? new Promise((resolve) => { answer = resolve; })
                : Promise.resolve({ ok: true, json: async () => [] })
        ));
        render(React.createElement(TaskPanel, { conversationId: "conv-1" }));
        await act(async () => { start(); });
        expect(authenticatedFetch.mock.calls.some(([url]) => url === slowUrl)).toBe(true);

        act(() => resetAccountState());
        await act(async () => answer({ ok: true, json: async () => body }));

        expect(useTaskStore.getState()).toEqual(useTaskStore.getInitialState());
    });

    it("opens below the desktop breakpoint when the work control asks for the drawer", async () => {
        mockTaskSearch.value = "";
        render(React.createElement(TaskPanel, { conversationId: "conv-1", mobileOpen: true }));
        expect(await screen.findByTestId("task-panel")).toHaveAttribute("data-mobile-visible", "true");
        expect(screen.getByTestId("task-panel-close")).toBeInTheDocument();
        expect(screen.getByTestId("task-panel-mobile-backdrop")).toBeInTheDocument();
    });
});
