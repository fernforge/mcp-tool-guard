export interface ToolCallEntry {
  toolName: string;
  args: unknown;
  ok: boolean;
  ms: number;
  error?: string;
}

export class ToolCallFailure extends Error {
  toolName?: string;
  cause?: unknown;
  ledgerEntry?: unknown;
}

export class Ledger {
  calls: ToolCallEntry[];
  record(entry: ToolCallEntry): void;
  assertAllSucceeded(expectedToolNames?: string[]): void;
  summary(): {
    total: number;
    ok: number;
    failed: number;
    calls: Array<{ toolName: string; ok: boolean; ms: number }>;
  };
}

export interface GuardOptions {
  timeoutMs?: number;
  postcondition?: (
    toolName: string,
    args: unknown,
    result: unknown
  ) => boolean | Promise<boolean>;
}

export function guard<T extends { callTool: (...a: any[]) => Promise<any> }>(
  client: T,
  opts?: GuardOptions
): { client: T; ledger: Ledger };
