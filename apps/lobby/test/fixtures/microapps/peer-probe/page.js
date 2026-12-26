// The probe's helpers, which the test calls. Each reports an outcome or the error's name.
window.violations = [];
addEventListener("securitypolicyviolation", (e) => window.violations.push(`${e.effectiveDirective} ${e.blockedURI}`));

const failed = (e) => ({ ok: false, error: (e && e.name) || String(e) });
const within = (ms, promise) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject({ name: "Timeout" }), ms))]);

// WebTransport to the given address, and how far it got in five seconds.
window.transport = async (url) => {
  if (typeof WebTransport !== "function") return { ok: false, error: "NoWebTransport" };
  let wt;
  try {
    wt = new WebTransport(url);
    wt.closed.catch(() => undefined);
    await within(5000, wt.ready);
    return { ok: true };
  } catch (e) {
    return { ...failed(e), ...(e && e.source ? { source: e.source } : {}) };
  } finally {
    try {
      wt?.close();
    } catch {
      // Already closed.
    }
  }
};

// The control: a plain fetch, its status or the error's name.
window.control = (url) => fetch(url, { cache: "no-store" }).then((r) => ({ ok: true, status: r.status }), failed);

// hold answers only once the test calls release(), so a page loaded for it stays loaded while the test drives it.
let release;
window.release = () => release?.();
document.modelContext.registerTool({
  name: "hold",
  description: "Keeps the page loaded until the test releases it.",
  inputSchema: { type: "object" },
  execute: () => new Promise((resolve) => {
    release = () => resolve({ released: true });
  }),
});

document.body.dataset.done = "yes";
