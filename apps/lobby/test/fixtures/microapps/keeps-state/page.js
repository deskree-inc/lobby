// Raises the counter by one on each click. Text only, never markup.
const count = document.querySelector(".count");
document.querySelector(".raise").addEventListener("click", () => {
  count.textContent = String(Number(count.textContent) + 1);
});
