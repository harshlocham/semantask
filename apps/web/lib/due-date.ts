/** Formats a `dueAt` as its calendar day, the same for every viewer. */
export function formatDueDay(
    iso: string | null | undefined,
    options: Intl.DateTimeFormatOptions | undefined,
    fallback: string
): string {
    if (!iso) return fallback;
    const value = new Date(iso);
    if (Number.isNaN(value.getTime())) return fallback;
    return value.toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}
