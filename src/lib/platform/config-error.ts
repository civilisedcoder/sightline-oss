/**
 * Base for user-input validation errors that routes map to 400. Detected by a
 * marker property, not the class name: production builds minify class names.
 */
export class ConfigError extends Error {
  readonly configError = true;
}

export const isConfigError = (err: unknown): err is Error => err instanceof Error && (err as { configError?: unknown }).configError === true;
