// A stand-in dev server for the servers tests: listens on loopback on the port in PORT (or the first argument) and
// exits on SIGTERM. With QUIT_AT_ONCE set it exits before listening, as a server missing its packages does.
import { createServer } from "node:http";

if (process.env.QUIT_AT_ONCE) {
  console.error("\x1b[31mError: Cannot find module 'made-up'\x1b[0m");
  process.exit(1);
}
const port = Number(process.env.PORT ?? process.argv[2]);
const server = createServer((_req, res) => res.end("ok"));
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
