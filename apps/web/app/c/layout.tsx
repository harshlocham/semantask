import { WorkspaceLayout } from "@/components/shell/workspace-layout";

/** COORDINATION_BOARD and ORG_DASHBOARD are read per request, not baked at build. */
export const dynamic = "force-dynamic";

export default function ConversationSectionLayout({ children }: { children: React.ReactNode }) {
    return <WorkspaceLayout>{children}</WorkspaceLayout>;
}
