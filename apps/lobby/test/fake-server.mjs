// A stand-in dev server for the servers tests: listens on loopback on the port in PORT (or the first argument) and
// exits on SIGTERM. With QUIT_AT_ONCE set it exits before listening, as a server missing its packages does. With
// ENV_OUT set it first writes its whole environment, as JSON, to that file.
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

if (process.env.QUIT_AT_ONCE) {
  console.error("\x1b[31mError: Cannot find module 'made-up'\x1b[0m");
  process.exit(1);
}
if (process.env.ENV_OUT) writeFileSync(process.env.ENV_OUT, JSON.stringify(process.env));
const port = Number(process.env.PORT ?? process.argv[2]);
const server = createServer((_req, res) => res.end("ok"));
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
