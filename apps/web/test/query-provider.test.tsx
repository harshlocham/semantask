/**
 * @jest-environment jsdom
 */
import { useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";

let mockUser: { _id: string } | null = null;
jest.mock("@/context/UserContext", () => ({ useUser: () => ({ user: mockUser }) }));
jest.mock("@/lib/utils/api", () => ({ ApiHttpError: class ApiHttpError extends Error {} }));

import { AppQueryProvider } from "@/providers/query-provider";

const queryFn = jest.fn<Promise<string>, []>();
let seen: Array<string | undefined> = [];

function WorkPage() {
    const { data } = useQuery({ queryKey: ["label"], queryFn });
    seen.push(data);
    return <p>{data ?? "Loading"}</p>;
}

function app(page: "login" | "work") {
    return <AppQueryProvider>{page === "work" ? <WorkPage /> : <p>Sign in</p>}</AppQueryProvider>;
}

describe("AppQueryProvider", () => {
    beforeEach(() => {
        queryFn.mockReset();
        seen = [];
    });

    it("never shows one account's cached data to the next", async () => {
        queryFn.mockResolvedValueOnce("Bob").mockResolvedValueOnce("Alice");
        mockUser = { _id: "alice" };
        const { rerender } = render(app("work"));
        await screen.findByText("Bob");

        // Signing out leaves the old user in place until the next one signs in.
        rerender(app("login"));
        mockUser = { _id: "bob" };
        rerender(app("login"));
        seen = [];
        rerender(app("work"));

        await screen.findByText("Alice");
        expect(seen).not.toContain("Bob");
    });

    it("drops a late response to the previous account", async () => {
        let answerAlice = (_label: string) => undefined as void;
        queryFn
            .mockReturnValueOnce(new Promise((resolve) => { answerAlice = resolve; }))
            .mockResolvedValueOnce("Alice");
        mockUser = { _id: "alice" };
        const { rerender } = render(app("work"));
        rerender(app("login"));

        mockUser = { _id: "bob" };
        rerender(app("work"));
        await screen.findByText("Alice");
        answerAlice("Bob");
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(seen).not.toContain("Bob");
    });

    it("keeps the cache while the same account loads and signs in again", async () => {
        queryFn.mockResolvedValue("Bob");
        mockUser = null;
        const { rerender } = render(app("work"));
        await screen.findByText("Bob");

        for (const user of [{ _id: "alice" }, null, { _id: "alice" }]) {
            mockUser = user;
            rerender(app("login"));
            rerender(app("work"));
            expect(screen.getByText("Bob")).toBeTruthy();
        }
        expect(queryFn).toHaveBeenCalledTimes(1);
    });
});
