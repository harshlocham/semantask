import { ApiHttpError } from "@/lib/utils/api";

const MAX_QUERY_RETRIES = 1;

/**
 * React Query `retry` option: retry a failed query once, unless the server
 * refused it with a 4xx other than 429. Asking again cannot change a 401,
 * 403 or 404; it only doubles the request and delays the error state.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
    if (failureCount >= MAX_QUERY_RETRIES) {
        return false;
    }
    if (error instanceof ApiHttpError && error.status >= 400 && error.status < 500) {
        return error.status === 429;
    }
    return true;
}
