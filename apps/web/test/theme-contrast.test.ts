import fs from "node:fs";
import path from "node:path";

type RGB = [number, number, number];

function parseHslToken(cssBlock: string, name: string): [number, number, number] {
    const match = cssBlock.match(new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`));
    if (!match) throw new Error(`Token --${name} not found`);
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function hslToRgb([h, s, l]: [number, number, number]): RGB {
    const sat = s / 100;
    const lig = l / 100;
    const c = (1 - Math.abs(2 * lig - 1)) * sat;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = lig - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return [r + m, g + m, b + m];
}

function relativeLuminance([r, g, b]: RGB): number {
    const linear = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function blend(fg: RGB, bg: RGB, alpha: number): RGB {
    return [
        fg[0] * alpha + bg[0] * (1 - alpha),
        fg[1] * alpha + bg[1] * (1 - alpha),
        fg[2] * alpha + bg[2] * (1 - alpha),
    ];
}

function contrastRatio(a: RGB, b: RGB): number {
    const l1 = relativeLuminance(a);
    const l2 = relativeLuminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("theme badge contrast (WCAG AA >= 4.5:1)", () => {
    const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const darkBlock = css.match(/\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? "";

    it("meets WCAG AA contrast for destructive and warning badges in dark mode", () => {
        const card = hslToRgb(parseHslToken(darkBlock, "card"));
        const bg = hslToRgb(parseHslToken(darkBlock, "background"));
        const destructive = hslToRgb(parseHslToken(darkBlock, "destructive"));
        const destructiveFg = hslToRgb(parseHslToken(darkBlock, "destructive-foreground"));
        const warning = hslToRgb(parseHslToken(darkBlock, "warning"));

        expect(contrastRatio(destructive, card)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(destructive, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(destructive, blend(destructive, card, 0.1))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(destructiveFg, destructive)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(warning, blend(warning, card, 0.1))).toBeGreaterThanOrEqual(4.5);
    });

    it("meets WCAG AA contrast for destructive and warning badges in light mode", () => {
        const card = hslToRgb(parseHslToken(rootBlock, "card"));
        const destructive = hslToRgb(parseHslToken(rootBlock, "destructive"));
        const warning = hslToRgb(parseHslToken(rootBlock, "warning"));

        expect(contrastRatio(destructive, blend(destructive, card, 0.1))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(warning, blend(warning, card, 0.1))).toBeGreaterThanOrEqual(4.5);
    });
});
