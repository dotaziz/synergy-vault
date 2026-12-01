import { cn } from "@/lib/utils";

/*
 * Guilloché: the fine interlaced line engraving used on ID cards, passbooks and banknotes
 * as an anti-forgery feature. It's Synergy Afriq's signature motif (the company verifies
 * identities). Paths are computed once at module load with fixed parameters, so the server
 * and client render identical markup.
 */

const fmt = (n: number) => n.toFixed(1);

/** Hypotrochoid rosette: a circle of radius r rolling inside one of radius R, pen at distance d. */
function rosettePath(R: number, r: number, d: number, cx: number, cy: number, steps = 1400) {
    const loops = r / gcd(R, r);
    const end = Math.PI * 2 * loops;
    let path = "";
    for (let i = 0; i <= steps; i++) {
        const t = (end * i) / steps;
        const x = cx + (R - r) * Math.cos(t) + d * Math.cos(((R - r) / r) * t);
        const y = cy + (R - r) * Math.sin(t) - d * Math.sin(((R - r) / r) * t);
        path += `${i === 0 ? "M" : "L"}${fmt(x)} ${fmt(y)}`;
    }
    return path;
}

function gcd(a: number, b: number): number {
    return b === 0 ? a : gcd(b, a % b);
}

/** Interleaved sine bands, like the border of a banknote. */
function bandPaths(width: number, height: number, lines: number) {
    const paths: string[] = [];
    const mid = height / 2;
    for (let l = 0; l < lines; l++) {
        const phase = (l / lines) * Math.PI * 2;
        let path = "";
        for (let x = 0; x <= width; x += 2) {
            const k = (x / width) * Math.PI * 2;
            const y =
                mid +
                Math.sin(k * 3 + phase) * height * 0.28 +
                Math.sin(k * 7 - phase * 2) * height * 0.12;
            path += `${x === 0 ? "M" : "L"}${fmt(x)} ${fmt(y)}`;
        }
        paths.push(path);
    }
    return paths;
}

// Two base curves; the dense moiré comes from rotated copies (<use>), keeping markup small.
const ROSETTE_OUTER = rosettePath(150, 54, 64, 200, 200, 900);
const ROSETTE_INNER = rosettePath(110, 33, 26, 200, 200, 700);
const OUTER_TURNS = Array.from({ length: 12 }, (_, i) => i * 2.5);
const INNER_TURNS = Array.from({ length: 8 }, (_, i) => i * 4.5);

const BAND_PATHS = bandPaths(320, 96, 22);

export function GuillocheRosette({ className, animated = false }: { className?: string; animated?: boolean }) {
    const id = animated ? "gr-a" : "gr-s";
    return (
        <svg viewBox="0 0 400 400" className={cn("text-guilloche", className)} aria-hidden focusable="false">
            <defs>
                <path id={`${id}-o`} d={ROSETTE_OUTER} pathLength={1} className={animated ? "guilloche-draw" : undefined} />
                <path id={`${id}-i`} d={ROSETTE_INNER} pathLength={1} className={animated ? "guilloche-draw" : undefined} style={animated ? { animationDelay: "300ms" } : undefined} />
            </defs>
            <g fill="none" stroke="currentColor" strokeWidth={0.35}>
                {OUTER_TURNS.map((deg) => (
                    <use key={`o${deg}`} href={`#${id}-o`} transform={`rotate(${deg} 200 200)`} strokeOpacity={0.22} />
                ))}
                {INNER_TURNS.map((deg) => (
                    <use key={`i${deg}`} href={`#${id}-i`} transform={`rotate(${deg} 200 200)`} strokeOpacity={0.3} />
                ))}
            </g>
        </svg>
    );
}

export function GuillocheBand({ className }: { className?: string }) {
    return (
        <svg viewBox="0 0 320 96" preserveAspectRatio="none" className={cn("text-guilloche", className)} aria-hidden focusable="false">
            {BAND_PATHS.map((d, i) => (
                <path key={i} d={d} fill="none" stroke="currentColor" strokeWidth={0.5} strokeOpacity={0.28} vectorEffect="non-scaling-stroke" />
            ))}
        </svg>
    );
}
