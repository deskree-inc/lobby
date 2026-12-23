// Written into every microapp made from a Claude artifact (ADR 0087), and run before anything else on its page. An
// artifact's page counts on things a microapp's page does not have: inline styles and handlers, localStorage, forms,
// links that open, and Claude. This gives it each of them through what a microapp may already do. It loosens nothing:
// styles go on through the CSSOM, handlers are looked up in files made at import or read by the small interpreter
// below, never compiled, and everything else goes through window.lobby.
(() => {
  "use strict";
  const lobby = window.lobby;
  // Filled in by artifact/handlers.js: handlers by their exact text, and the page's own top-level names by name.
  const table = { handlers: new Map(), names: new Map() };
  window.__lobbyArtifact = table;

  // ---- Styles ----

  const setAttribute = Element.prototype.setAttribute;
  const styleOf = Object.getOwnPropertyDescriptor(HTMLStyleElement.prototype, "sheet");
  const sheets = new WeakMap();          // a <style> made by script, to the sheet that stands in for it
  const isCss = (el) => !el.type || el.type.toLowerCase() === "text/css";

  // A style attribute the page's policy refused stays in the markup with nothing applied.
  function fixStyle(el) {
    const text = el.getAttribute("style");
    if (text && el.style && el.style.length === 0) el.style.cssText = text;
  }
  function fixSheet(el) {
    if (!isCss(el) || !el.isConnected) return;
    const text = el.textContent;
    let held = sheets.get(el);
    if (held === undefined) {
      const root = el.getRootNode();
      held = { root, sheet: new CSSStyleSheet(el.media ? { media: el.media } : {}), text: undefined };
      sheets.set(el, held);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, held.sheet];
    }
    // Compared first, so rules added with insertRule to an empty <style> are not wiped.
    if (held.text === text) return;
    held.text = text;
    held.sheet.replaceSync(text);
  }
  function dropSheet(el) {
    const held = sheets.get(el);
    if (held === undefined || el.isConnected) return;
    held.root.adoptedStyleSheets = held.root.adoptedStyleSheets.filter((s) => s !== held.sheet);
    sheets.delete(el);
  }
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get() {
      fixSheet(this);
      return sheets.get(this)?.sheet ?? styleOf.get.call(this);
    },
  });

  // ---- Handlers written as attributes ----

  const wired = new WeakMap();
  function wire(el, name) {
    let types = wired.get(el);
    if (types === undefined) wired.set(el, types = new Set());
    if (types.has(name)) return;
    types.add(name);
    // As in a browser, <body onload> and its like are the window's.
    const target = el === document.body && ["onload", "onresize", "onhashchange", "onscroll", "onkeydown", "onkeyup"].includes(name) ? window : el;
    target.addEventListener(name.slice(2), (event) => {
      const code = el.getAttribute(name);
      if (code !== null && run(code, el, event) === false) event.preventDefault();
    });
  }
  function run(code, self, event) {
    const known = table.handlers.get(code);
    if (known !== undefined) return known.call(self, event);
    try {
      return interpret(code, self, event);
    } catch (error) {
      if (error instanceof NotRead) console.warn("Lobby could not run this artifact's inline handler:", code);
      else throw error;
    }
  }

  function fixOne(el) {
    for (const { name } of el.attributes) {
      if (name === "style") fixStyle(el);
      else if (name.startsWith("on") && name.length > 2) wire(el, name);
    }
    if (el instanceof HTMLStyleElement) fixSheet(el);
  }
  function fix(node) {
    if (node.nodeType === 1) fixOne(node);
    if (node.querySelectorAll) for (const el of node.querySelectorAll("*")) fixOne(el);
  }

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") fixOne(r.target);
      else if (r.type === "characterData") {
        if (r.target.parentNode instanceof HTMLStyleElement) fixSheet(r.target.parentNode);
      } else {
        if (r.target instanceof HTMLStyleElement) fixSheet(r.target);
        for (const n of r.addedNodes) fix(n);
        for (const n of r.removedNodes) {
          if (n instanceof HTMLStyleElement) dropSheet(n);
          else if (n.querySelectorAll) for (const s of n.querySelectorAll("style")) dropSheet(s);
        }
      }
    }
  });
  const watch = (root) => observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
  watch(document);

  // The common ways to put markup on the page are also fixed at once, so a script that measures right after is right.
  Element.prototype.setAttribute = function (name, value) {
    setAttribute.call(this, name, value);
    if (String(name).toLowerCase() === "style") fixStyle(this);
  };
  for (const proto of [Element.prototype, ShadowRoot.prototype]) {
    const inner = Object.getOwnPropertyDescriptor(proto, "innerHTML");
    Object.defineProperty(proto, "innerHTML", {
      ...inner,
      set(html) {
        inner.set.call(this, html);
        fix(this);
      },
    });
  }
  const insert = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (where, html) {
    insert.call(this, where, html);
    fix(/^(beforebegin|afterend)$/i.test(where) ? this.parentNode ?? this : this);
  };
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init);
    watch(root);
    return root;
  };

  // ---- Pictures ----

  // The page has no origin of its own, so its own pictures count as another site's, and a canvas that draws one can't
  // be read back unless the picture was asked for this way.
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    ...src,
    set(value) {
      if (this.crossOrigin === null && URL.parse(value, document.baseURI)?.host === location.host) this.crossOrigin = "anonymous";
      src.set.call(this, value);
    },
  });

  // ---- A handler built while the page runs, such as onclick="pick(3)" ----

  // Reads the small part of JavaScript such handlers are written in: calls, members, assignments, literals, the usual
  // operators, `if` and `return`. Anything else throws NotRead and the handler does nothing.
  class NotRead extends Error {}
  const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(===|!==|==|!=|<=|>=|&&|\|\||\?\?|\?\.|\+\+|--|\+=|-=|[-+*/%<>!=?:.,;()[\]{}]))/y;
  const LEVELS = [["??"], ["||"], ["&&"], ["==", "!=", "===", "!=="], ["<", ">", "<=", ">="], ["+", "-"], ["*", "/", "%"]];
  const WORDS = new Map([["true", true], ["false", false], ["null", null], ["undefined", undefined]]);
  const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };
  const unquote = (s) => s.slice(1, -1).replace(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([^]))/g,
    (_, u, x, c) => u || x ? String.fromCharCode(parseInt(u || x, 16)) : ESCAPES[c] ?? c);

  function interpret(code, self, event) {
    const tokens = [];
    TOKEN.lastIndex = 0;
    const text = code.trimEnd();
    while (TOKEN.lastIndex < text.length) {
      const m = TOKEN.exec(text);
      if (m === null) throw new NotRead();
      tokens.push(m[1] !== undefined ? { n: Number(m[1]) } : m[2] !== undefined ? { id: m[2] } : m[3] !== undefined ? { s: unquote(m[3]) } : { op: m[4] });
    }
    let at = 0;
    const is = (op) => tokens[at]?.op === op;
    const take = (op) => is(op) && (at++, true);
    const need = (op) => { if (!take(op)) throw new NotRead(); };

    // Each part is read into a function first and run only once the whole handler has been read, so a handler that
    // cannot be read does nothing rather than half of what it says.
    // A place: get, set, and `call` with its owner as `this`.
    const value = (get) => ({ get });
    const name = (id) => {
      if (id === "this") return value(() => self);
      if (id === "event") return value(() => event);
      if (WORDS.has(id)) return value(() => WORDS.get(id));
      const own = table.names.get(id);
      const find = () => {
        if (own !== undefined) {
          try {
            return { v: own.get() };
          } catch (error) {
            if (!(error instanceof ReferenceError)) throw error;
          }
        }
        if (id in window) return { v: window[id] };
        throw new ReferenceError(`${id} is not defined`);
      };
      return { get: () => find().v, set: (v) => { if (own?.set === undefined || !own.set(v)) window[id] = v; } };
    };
    const member = (of, key, optional) => ({
      get: () => { const o = of.get(); return optional && o == null ? undefined : o[key()]; },
      set: (v) => { of.get()[key()] = v; },
      call: (args) => { const o = of.get(); return optional && o == null ? undefined : o[key()](...args()); },
    });
    const list = (end) => {
      const items = [];
      while (!is(end)) {
        items.push(expression());
        if (!take(",")) break;
      }
      need(end);
      return () => items.map((i) => i.get());
    };
    const primary = () => {
      const t = tokens[at++];
      if (t === undefined) throw new NotRead();
      if ("n" in t) return value(() => t.n);
      if ("s" in t) return value(() => t.s);
      if (t.op === "(") { const e = expression(); need(")"); return value(e.get); }
      if (t.op === "[") { const items = list("]"); return value(items); }
      if (t.op === "{") {
        const parts = [];
        while (!is("}")) {
          const k = tokens[at++];
          const key = k?.id ?? k?.s ?? (k?.n === undefined ? undefined : String(k.n));
          if (key === undefined) throw new NotRead();
          parts.push([key, take(":") ? expression() : name(key)]);
          if (!take(",")) break;
        }
        need("}");
        return value(() => Object.fromEntries(parts.map(([k, v]) => [k, v.get()])));
      }
      if (t.id === undefined || ["function", "new", "await", "typeof", "delete", "void", "let", "const", "var", "class", "for", "while"].includes(t.id)) throw new NotRead();
      return name(t.id);
    };
    const postfix = () => {
      let e = primary();
      for (;;) {
        if (is(".") || is("?.")) {
          const optional = tokens[at++].op === "?.";
          const id = tokens[at++]?.id;
          if (id === undefined) throw new NotRead();
          e = member(e, () => id, optional);
        } else if (take("[")) {
          const key = expression();
          need("]");
          e = member(e, key.get, false);
        } else if (take("(")) {
          const args = list(")");
          const callee = e;
          e = value(() => callee.call ? callee.call(args) : callee.get()(...args()));
        } else break;
      }
      if (is("++") || is("--")) {
        const by = tokens[at++].op === "++" ? 1 : -1;
        const target = e;
        if (!target.set) throw new NotRead();
        return value(() => { const was = Number(target.get()); target.set(was + by); return was; });
      }
      return e;
    };
    const unary = () => {
      if (take("!")) { const e = unary(); return value(() => !e.get()); }
      if (take("-")) { const e = unary(); return value(() => -e.get()); }
      if (take("+")) { const e = unary(); return value(() => +e.get()); }
      return postfix();
    };
    const apply = {
      "+": (a, b) => a() + b(), "-": (a, b) => a() - b(), "*": (a, b) => a() * b(), "/": (a, b) => a() / b(), "%": (a, b) => a() % b(),
      "==": (a, b) => a() == b(), "!=": (a, b) => a() != b(), "===": (a, b) => a() === b(), "!==": (a, b) => a() !== b(),
      "<": (a, b) => a() < b(), ">": (a, b) => a() > b(), "<=": (a, b) => a() <= b(), ">=": (a, b) => a() >= b(),
      "&&": (a, b) => a() && b(), "||": (a, b) => a() || b(), "??": (a, b) => a() ?? b(),
    };
    const binary = (level) => {
      if (level === LEVELS.length) return unary();
      let left = binary(level + 1);
      while (LEVELS[level].includes(tokens[at]?.op)) {
        const op = apply[tokens[at++].op];
        const a = left;
        const b = binary(level + 1);
        left = value(() => op(a.get, b.get));
      }
      return left;
    };
    function expression() {
      const left = binary(0);
      if (take("?")) {
        const yes = expression();
        need(":");
        const no = expression();
        return value(() => left.get() ? yes.get() : no.get());
      }
      const op = tokens[at]?.op;
      if (op === "=" || op === "+=" || op === "-=") {
        if (!left.set) throw new NotRead();
        at++;
        const right = expression();
        return value(() => {
          const v = op === "=" ? right.get() : op === "+=" ? left.get() + right.get() : left.get() - right.get();
          left.set(v);
          return v;
        });
      }
      return left;
    }
    // A statement answers { value } when it returned.
    const statement = () => {
      if (take(";")) return () => undefined;
      if (take("{")) {
        const body = [];
        while (!is("}")) {
          if (at >= tokens.length) throw new NotRead();
          body.push(statement());
        }
        need("}");
        return () => all(body);
      }
      const word = tokens[at]?.id;
      if (word === "if") {
        at++;
        need("(");
        const test = expression();
        need(")");
        const yes = statement();
        const no = tokens[at]?.id === "else" ? (at++, statement()) : undefined;
        return () => test.get() ? yes() : no?.();
      }
      if (word === "return") {
        at++;
        const e = at >= tokens.length || is(";") || is("}") ? undefined : expression();
        take(";");
        return () => ({ value: e?.get() });
      }
      const parts = [expression()];
      while (take(",")) parts.push(expression());
      if (!take(";") && at < tokens.length && !is("}")) throw new NotRead();
      return () => { for (const p of parts) p.get(); };
    };
    const all = (body) => {
      for (const s of body) {
        const r = s();
        if (r !== undefined) return r;
      }
    };
    const program = [];
    while (at < tokens.length) program.push(statement());
    return all(program)?.value;
  }

  // ---- Links, forms and copying ----

  window.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const path = event.composedPath();
    const link = path.find((n) => n instanceof Element && n.localName === "a" && n.hasAttribute("href"));
    if (link !== undefined) {
      const href = link.getAttribute("href").trim();
      if (/^javascript:/i.test(href)) {
        event.preventDefault();
        run(href.slice("javascript:".length), window, event);
      } else if (/^https:/i.test(href) || href.startsWith("//")) {
        event.preventDefault();
        void lobby?.openLink(new URL(href, "https://x/").href);
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(href)) event.preventDefault();
      return;
    }
    // A microapp's page may submit no form, so its browser never says "submit": it is said here, as a page that
    // handles its own forms expects. Enter in a field presses the form's button, so it comes here too.
    const button = path.find((n) => n instanceof HTMLButtonElement || n instanceof HTMLInputElement);
    if (button?.form && ["submit", "image"].includes(button.type) && !button.disabled) {
      event.preventDefault();
      submit(button.form, button);
    }
  });
  window.addEventListener("keydown", (event) => {
    const field = event.composedPath()[0];
    if (event.key !== "Enter" || event.defaultPrevented || event.isComposing || !(field instanceof HTMLInputElement) || !field.form) return;
    if (["button", "submit", "reset", "image", "checkbox", "radio", "file", "color", "range"].includes(field.type)) return;
    // With no button, Enter submits a form that has one text field.
    const own = [...field.form.elements];
    if (own.some((e) => ["submit", "image"].includes(e.type)) || own.filter((e) => e instanceof HTMLInputElement && e.type !== "hidden").length > 1) return;
    event.preventDefault();
    submit(field.form, null);
  });
  function submit(form, submitter) {
    if (!form.noValidate && !submitter?.formNoValidate && !form.reportValidity()) return;
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
  }
  HTMLFormElement.prototype.requestSubmit = function (submitter = null) { submit(this, submitter); };

  window.open = (url) => {
    try {
      const { href, protocol } = new URL(url);
      if (protocol === "https:") void lobby?.openLink(href);
    } catch {
      // Not an address: nothing opens.
    }
    return null;
  };

  const writeText = async (text) => {
    const area = document.createElement("textarea");
    area.value = String(text);
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    const before = document.activeElement;
    // While a dialog is open nothing outside it can be selected.
    (before?.closest?.("dialog[open]") ?? [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.body).append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    before?.focus?.({ preventScroll: true });
    if (!ok) throw new DOMException("Copying was refused.", "NotAllowedError");
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

  // ---- What the page keeps ----

  // A microapp's page has no localStorage. This one is held in memory and saved whole in the microapp's own state.
  const LOCAL = "artifact.localStorage";
  const SHARED = "artifact.storage";
  function storage(save) {
    const kept = new Map();
    const methods = {
      getItem: (k) => kept.get(String(k)) ?? null,
      setItem: (k, v) => { kept.set(String(k), String(v)); save(kept); },
      removeItem: (k) => { if (kept.delete(String(k))) save(kept); },
      clear: () => { kept.clear(); save(kept); },
      key: (i) => [...kept.keys()][i] ?? null,
    };
    const area = new Proxy(Object.create(null), {
      get: (_, k) => typeof k === "symbol" ? undefined : k === "length" ? kept.size : Object.hasOwn(methods, k) ? methods[k] : kept.get(k),
      set: (_, k, v) => { methods.setItem(k, v); return true; },
      deleteProperty: (_, k) => { methods.removeItem(k); return true; },
      has: (_, k) => k in methods || kept.has(k),
      ownKeys: () => [...kept.keys()],
      getOwnPropertyDescriptor: (_, k) => kept.has(k) ? { value: kept.get(k), enumerable: true, configurable: true, writable: true } : undefined,
    });
    return { kept, area };
  }
  const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
  let timer;
  const saveLocal = () => {
    clearTimeout(timer);
    timer = undefined;
    lobby?.state.set(LOCAL, Object.fromEntries(local.kept)).catch((error) => console.warn("Lobby could not save this page's data:", error));
  };
  const local = storage(() => { timer ??= setTimeout(saveLocal, 150); });
  window.addEventListener("pagehide", () => { if (timer !== undefined) saveLocal(); });
  Object.defineProperty(window, "localStorage", { configurable: true, value: local.area });
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: storage(() => undefined).area });

  // window.storage, which artifacts made in a chat keep their data with. Everything is this person's own: nothing here
  // is shared with other people, whatever `shared` says.
  let shelf = {};
  const keep = async () => { await lobby?.state.set(SHARED, shelf); };
  window.storage = {
    get: async (key, shared = false) => Object.hasOwn(shelf, key) ? { key, value: shelf[key], shared } : null,
    set: async (key, value, shared = false) => { shelf = { ...shelf, [key]: value }; await keep(); return { key, value, shared }; },
    delete: async (key, shared = false) => {
      const deleted = Object.hasOwn(shelf, key);
      const { [key]: _, ...rest } = shelf;
      shelf = rest;
      await keep();
      return { key, deleted, shared };
    },
    list: async (prefix = "", shared = false) => ({ keys: Object.keys(shelf).filter((k) => k.startsWith(prefix)), prefix, shared }),
  };

  // ---- Claude ----

  // A question to Claude is one read-only task on the person's own agent, under the agent-read permission.
  const failure = (code, message) => Object.assign(new Error(message), { code });
  async function ask(prompt, { onText, signal } = {}) {
    if (signal?.aborted) throw failure("aborted", "Stopped.");
    let task;
    let last = -1;
    let text = "";
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });
    const onEvent = (e) => {
      if (e.type === "done") return settle(e);
      // The message with the highest number is the answer; the ones before it say what the agent is doing.
      if (e.message > last) { last = e.message; text = ""; }
      text += e.text;
      onText?.({ text, delta: e.text });
    };
    const start = () => lobby.agent.run({ prompt, mode: "read-only" }, onEvent);
    task = await start();
    if (!task.ok && navigator.userActivation?.isActive && await lobby.permissions.request("agent-read")) task = await start();
    if (!task.ok) throw failure("not_granted", task.reason);
    const stop = () => void lobby.agent.cancel(task.taskId);
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop, { once: true });
    const end = await done;
    signal?.removeEventListener("abort", stop);
    if (end.outcome === "cancelled") throw Object.assign(failure("aborted", "Stopped."), { text });
    if (end.outcome !== "completed") throw Object.assign(failure("failed", end.reason ?? "The task failed."), { text });
    return text.trim();
  }
  const wordsOf = (content) => typeof content === "string" ? content
    : (content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const promptOf = (messages, system) => {
    const lines = ["Answer from what is below alone. Do not use any tool. Reply with the answer and nothing before or after it."];
    if (system) lines.push(wordsOf(system));
    if (messages.length === 1) lines.push(wordsOf(messages[0].content));
    else for (const m of messages) lines.push(`${m.role === "assistant" ? "You" : "Person"}: ${wordsOf(m.content)}`);
    return lines.join("\n\n");
  };
  const asMessages = (input) => typeof input === "string" ? [{ role: "user", content: input }] : input;
  const sample = async (input, opts = {}) => {
    if (opts.tools?.length || opts.images?.length) throw failure("not_supported", "Lobby can't pass tools or images to Claude from an artifact.");
    return { text: await ask(promptOf(asMessages(input)), opts), truncated: false };
  };
  sample.json = async (input, opts = {}) => {
    const { text } = await sample([...asMessages(input).slice(0, -1), { role: "user", content: `${wordsOf(asMessages(input).at(-1).content)}\n\nReply with JSON only.` }], opts);
    const body = /```(?:json)?\s*([^]*?)```/.exec(text)?.[1] ?? text;
    return JSON.parse(body);
  };
  sample.limits = async () => ({ images: false, webSearch: false });
  window.claude = {
    use: async (name) => name === "sample" && lobby ? sample : null,
    complete: async (input) => (await sample(input)).text,
  };
  // An artifact made in a chat asks Claude at the API's own address, which claude.ai answers for it.
  const fetchOwn = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input);
    if (!/^https:\/\/api\.anthropic\.com\/v1\/messages\b/.test(url)) return fetchOwn(input, init);
    try {
      const body = JSON.parse(init?.body ?? "{}");
      const text = await ask(promptOf(body.messages ?? [], body.system), { signal: init?.signal });
      return Response.json({ type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] });
    } catch (error) {
      return Response.json({ type: "error", error: { type: "api_error", message: error.message } }, { status: 503 });
    }
  };

  // ---- Running the page's scripts ----

  // The page's scripts wait, as <script type="text/lobby-held">, until what the page kept has been read, since
  // localStorage answers at once. They then run in their order, and the page is told it has loaded, as if just now.
  let ready = "loading";
  Object.defineProperty(document, "readyState", { configurable: true, get: () => ready });
  const become = (state) => {
    ready = state;
    document.dispatchEvent(new Event("readystatechange"));
  };
  const loaded = new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
  const read = (key) => lobby ? lobby.state.get(key).catch(() => undefined) : Promise.resolve(undefined);
  const runHeld = (held) => new Promise((resolve) => {
    const script = document.createElement("script");
    for (const { name, value } of held.attributes) {
      if (name === "data-lobby-type") script.type = value;
      else if (name === "data-lobby-src") script.src = value;
      else if (name !== "type") setAttribute.call(script, name, value);
    }
    script.async = false;
    script.onload = script.onerror = () => resolve();
    held.replaceWith(script);
  });
  void (async () => {
    const [mine, shelved] = await Promise.all([read(LOCAL), read(SHARED), loaded]);
    for (const [k, v] of Object.entries(plain(mine))) local.kept.set(k, String(v));
    shelf = plain(shelved);
    const held = [...document.querySelectorAll('script[type="text/lobby-held"]')];
    const late = (s) => s.dataset.lobbyType === "module" || s.hasAttribute("defer");
    for (const s of [...held.filter((x) => !late(x)), ...held.filter(late)]) await runHeld(s);
    become("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    become("complete");
    window.dispatchEvent(new Event("load"));
  })();
})();
