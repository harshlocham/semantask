/**
 * A due date is a calendar day, not a moment. `dueAt` holds midnight UTC of that
 * day, so it must be formatted in UTC, and the day is over only when the next one
 * starts. Which day "today" is depends on the person, so callers pass their date.
 */

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The last places on Earth to finish a day are 12 hours behind UTC. */
const LAST_TIMEZONE_OFFSET_MS = 12 * 60 * 60 * 1000;

/** A real `YYYY-MM-DD` date (not 2026-02-31). */
export function isCalendarDate(value: unknown): value is string {
    if (typeof value !== "string" || !CALENDAR_DATE.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The day it is for the person using this device, as `YYYY-MM-DD`. */
export function localCalendarDate(now: Date = new Date()): string {
    const year = String(now.getFullYear()).padStart(4, "0");
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

/** The `dueAt` value for a `YYYY-MM-DD` date. */
export function dueAtFromCalendarDate(date: string): string {
    return `${date}T00:00:00.000Z`;
}

/** Drops any time of day from a `dueAt`. */
export function toDueDay(value: Date): Date {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

/**
 * A task is overdue when `dueAt` is before this. Without the viewer's date
 * (`YYYY-MM-DD`), a day counts as over only once it has ended everywhere.
 */
export function overdueCutoff(today?: string | null, now: Date = new Date()): Date {
    if (isCalendarDate(today)) return new Date(dueAtFromCalendarDate(today));
    return toDueDay(new Date(now.getTime() - LAST_TIMEZONE_OFFSET_MS));
}
