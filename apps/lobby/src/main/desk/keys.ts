// Keys cross between computers as USB HID usage numbers (page 7), which name a place on the keyboard and not a letter:
// each computer types with its own keyboard layout. Lobby's own programs turn them into what their system uses.
const CTRL_L = 0xe0, ALT_L = 0xe2, META_L = 0xe3, CTRL_R = 0xe4, ALT_R = 0xe6, META_R = 0xe7, ESCAPE = 0x29;
const SWAPPED = new Map([[CTRL_L, META_L], [META_L, CTRL_L], [CTRL_R, META_R], [META_R, CTRL_R]]);

export const isKey = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 3 && (value as number) <= 0xe7;

// Between a Mac and another system, ⌘ and Ctrl trade places, so ⌘C on a Mac's keyboard copies on Windows too.
export const swapped = (key: number): number => SWAPPED.get(key) ?? key;

// Ctrl, Alt (Option) and Escape held together bring the mouse and keyboard home, wherever they are.
export const isWayHome = (held: ReadonlySet<number>): boolean =>
  held.has(ESCAPE) && (held.has(CTRL_L) || held.has(CTRL_R)) && (held.has(ALT_L) || held.has(ALT_R));
