/**
 * The workspace shell reads COORDINATION_BOARD and ORG_DASHBOARD when it
 * renders. A layout that Next renders statically reads them once, at build,
 * so the sidebar's Board link changed as you moved between pages (#226).
 * Every layout that renders the shell is therefore rendered per request.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "@jest/globals";

const appDir = path.join(__dirname, "..", "app");

function layoutsUsingTheShell(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return layoutsUsingTheShell(full);
        if (entry.name !== "layout.tsx") return [];
        return readFileSync(full, "utf8").includes("<WorkspaceLayout") ? [full] : [];
    });
}

describe("workspace layouts", () => {
    const layouts = layoutsUsingTheShell(appDir);

    it("finds the layouts that render the workspace shell", () => {
        const names = layouts.map((file) => path.relative(appDir, file));
        expect(names).toEqual(
            expect.arrayContaining(["app/layout.tsx", "account/layout.tsx", "organizations/layout.tsx"])
        );
    });

    it.each(layouts.map((file) => [path.relative(appDir, file), file]))(
        "%s is rendered per request",
        (_name, file) => {
            // Read, not imported: the route segment option is what Next reads
            expect(readFileSync(file, "utf8")).toMatch(
                /^export const dynamic = "force-dynamic";$/m
            );
        }
    );
});
