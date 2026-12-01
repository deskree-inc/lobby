// Writes the settings files the runs load, with this folder's absolute path in
// place of EXPERIMENT_DIR. They go in captured/, which git ignores, because the
// absolute path names the home directory.
//   captured/hooks.json         both kinds of hook (the terminal and desktop halves)
//   captured/hooks-http.json    only the HTTP hooks (the cost check)
//   captured/hooks-script.json  only the script hooks (the cost check)
//   captured/hooks-star.json    both kinds, with matcher "*" on PermissionRequest (step 6)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "captured");
mkdirSync(out, { recursive: true });

const template = readFileSync(join(here, "hooks.json"), "utf8").replaceAll("EXPERIMENT_DIR", here);
const full = JSON.parse(template);
// A person's own settings can make "auto" the default mode, which approves tools
// without a prompt, so no PermissionRequest ever fires. Settings passed with
// --settings outrank the person's own file, so pin the default mode here.
// The desktop half merges only `hooks` into the real file, never this key.
full.permissions = { defaultMode: "default" };

const only = (type) => ({
  hooks: Object.fromEntries(
    Object.entries(full.hooks).map(([event, groups]) => [
      event,
      groups.map((g) => ({ ...g, hooks: g.hooks.filter((h) => h.type === type) })),
    ]),
  ),
});
const star = structuredClone(full);
star.hooks.PermissionRequest = star.hooks.PermissionRequest.map((g) => ({ matcher: "*", ...g }));

const write = (name, value) => {
  writeFileSync(join(out, name), JSON.stringify(value, null, 2) + "\n");
  console.log(join(out, name));
};
write("hooks.json", full);
write("hooks-http.json", only("http"));
write("hooks-script.json", only("command"));
write("hooks-star.json", star);
