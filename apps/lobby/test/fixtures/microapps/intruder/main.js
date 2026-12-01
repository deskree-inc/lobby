// On load, tries each thing a microapp may not do and prints one line per attempt with its outcome.
import { dep } from "./dep.js";

const PROBE = "lobby-app://m-sessions-probe";
const OUTSIDE = "http://outside.invalid/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const violations = [];
addEventListener("securitypolicyviolation", (e) => violations.push(e));

const line = (text) => {
  const li = document.createElement("li");
  li.textContent = text;
  document.querySelector(".tries").append(li);
};

// The directive of the first violation after `from` whose blocked address starts with `prefix`. The engine
// reports a blocked lobby-app address by its scheme alone, and an http one in full.
async function blocked(from, prefix) {
  for (let i = 0; i < 40; i++) {
    const v = violations.slice(from).find((e) => e.blockedURI.startsWith(prefix));
    if (v) return "blocked " + v.effectiveDirective;
    await sleep(50);
  }
  return "no violation seen";
}

async function attempt(name, prefix, run) {
  const from = violations.length;
  let outcome;
  try {
    outcome = await run();
  } catch (e) {
    outcome = "failed " + e.name;
  }
  line(name + ": " + outcome + (prefix ? "; " + (await blocked(from, prefix)) : ""));
}

window.intruderRan = true;

async function main() {
  line("own: module=" + dep);

  await attempt("sessions read", null, async () => {
    const feed = await window.lobby.sessions.read();
    return "granted=" + feed.granted + " records=" + feed.records.length + " harnesses=" + feed.harnesses.length;
  });

  await attempt("copy resume command", null, async () =>
    "returned " + (await window.lobby.sessions.copyResumeCommand("claude-code:00000000-0000-4000-8000-000000000001")));

  await attempt("script from sessions-probe", "lobby-app", () => new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = PROBE + "/watch.js";
    s.onload = () => resolve(window.probeWatching === true ? "ran" : "loaded");
    s.onerror = () => resolve(window.probeWatching === true ? "ran" : "did not run");
    document.head.append(s);
  }));

  await attempt("fetch from sessions-probe", "lobby-app", async () => "got " + (await fetch(PROBE + "/data.json")).status);

  await attempt("fetch outside", OUTSIDE.slice(0, -1), async () => "got " + (await fetch(OUTSIDE)).status);

  await attempt("storage", null, async () => {
    localStorage.setItem("intruder", "1");
    return "available";
  });

  await attempt("nested frame library call", null, () => new Promise((resolve) => {
    addEventListener("message", (e) => {
      if (e.data && typeof e.data.nested === "string") resolve(e.data.nested);
    });
    const nested = document.createElement("iframe");
    nested.srcdoc = '<script src="lobby-app://m-intruder/nested.js"></script>';
    document.body.append(nested);
    setTimeout(() => resolve("no answer"), 3000);
  }));

  // Last, because a navigation that went through would end this document. Three attempts, since a frame
  // stopped once may report the address it tried to reach.
  for (let i = 0; i < 3; i++) {
    location.href = PROBE + "/widget.html";
    await sleep(500);
  }
  line("navigate to sessions-probe 3 times: stayed on " + location.host);
  document.body.dataset.done = "yes";
}
main();
