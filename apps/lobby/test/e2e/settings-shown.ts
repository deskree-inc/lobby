// The settings view takes a pointer click only once it is on screen. It is made hidden and drawn there, so its heading
// exists before the main process shows it; a click sent in that gap lands on the document itself, not on the control
// under it, and is lost. Under load the gap is long enough for a test's click to land in it. Run in the view's page,
// this is true once the page has been told it is shown and has drawn two frames since, which a hidden page never does.
export const SHOWN = `(async () => {
  if (!document.documentElement.classList.contains("is-shown") || !document.querySelector(".s-content h1")) return false;
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return true;
})()`;
