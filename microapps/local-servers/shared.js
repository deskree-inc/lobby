// What the page and the widget share: building elements as text only, the numbers' formats, a running process's
// short name, the ▶ and ■ buttons, and the one line a failed start shows. Every value from Lobby goes on the page
// as text, never as markup.
const SVG = "http://www.w3.org/2000/svg";

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svg(viewBox, draw) {
  const s = document.createElementNS(SVG, "svg");
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of draw) {
    const part = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, v);
    s.append(part);
  }
  return s;
}

const PLAY = () => svg("0 0 10 11", [["path", { d: "M1.5 1.2v8.6a.6.6 0 0 0 .9.5l7-4.3a.6.6 0 0 0 0-1L2.4.7a.6.6 0 0 0-.9.5Z", fill: "currentColor" }]]);
const SQUARE = () => svg("0 0 10 10", [["rect", { width: "10", height: "10", rx: "2", fill: "currentColor" }]]);
const SPIN = () => {
  const s = svg("0 0 16 16", [["circle", { cx: "8", cy: "8", r: "6", opacity: ".25" }], ["path", { d: "M14 8a6 6 0 00-6-6" }]]);
  s.setAttribute("class", "c-spin");
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", "1.75");
  s.setAttribute("stroke-linecap", "round");
  return s;
};
export const CLOCK = () => {
  const s = svg("0 0 24 24", [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 6v6l4 2" }]]);
  s.setAttribute("class", "ic");
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", "2");
  s.setAttribute("stroke-linecap", "round");
  return s;
};

// A row's key: its place's folder and its entry's name.
export const keyOf = (folder, name) => `${folder}\u0000${name}`;

// ▶ to start, ■ to stop, a spinner while either is under way. Lobby's own process, run by an entry, gets a dimmed ■
// that does nothing.
export function actButton(kind, onClick) {
  const b = el("button", kind === "stop" ? "act stop" : kind === "self" ? "act stop self" : "act");
  b.type = "button";
  if (kind === "busy") {
    b.disabled = true;
    b.setAttribute("aria-label", "Working");
    b.append(SPIN());
    return b;
  }
  // Lobby's own process: running, so it shows Stop, but Lobby never stops itself from here.
  if (kind === "self") {
    b.disabled = true;
    b.title = "This is the Lobby you're using. Quit Lobby to stop it.";
    b.setAttribute("aria-label", "Running. This is the Lobby you're using");
    b.append(SQUARE());
    return b;
  }
  b.setAttribute("aria-label", kind === "stop" ? "Stop" : "Start");
  b.append(kind === "stop" ? SQUARE() : PLAY());
  b.addEventListener("click", onClick);
  return b;
}

// Bytes as MB under a gigabyte, else GB with one decimal: [number, unit].
export function bytes(n) {
  const mb = n / (1024 * 1024);
  if (mb < 1024) return [String(Math.round(mb)), "MB"];
  return [(mb / 1024).toFixed(1).replace(/\.0$/, ""), "GB"];
}
export const bytesText = (n) => bytes(n).join(" ");

// Seconds as the one largest unit: 40s, 12m, 3h, 2d.
export function age(s) {
  if (s < 60) return `${Math.max(0, Math.round(s))}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);
const INTERPRETERS = new Set(["node", "deno", "python", "python3", "ruby", "php", "java"]);
const base = (path) => path.split("/").filter(Boolean).at(-1) ?? path;

// A running process no launch.json names, by its command: a package runner with the script it runs ("pnpm dev"), an
// interpreter's script or module ("server.js", "http.server"), else the program ("vite", "postgres").
export function looseName(command) {
  const words = String(command).trim().split(/\s+/);
  let program = base(words[0] ?? "");
  let rest = words.slice(1);
  // node running a package runner's own script counts as that runner
  if (INTERPRETERS.has(program) && rest[0] && RUNNERS.has(base(rest[0]))) { program = base(rest[0]); rest = rest.slice(1); }
  const plain = rest.filter((w) => !w.startsWith("-"));
  if (RUNNERS.has(program)) return plain.length > 0 ? `${program} ${base(plain.at(-1))}` : program;
  if (!INTERPRETERS.has(program.toLowerCase())) return program;
  const module = rest.indexOf("-m");
  if (module !== -1 && rest[module + 1]) return rest[module + 1];
  return plain.length > 0 ? base(plain[0]) : program;
}

// A loose run's name: its entry's, else from its command when Lobby gives it (a run Lobby started for this microapp),
// else its program's.
export const looseNameOf = (r) => r.entry ?? (r.command !== undefined ? looseName(r.command) : r.program);

// The port to show: Node's inspector ports (9229 to 9240) left out, the lowest of the rest.
export const mainPort = (ports) => ports.filter((p) => p < 9229 || p > 9240)[0] ?? ports[0] ?? null;

// The one line under a row whose start failed.
export function failText(reason, port) {
  switch (reason) {
    case "quit": return "Couldn't start. It quit before it was ready.";
    case "timeout": return port ? `Couldn't start. Nothing answered on :${port} within a minute.` : "Couldn't start. It didn't get ready within a minute.";
    case "elsewhere": return port ? `Couldn't start. It listened on another port, not :${port}.` : "Couldn't start. It listened on another port.";
    case "no-program": return "Couldn't start. Its program wasn't found.";
    case "not-found": return "Couldn't start. It's no longer in launch.json.";
    case "unreadable": return "Couldn't start. Its .claude/launch.json couldn't be read.";
    default: return "Couldn't start.";
  }
}

// Every server and running process of a board, flat, with where it is.
export function allRows(board) {
  const rows = [];
  for (const p of board?.projects ?? []) {
    for (const place of p.places) {
      for (const s of place.servers) rows.push({ project: p, place, entry: s, run: s.running, name: s.name, port: s.port });
      for (const r of place.loose) rows.push({ project: p, place, entry: null, run: r, name: looseNameOf(r), port: mainPort(r.ports) });
    }
  }
  return rows;
}
