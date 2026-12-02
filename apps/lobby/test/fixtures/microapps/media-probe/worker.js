// A dedicated worker the test starts from the full page. It fetches each address it is sent and reports the outcome,
// with every policy violation it has seen, so a refusal by the page's policy can be told from one by Lobby's guard.
const violations = [];
self.addEventListener("securitypolicyviolation", (e) => violations.push(`${e.effectiveDirective} ${e.blockedURI}`));

self.onmessage = (e) => {
  fetch(e.data).then((r) => ({ ok: true, status: r.status }), (error) => ({ ok: false, error: error.name }))
    .then((outcome) => self.postMessage({ ...outcome, violations: [...violations] }));
};
