import { Types } from "mongoose";

jest.mock("@semantask/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

const find = jest.fn();
jest.mock("@semantask/db/models/Task", () => ({
    __esModule: true,
    default: { find: (...args: unknown[]) => find(...args) },
}));

jest.mock("../work-board.service", () => ({
    boardStatusQuery: () => ({ $or: [{ boardStatus: "todo" }] }),
    isValidObjectId: () => true,
}));

const notifyUser = jest.fn();
jest.mock("../notify.service", () => ({
    notifyUser: (...args: unknown[]) => notifyUser(...args),
}));

import { notifyOverdueTasks } from "../overdue-notify.service";

describe("notifyOverdueTasks", () => {
    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date("2026-12-23T09:00:00.000Z"));
        find.mockReset();
        notifyUser.mockReset();
    });
    afterEach(() => jest.useRealTimers());

    it("skips days that have not ended everywhere, and names the due day", async () => {
        find.mockReturnValue({
            sort: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue([
                {
                    _id: new Types.ObjectId(),
                    title: "Send the report",
                    conversationId: new Types.ObjectId(),
                    assignees: [new Types.ObjectId()],
                    dueAt: new Date("2026-12-21T00:00:00.000Z"),
                },
            ]),
        });

        await notifyOverdueTasks();

        // 09:00 UTC on the 23rd is still the 22nd in the last time zones.
        expect(find.mock.calls[0][0].dueAt).toEqual({ $ne: null, $lt: new Date("2026-12-22T00:00:00.000Z") });
        expect(notifyUser).toHaveBeenCalledWith(
            expect.objectContaining({ text: 'Task "Send the report" is overdue (due Dec 21, 2026).' })
        );
    });
});
