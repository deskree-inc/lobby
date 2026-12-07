// Home's default card. The time redraws as each minute turns; the weekday, the date and the month when the day
// changes, which the same minute tick notices. It also redraws when Home is shown again, so a Mac woken past midnight,
// or a Home left hidden while its timers were slowed, catches up at once.
const weekday = document.getElementById("weekday");
const time = document.getElementById("time");
const date = document.getElementById("date");
const month = document.getElementById("month");
const HEADS = ["M", "T", "W", "T", "F", "S", "S"];
let shownDay = "";

function cell(text, className) {
  const c = document.createElement("span");
  if (text !== undefined) c.textContent = String(text);
  if (className) c.className = className;
  return c;
}

// The month, weeks starting on Monday: days before today faint, today circled.
function drawMonth(now) {
  const first = (new Date(now.getFullYear(), now.getMonth(), 1).getDay() + 6) % 7;
  const count = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  // The letters are for the eye: a screen reader hears each day with the month's own label.
  const cells = HEADS.map((h) => {
    const c = cell(h, "head");
    c.setAttribute("aria-hidden", "true");
    return c;
  });
  for (let i = 0; i < first; i++) cells.push(cell());
  for (let d = 1; d <= count; d++) {
    const c = cell(d, d === now.getDate() ? "today" : d < now.getDate() ? "past" : undefined);
    if (d === now.getDate()) c.setAttribute("aria-current", "date");
    cells.push(c);
  }
  month.setAttribute("aria-label", now.toLocaleDateString([], { month: "long", year: "numeric" }));
  month.replaceChildren(...cells);
}

let timer = 0;
function draw() {
  clearTimeout(timer);
  const now = new Date();
  time.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (now.toDateString() !== shownDay) {
    shownDay = now.toDateString();
    weekday.textContent = now.toLocaleDateString([], { weekday: "long" });
    date.textContent = now.toLocaleDateString([], { month: "long", day: "numeric" });
    drawMonth(now);
  }
  timer = setTimeout(draw, 60_000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) draw(); });
window.addEventListener("focus", draw);
draw();
