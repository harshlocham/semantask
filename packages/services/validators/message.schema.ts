import { z } from 'zod'
import { isCalendarDate } from "@semantask/types";


export const CreateMessageSchema = z.object({
    content: z.string().min(1),
    conversationId: z.string(),
    tempId: z.string().optional(),
    // Who the client says wrote it. Only checked against the session, never
    // used as the author.
    senderId: z.string().optional(),
    messageType: z.enum(["text", "image", "video"]).optional().default("text"),
    replyTo: z.string().optional(),
    // The sender's date (YYYY-MM-DD) when they wrote it, so "today" means their
    // today. A bad value is dropped rather than failing the message.
    sentOn: z.string().refine(isCalendarDate).optional().catch(undefined),
})


export type CreateMessageInput = z.infer<typeof CreateMessageSchema>
