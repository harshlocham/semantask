import {
    dueAtFromCalendarDate,
    isCalendarDate,
    localCalendarDate,
    overdueCutoff,
    toDueDay,
} from "@semantask/types";
import { CreateMessageSchema } from "../validators/message.schema";

const isOverdue = (date: string, cutoff: Date) => new Date(dueAtFromCalendarDate(date)) < cutoff;

describe("due dates are calendar days", () => {
    it("accepts only real YYYY-MM-DD dates", () => {
        expect(isCalendarDate("2026-12-31")).toBe(true);
        expect(isCalendarDate("2028-02-29")).toBe(true);
        for (const value of ["2026-02-31", "2026-13-01", "2026-1-1", "2026-12-31T00:00:00Z", "", null, 5]) {
            expect(isCalendarDate(value)).toBe(false);
        }
    });

    it("reads the device's own date", () => {
        expect(localCalendarDate(new Date(2026, 0, 5, 0, 1))).toBe("2026-01-05");
        expect(localCalendarDate(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    });

    it("drops the time of day", () => {
        expect(toDueDay(new Date("2026-12-31T18:29:59.000Z")).toISOString()).toBe("2026-12-31T00:00:00.000Z");
        expect(toDueDay(new Date("0099-12-31T10:00:00.000Z")).toISOString()).toBe("0099-12-31T00:00:00.000Z");
    });

    it("makes a task overdue the day after its due day, by the viewer's date", () => {
        expect(isOverdue("2026-12-22", overdueCutoff("2026-12-22"))).toBe(false);
        expect(isOverdue("2026-12-22", overdueCutoff("2026-12-23"))).toBe(true);
    });

    it("without a viewer, waits until the day has ended everywhere", () => {
        expect(isOverdue("2026-12-22", overdueCutoff(null, new Date("2026-12-23T11:59:00.000Z")))).toBe(false);
        expect(isOverdue("2026-12-22", overdueCutoff(null, new Date("2026-12-23T12:00:00.000Z")))).toBe(true);
        expect(isOverdue("2026-12-22", overdueCutoff("nonsense", new Date("2026-12-23T11:59:00.000Z")))).toBe(false);
    });
});

describe("CreateMessageSchema sentOn", () => {
    const message = { content: "Send it today", conversationId: "c1" };

    it("keeps a valid date and drops a bad one without refusing the message", () => {
        expect(CreateMessageSchema.parse({ ...message, sentOn: "2026-12-22" }).sentOn).toBe("2026-12-22");
        expect(CreateMessageSchema.parse({ ...message, sentOn: "NaN-NaN-NaN" }).sentOn).toBeUndefined();
        expect(CreateMessageSchema.parse(message).sentOn).toBeUndefined();
    });
});
