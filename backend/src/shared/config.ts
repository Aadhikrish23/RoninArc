/**
 * Where the backend's settings come from. Standalone (the default) reads the process environment; an entry point with another
 * source (the Hina module: `ctx.config`) replaces it with `setConfigSource`, and then nothing else is read, not even as a fallback.
 * Values are read when they are used, never when a file is imported.
 */
export type ConfigSource = (key: string) => string | undefined;

/** The standalone environment: the only place module-reachable code touches it. */
export const processEnv = (): NodeJS.ProcessEnv => process.env;

const envSource: ConfigSource = (key) => processEnv()[key];

let source: ConfigSource = envSource;

export const get = (key: string): string | undefined => source(key);

export function setConfigSource(next: ConfigSource): void {
  source = next;
}

/** Back to the process environment (tests). */
export function resetConfigSource(): void {
  source = envSource;
}
