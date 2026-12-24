/**
 * @jest-environment jsdom
 *
 * Signing out and in as someone else does not reload the page, so everything
 * held in memory has to be cleared by hand.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SocketEvents } from "@semantask/types";

const mockGetMe = jest.fn();
const mockListeners = new Map<string, (payload: unknown) => void>();

jest.mock("@/lib/auth/authBootstrap", () => ({
    ensureAuthReady: async () => undefined,
    consumeBootstrappedMe: () => null,
    isAuthenticated: true,
}));
jest.mock("@/lib/utils/api", () => ({ getMe: () => mockGetMe() }));
jest.mock("@/lib/socket/socketClient", () => ({
    getSocket: () => ({
        on: (event: string, handler: (payload: unknown) => void) => mockListeners.set(event, handler),
        off: (event: string) => mockListeners.delete(event),
    }),
}));

import { UserProvider, useUser } from "@/context/UserContext";
import { NotificationTray } from "@/components/notifications/notification-tray";
import useChatStore from "@/store/chat-store";
import useTaskStore from "@/store/task-store";
import useWorkSuggestionStore from "@/store/work-suggestion-store";

const alice = { _id: "alice", username: "Alice" };
const carol = { _id: "carol", username: "Carol" };

let account: ReturnType<typeof useUser>;
function Account() {
    account = useUser();
    return <p>{account.user ? `Signed in as ${account.user.username}` : "Signed out"}</p>;
}

async function signIn(user: typeof alice | null) {
    mockGetMe.mockResolvedValueOnce(user);
    await act(async () => { await account.refreshUser(); });
}

/** Leaves something of Alice's in every store and in the tray. */
function useTheApp() {
    act(() => {
        useChatStore.getState().setSelectedConversation({ _id: "private", participants: [] } as never);
        useChatStore.getState().setMessages("private", [{ _id: "m1", content: "Private" }] as never);
        useChatStore.getState().setReplyTo("private", { _id: "m1", content: "Private" } as never);
        useTaskStore.getState().upsertTask({ _id: "t1", conversationId: "private" } as never);
        useWorkSuggestionStore.getState().applySuggestion("private", {
            _id: "s1", messageId: "m1", status: "proposed",
        } as never);
        mockListeners.get(SocketEvents.USER_NOTIFICATION)?.({
            kind: "task_assigned", subject: "For Alice only", text: "Private", dedupeKey: "n1",
        });
    });
}

function expectNothingLeft() {
    expect(useChatStore.getState()).toEqual(useChatStore.getInitialState());
    expect(useTaskStore.getState()).toEqual(useTaskStore.getInitialState());
    expect(useWorkSuggestionStore.getState()).toEqual(useWorkSuggestionStore.getInitialState());
}

describe("switching accounts without a page reload", () => {
    beforeEach(async () => {
        mockListeners.clear();
        window.history.pushState({}, "", "/login");
        render(
            <UserProvider>
                <Account />
                <NotificationTray />
            </UserProvider>
        );
        await signIn(alice);
        useTheApp();
        fireEvent.click(screen.getByTestId("notification-tray-toggle"));
        expect(screen.getByText("For Alice only")).toBeInTheDocument();
        expect(useChatStore.getState().selectedConversationId).toBe("private");
    });

    it("clears chats, tasks, suggestions and notifications on sign-out", async () => {
        act(() => account.signedOut());

        expect(screen.getByText("Signed out")).toBeInTheDocument();
        expect(screen.queryByTestId("notification-tray")).toBeNull();
        expectNothingLeft();

        await signIn(carol);
        fireEvent.click(screen.getByTestId("notification-tray-toggle"));
        expect(screen.getByText("No notifications yet.")).toBeInTheDocument();
    });

    it("clears them when another account signs in without a sign-out first", async () => {
        await signIn(carol);

        expect(screen.getByText("Signed in as Carol")).toBeInTheDocument();
        expect(screen.queryByText("For Alice only")).toBeNull();
        expectNothingLeft();
    });

    it("clears them when the account could not be loaded in between", async () => {
        await signIn(null);
        await signIn(carol);
        expectNothingLeft();
    });

    it("keeps them while the same account is loaded again", async () => {
        await signIn({ ...alice });

        expect(screen.getByText("For Alice only")).toBeInTheDocument();
        expect(useChatStore.getState().selectedConversationId).toBe("private");
        expect(useTaskStore.getState().tasksById.t1).toBeDefined();
    });

    it("stays signed out when an earlier user request answers late", async () => {
        let answer: (user: typeof alice) => void = () => undefined;
        mockGetMe.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        let pending: Promise<unknown> = Promise.resolve();
        await act(async () => { pending = account.refreshUser(); });

        act(() => account.signedOut());
        await act(async () => {
            answer(alice);
            await pending;
        });

        expect(screen.getByText("Signed out")).toBeInTheDocument();
    });
});
