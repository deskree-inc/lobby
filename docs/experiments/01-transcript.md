Result: PENDING (needs a run during a live call)

# Experiment 1: the meeting transcript

**Question (spec section 7):** Can a Claude Code program launched by Lobby read Claude's meeting transcript, how live is it, and what does following it cost?

**Pass:** "Lines arrive within a delay that makes a private prompt still useful, at a cost inside the hourly cap."

**If it fails:** the fallbacks in spec section 6.10, in order.

Kit: `experiments/01-transcript/` (`probe.mjs`, `follow.mjs`, `README.md`). Captured output stays in the git-ignored `captured/` folder. Write only numbers and a judgement below, never transcript lines, names or prompt text.

## To fill in after a run during a live call

- Date and `claude --version`:
- Did the probe find the meeting tools (yes or no, and their names)?
- Delay for marker 1 (seconds):
- Delay for marker 2 (seconds):
- Delay for marker 3 (seconds):
- Runs per hour:
- Cost per run (USD, mean of `total_cost_usd`):
- Is that delay still useful for a private prompt? (the product owner's judgement):
- Result line: change line 1 to `Result: PASS` or `Result: FAIL` once the above is filled in.
