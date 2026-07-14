import { test } from "node:test";
import assert from "node:assert/strict";
import { guard, ToolCallFailure } from "../src/index.js";

function fakeClient(callToolImpl) {
  return { callTool: callToolImpl };
}

test("passes through a normal successful call and records it in the ledger", async () => {
  const raw = fakeClient(async ({ name }) => ({
    content: [{ type: "text", text: `did ${name}` }],
  }));
  const { client, ledger } = guard(raw);

  const result = await client.callTool({ name: "write_file", arguments: {} });

  assert.equal(result.content[0].text, "did write_file");
  assert.equal(ledger.calls.length, 1);
  assert.equal(ledger.calls[0].ok, true);
  assert.doesNotThrow(() => ledger.assertAllSucceeded(["write_file"]));
});

test("throws when the server returns an empty result (silently discarded call)", async () => {
  const raw = fakeClient(async () => ({ content: [] }));
  const { client, ledger } = guard(raw);

  await assert.rejects(
    () => client.callTool({ name: "write_file", arguments: {} }),
    ToolCallFailure
  );
  assert.equal(ledger.calls[0].ok, false);
});

test("throws when the underlying transport call rejects (spawn/connect failure)", async () => {
  const raw = fakeClient(async () => {
    throw new Error("ECONNRESET");
  });
  const { client } = guard(raw);

  await assert.rejects(
    () => client.callTool({ name: "list_dir", arguments: {} }),
    /ECONNRESET/
  );
});

test("throws when the tool itself reports isError", async () => {
  const raw = fakeClient(async () => ({
    isError: true,
    content: [{ type: "text", text: "permission denied" }],
  }));
  const { client } = guard(raw);

  await assert.rejects(
    () => client.callTool({ name: "write_file", arguments: {} }),
    /permission denied/
  );
});

test("runs a caller-supplied postcondition and fails the call if it returns false", async () => {
  const raw = fakeClient(async () => ({ content: [{ type: "text", text: "0 rows" }] }));
  const { client } = guard(raw, {
    postcondition: (_name, _args, result) => result.content[0].text !== "0 rows",
  });

  await assert.rejects(
    () => client.callTool({ name: "run_migration", arguments: {} }),
    /postcondition/
  );
});

test("assertAllSucceeded catches an expected tool that was never called at all", async () => {
  const raw = fakeClient(async ({ name }) => ({ content: [{ type: "text", text: name }] }));
  const { client, ledger } = guard(raw);

  await client.callTool({ name: "read_file", arguments: {} });

  assert.throws(
    () => ledger.assertAllSucceeded(["read_file", "write_file"]),
    /write_file/
  );
});

test("times out a hanging call instead of letting it block forever", async () => {
  const raw = fakeClient(() => new Promise(() => {}));
  const { client } = guard(raw, { timeoutMs: 20 });

  await assert.rejects(
    () => client.callTool({ name: "slow_tool", arguments: {} }),
    /timed out/
  );
});
