// IPC channel names shared by the main process, the preload and the renderer.
// A task is one turn of a session (plan Task 12).
export const GLANCE_SNAPSHOT = "glance:snapshot" as const;
export const HARNESS_STATUS = "harness:status" as const;
export const HARNESS_CONNECT = "harness:connect" as const;
export const HARNESS_DISCONNECT = "harness:disconnect" as const;
export const SESSION_OPEN = "session:open" as const;
export const SESSION_CLOSE = "session:close" as const;
export const TASK_START = "task:start" as const;
export const TASK_EVENT = "task:event" as const;
export const TASK_CANCEL = "task:cancel" as const;
export const PERMISSION_REQUEST = "permission:request" as const;
export const PERMISSION_ANSWER = "permission:answer" as const;
export const CONFIG_TASK_MODEL = "config:task-model" as const;
export const CONFIG_SET_TASK_MODEL = "config:set-task-model" as const;

// The board's own calls (widget board plan Task 24), registered for the board caller only.
export const BOARD_RUN = "board:run" as const;
export const BOARD_CHANGED = "board:changed" as const;
export const BOARD_MICROAPPS = "board:microapps" as const;
export const BOARD_OPEN_SETTINGS = "board:open-settings" as const;
export const BOARD_SURFACE = "board:surface" as const;
export const BOARD_SURFACE_MENU = "board:surface-menu" as const;
export const BOARD_USAGE = "board:usage" as const;

// The library in a microapp's frame, registered for microapp callers only.
export const LOBBY_SESSIONS_READ = "lobby:sessions-read" as const;
export const LOBBY_SESSIONS_CHANGED = "lobby:sessions-changed" as const;
export const LOBBY_COPY_RESUME = "lobby:copy-resume" as const;
export const LOBBY_OPEN_SETTINGS = "lobby:open-settings" as const;
export const LOBBY_STATE_GET = "lobby:state-get" as const;
export const LOBBY_STATE_SET = "lobby:state-set" as const;
export const LOBBY_STATE_REMOVE = "lobby:state-remove" as const;
export const LOBBY_STATE_KEYS = "lobby:state-keys" as const;
export const LOBBY_AGENT_RUN = "lobby:agent-run" as const;
export const LOBBY_AGENT_CANCEL = "lobby:agent-cancel" as const;
export const LOBBY_AGENT_EVENT = "lobby:agent-event" as const;
export const LOBBY_COMMANDS_RUN = "lobby:commands-run" as const;
export const LOBBY_TOOL_REGISTER = "lobby:tool-register" as const;
export const LOBBY_TOOL_UNREGISTER = "lobby:tool-unregister" as const;
export const LOBBY_TOOL_CALL = "lobby:tool-call" as const;
export const LOBBY_TOOL_RUN = "lobby:tool-run" as const;      // main to the microapp's frame: run one tool
export const LOBBY_TOOL_REPLY = "lobby:tool-reply" as const;

// The settings view's calls (widget board plan Task 28b), registered for the settings caller only. The
// harness and config channels above are its too.
export const HARNESS_PLAN = "harness:plan" as const;
export const HARNESS_STATUS_CHANGED = "harness:status-changed" as const;
export const CONFIG_OPENED_DAYS = "config:opened-days" as const;
export const SETTINGS_MICROAPPS = "settings:microapps" as const;
export const SETTINGS_SET_PERMISSION = "settings:set-permission" as const;
export const SETTINGS_CLOSE = "settings:close" as const;
