/**
 * The few Node built-ins the command-line tool uses, declared here so the
 * package keeps no dependencies (not even @types/node). Build-time only:
 * nothing from this file is published.
 */
declare class Buffer extends Uint8Array {
  static concat(list: Uint8Array[]): Buffer;
  static byteLength(s: string): number;
  toString(encoding?: string): string;
}

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  platform: string;
  exit(code?: number): never;
  stdout: { isTTY?: boolean; write(s: string): boolean };
  stderr: { write(s: string): boolean };
  stdin: AsyncIterable<Buffer | string> & {
    isTTY?: boolean;
    setRawMode(on: boolean): void;
    resume(): void;
    pause(): void;
    setEncoding(e: string): void;
    on(event: "data", fn: (chunk: string) => void): void;
    off(event: "data", fn: (chunk: string) => void): void;
  };
};

declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function writeFileSync(path: string, data: string, opts?: { mode?: number }): void;
  export function mkdirSync(path: string, opts?: { recursive?: boolean }): void;
  export function existsSync(path: string): boolean;
  export function chmodSync(path: string, mode: number): void;
}

declare module "node:os" {
  export function homedir(): string;
}

declare module "node:path" {
  export function join(...parts: string[]): string;
}

declare module "node:util" {
  type Opt = { type: "string" | "boolean"; multiple?: boolean; short?: string };
  type Val<O extends Opt> = O["type"] extends "boolean"
    ? O["multiple"] extends true ? boolean[] : boolean
    : O["multiple"] extends true ? string[] : string;
  export function parseArgs<T extends Record<string, Opt>>(config: {
    args?: string[];
    options: T;
    allowPositionals?: boolean;
  }): { values: { [K in keyof T]?: Val<T[K]> }; positionals: string[] };
}
