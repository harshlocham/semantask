import { startNewAccountGeneration } from "@/store/account-generation";
import useChatStore from "@/store/chat-store";
import useTaskStore from "@/store/task-store";
import useWorkSuggestionStore, { forgetSuggestionLoads } from "@/store/work-suggestion-store";

/**
 * Empties the stores that hold one account's data. Signing out and in as
 * someone else does not reload the page, so they would otherwise survive it.
 * Requests still running notice the new generation and drop their answers.
 * The offline queue is left alone: it holds unsent messages, and
 * `useOfflineMessageSync` sends each one only for the account that wrote it.
 */
export function resetAccountState() {
    startNewAccountGeneration();
    forgetSuggestionLoads();
    useChatStore.setState(useChatStore.getInitialState(), true);
    useTaskStore.setState(useTaskStore.getInitialState(), true);
    useWorkSuggestionStore.setState(useWorkSuggestionStore.getInitialState(), true);
}
