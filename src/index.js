/**
 * mcp-tool-guard — wraps an MCP client's callTool so a call that spawns,
 * connects, or returns nothing usable throws instead of letting the agent
 * report success on a call that never actually ran.
 */

class ToolCallFailure extends Error {
  constructor(message, { toolName, cause, ledgerEntry } = {}) {
    super(message);
    this.name = "ToolCallFailure";
    this.toolName = toolName;
    this.cause = cause;
    this.ledgerEntry = ledgerEntry;
  }
}

function isEmptyResult(result) {
  if (result === undefined || result === null) return true;
  if (Array.isArray(result.content) && result.content.length === 0) return true;
  return false;
}

function looksLikeToolError(result) {
  return Boolean(result && result.isError === true);
}

/**
 * Wrap an MCP SDK client (anything with an async callTool(args)) so every
 * call is recorded in a ledger and verified before it's handed back.
 *
 * @param {{callTool: Function}} client - an MCP client instance
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs] - fail the call if it hangs this long
 * @param {(toolName: string, args: object, result: any) => boolean} [opts.postcondition]
 *   optional caller-supplied check; return false (or throw) to fail the call
 * @returns {{client: object, ledger: Ledger}}
 */
export function guard(client, opts = {}) {
  const { timeoutMs, postcondition } = opts;
  const ledger = new Ledger();

  const wrapped = new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "callTool") return Reflect.get(target, prop, receiver);

      return async function guardedCallTool(args) {
        const toolName = args && args.name;
        const startedAt = Date.now();

        try {
          const result = await withTimeout(target.callTool(args), timeoutMs, toolName);

          if (isEmptyResult(result)) {
            throw new ToolCallFailure(
              `Tool "${toolName}" returned no content — the call was silently discarded ` +
                `or the server produced an empty response.`,
              { toolName }
            );
          }

          if (looksLikeToolError(result)) {
            throw new ToolCallFailure(
              `Tool "${toolName}" reported isError=true: ${extractText(result)}`,
              { toolName, cause: result }
            );
          }

          if (postcondition) {
            let ok;
            try {
              ok = await postcondition(toolName, args, result);
            } catch (err) {
              throw new ToolCallFailure(
                `Tool "${toolName}" postcondition threw: ${err.message}`,
                { toolName, cause: err }
              );
            }
            if (ok === false) {
              throw new ToolCallFailure(
                `Tool "${toolName}" executed but its result failed the postcondition check ` +
                  `— the agent cannot treat this as done.`,
                { toolName }
              );
            }
          }

          ledger.record({ toolName, args, ok: true, ms: Date.now() - startedAt });
          return result;
        } catch (err) {
          const failure =
            err instanceof ToolCallFailure
              ? err
              : new ToolCallFailure(
                  `Tool "${toolName}" call failed before returning a result: ${err.message}`,
                  { toolName, cause: err }
                );
          ledger.record({
            toolName,
            args,
            ok: false,
            ms: Date.now() - startedAt,
            error: failure.message,
          });
          throw failure;
        }
      };
    },
  });

  return { client: wrapped, ledger };
}

function withTimeout(promise, timeoutMs, toolName) {
  if (!timeoutMs) return promise;
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error(`timed out after ${timeoutMs}ms waiting for tool "${toolName}"`)),
        timeoutMs
      )
    ),
  ]);
}

function extractText(result) {
  if (!result || !Array.isArray(result.content)) return "(no detail)";
  return result.content
    .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)))
    .join(" ");
}

/**
 * Records every guarded tool call so the agent (or a CI gate) can assert,
 * right before reporting success, that everything it claims to have done
 * actually ran.
 */
export class Ledger {
  constructor() {
    this.calls = [];
  }

  record(entry) {
    this.calls.push(entry);
  }

  /**
   * Throws if any recorded call failed, or if none of the given tool names
   * were ever called at all (catches the "spawn failed, loop just moved on"
   * case where nothing throws because nothing ran).
   */
  assertAllSucceeded(expectedToolNames = []) {
    const failed = this.calls.filter((c) => !c.ok);
    if (failed.length > 0) {
      throw new ToolCallFailure(
        `${failed.length} tool call(s) failed: ${failed.map((c) => c.toolName).join(", ")}`,
        { ledgerEntry: failed }
      );
    }
    const called = new Set(this.calls.map((c) => c.toolName));
    const missing = expectedToolNames.filter((name) => !called.has(name));
    if (missing.length > 0) {
      throw new ToolCallFailure(
        `Expected tool(s) never ran at all: ${missing.join(", ")}. ` +
          `The agent may be about to report success on work it never did.`,
        { ledgerEntry: missing }
      );
    }
  }

  summary() {
    return {
      total: this.calls.length,
      ok: this.calls.filter((c) => c.ok).length,
      failed: this.calls.filter((c) => !c.ok).length,
      calls: this.calls.map(({ toolName, ok, ms }) => ({ toolName, ok, ms })),
    };
  }
}

export { ToolCallFailure };
