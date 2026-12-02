// Meeting point and fallback path: a ws server with rooms. Every message a
// member sends goes to the other members of the same room, unchanged.
// Usage: node meet.mjs [--port 8787]
import { WebSocketServer } from "ws";

const i = process.argv.indexOf("--port");
const port = i > 0 ? Number(process.argv[i + 1]) : 8787;
const rooms = new Map(); // room name -> Set of sockets

const wss = new WebSocketServer({ port });
wss.on("listening", () => console.log(`meet: listening on port ${wss.address().port}`));

wss.on("connection", (socket, req) => {
  const room = decodeURIComponent((req.url ?? "/").slice(1)) || "default";
  if (!rooms.has(room)) rooms.set(room, new Set());
  const members = rooms.get(room);
  members.add(socket);
  console.log(`meet: join room=${room} members=${members.size}`);

  socket.on("message", (data, isBinary) => {
    for (const other of members) {
      if (other !== socket && other.readyState === 1) other.send(data, { binary: isBinary });
    }
  });
  socket.on("close", () => {
    members.delete(socket);
    if (members.size === 0) rooms.delete(room);
    console.log(`meet: leave room=${room} members=${members.size}`);
  });
});
