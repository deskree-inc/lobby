// Loaded first, as a classic script, so it sees every policy violation of this page.
window.probeWatching = true;
window.probeViolations = [];
addEventListener("securitypolicyviolation", (e) => {
  window.probeViolations.push(e.effectiveDirective + " " + e.blockedURI);
});
