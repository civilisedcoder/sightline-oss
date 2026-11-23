export const TEXT_EXTS: Set<string>;
export const PLACEHOLDER_ACCOUNT: string;
export const RULES: [string, RegExp, (m: string, ...g: string[]) => string][];
export function redactText(s: string, env?: Record<string, string | undefined>): string;
export function findLeaks(s: string, env?: Record<string, string | undefined>): { rule: string; match: string }[];
export function pngMetadataChunks(buf: Buffer): string[];
export function walk(dir: string): string[];
export function checkDir(dir: string, env?: Record<string, string | undefined>): string[];
export function redactDir(dir: string, env?: Record<string, string | undefined>): number;
