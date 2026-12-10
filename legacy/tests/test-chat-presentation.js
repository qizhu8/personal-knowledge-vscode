const assert = require("node:assert/strict");
const { test } = require("node:test");
const { presentationHistory, diagnosticPage, messageDiagnostics } = require("../dist/chat/chat-presentation");

test("one oversized diagnostic activity cannot bypass presentation paging; exact diagnostics remain recoverable", () => {
  const message = { id: "activity", role: "assistant", status: "complete", content: "Saved answer",
    retrievalActivity: { retained: "evidence\\\"\n".repeat(400000) }, budgetReceipts: [{ retained: "x".repeat(200000) }],
    toolCalls: [{ id: "tool", name: "save_file", status: "complete", arguments: "{}", result: '{"saved":true}' }] };
  const chat = { messages: [{ id: "input", role: "user", status: "complete", content: "Original requirement" }, message] };
  const original = JSON.stringify(chat);
  const page = presentationHistory(chat);
  assert.equal(page.messages.length, 2);
  assert(Buffer.byteLength(JSON.stringify(page), "utf8") < 512 * 1024);
  assert.equal(page.messages[1].content, "Saved answer");
  assert.deepEqual(page.messages[1].toolCalls, message.toolCalls);
  assert.equal(page.messages[1].retrievalActivity, undefined);
  const descriptor = page.messages[1].deferredDiagnostics;
  let content = "", offset = 0;
  while (offset < descriptor.characters) {
    const part = diagnosticPage(message, descriptor.hash, offset);
    assert(part.content.length <= 64000);
    content += part.content; offset = part.end;
  }
  assert.equal(content, messageDiagnostics(message));
  assert.equal(JSON.stringify(chat), original);
  message.retrievalActivity.retained += "new revision";
  assert.throws(() => diagnosticPage(message, descriptor.hash, 0), /changed/);
  assert.throws(() => diagnosticPage(message, descriptor.hash, -1), /offset/);
});

test("ordinary presentation preserves existing message shape and stale history cursors remain explicit", () => {
  const message = { id: "plain", role: "assistant", status: "complete", content: "Answer", budgetReceipts: [] };
  assert.strictEqual(presentationHistory({ messages: [message] }).messages[0], message);
  assert.throws(() => presentationHistory({ messages: [message] }, "missing"), /stale/);
});
