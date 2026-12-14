// node scrub.mjs <captured.ndjson> [out.ndjson]
// Prints one line a captured line saying what it is, and with a second file name writes the capture as a fixture:
// only the fields Lobby's connector reads, the session id replaced, and every path and tool input scrubbed. The
// text is kept: it is about a made-up file.
import { readFileSync, writeFileSync } from "node:fs";

const [from, to] = process.argv.slice(2);
const SESSION = "00000000-0000-4000-8000-000000000001";
const lines = readFileSync(from, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const block = (b) => (b.type === "text" ? { type: "text", text: b.text }
  : b.type === "tool_use" ? { type: "tool_use", id: b.id, name: b.name, input: "<scrubbed>" }
  : b.type === "tool_result" ? { type: "tool_result", tool_use_id: b.tool_use_id, content: "<scrubbed>", ...(b.is_error ? { is_error: true } : {}) }
  : { type: b.type });
const out = [];
for (const m of lines) {
  const base = { type: m.type, ...(m.subtype ? { subtype: m.subtype } : {}) };
  const tail = { ...("parent_tool_use_id" in m ? { parent_tool_use_id: m.parent_tool_use_id } : {}), ...(m.session_id ? { session_id: SESSION } : {}) };
  if (m.type === "stream_event") {
    const e = m.event, d = e.delta;
    const event = { type: e.type, ...(e.index === undefined ? {} : { index: e.index }),
      ...(e.message ? { message: { id: e.message.id, type: "message", role: "assistant", content: [] } } : {}),
      ...(e.content_block ? { content_block: e.content_block.type === "text" ? { type: "text", text: "" } : { type: e.content_block.type, id: e.content_block.id, name: e.content_block.name } } : {}),
      ...(d ? { delta: d.type === "text_delta" ? { type: d.type, text: d.text } : d.type === "input_json_delta" ? { type: d.type, partial_json: "<scrubbed>" } : d.type ? { type: d.type } : {} } : {}) };
    out.push({ ...base, event, ...tail });
    console.log("stream_event", e.type, e.index ?? "", e.message?.id ?? "", e.content_block?.type ?? "", d?.type ?? "", d?.type === "text_delta" ? JSON.stringify(d.text) : "");
  } else if (m.type === "assistant" || m.type === "user") {
    const content = Array.isArray(m.message?.content) ? m.message.content.map(block) : [];
    out.push({ ...base, message: { ...(m.message.id ? { id: m.message.id } : {}), role: m.message.role, content }, ...tail });
    console.log(m.type, m.message.id ?? "", content.map((b) => b.type + (b.text ? `:${JSON.stringify(b.text)}` : "")).join(","));
  } else {
    out.push({ ...base, ...(m.type === "result" ? { is_error: m.is_error === true } : {}), ...tail });
    console.log(m.type, m.subtype ?? "");
  }
}
if (to) writeFileSync(to, out.map((l) => JSON.stringify(l)).join("\n") + "\n");
