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
export const BOARD_SHOW_HOME = "board:show-home" as const;
export const BOARD_PREPARE_SETTINGS = "board:prepare-settings" as const;
export const BOARD_MOVE_TAB = "board:move-tab" as const;
export const BOARD_OPEN_BEHIND = "board:open-behind" as const;
export const BOARD_SPLIT_HOVER = "board:split-hover" as const;
export const BOARD_SPLIT_DROP = "board:split-drop" as const;
export const BOARD_SPLIT_RATIO = "board:split-ratio" as const;
export const BOARD_SEPARATE = "board:separate" as const;
export const BOARD_HOME_MENU = "board:home-menu" as const;
export const BOARD_EDIT_LAYOUT = "board:edit-layout" as const;
export const BOARD_USAGE = "board:usage" as const;
export const BOARD_CHROME = "board:chrome" as const;
export const BOARD_FULL_SCREEN = "board:full-screen" as const;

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
export const SETTINGS_CHROME = "settings:chrome" as const;
export const SETTINGS_TABS = "settings:tabs" as const;
export const SETTINGS_OPEN_TAB = "settings:open-tab" as const;
export const SETTINGS_CLOSE_TAB = "settings:close-tab" as const;
export const SETTINGS_SEPARATE = "settings:separate" as const;
export const SETTINGS_TABS_CHANGED = "settings:tabs-changed" as const;   // main to the settings view: a push, never registered
export const SETTINGS_READY = "settings:ready" as const;      // the page has laid itself out: the view may be shown
export const SETTINGS_SHOWN = "settings:shown" as const;      // main to the settings view: a push, never registered; it is on screen
export const SETTINGS_FULL_SCREEN = "settings:full-screen" as const;   // main to the settings view: a push, never registered
// The settings view's calls for microapps, importing, drafts and the lobby command (stage 3 Task 63), registered for
// the settings caller only, beside the two above.
export const SETTINGS_SET_CAP = "settings:set-cap" as const;
export const SETTINGS_CHOOSE_FOLDER_FOR = "settings:choose-folder-for" as const;
export const SETTINGS_FORGET_ALWAYS_RUN = "settings:forget-always-run" as const;
export const SETTINGS_CHOOSE_FOLDER_TO_IMPORT = "settings:choose-folder-to-import" as const;
export const SETTINGS_IMPORT_DROPPED_FOLDER = "settings:import-dropped-folder" as const;
export const SETTINGS_IMPORT_GIT = "settings:import-git" as const;
export const SETTINGS_APPROVE_IMPORT = "settings:approve-import" as const;
export const SETTINGS_DISCARD_IMPORT = "settings:discard-import" as const;
export const SETTINGS_CHECK_FOR_UPDATE = "settings:check-for-update" as const;
export const SETTINGS_REMOVE_MICROAPP = "settings:remove-microapp" as const;
export const SETTINGS_START_DRAFT = "settings:start-draft" as const;
export const SETTINGS_STAGE_DRAFT = "settings:stage-draft" as const;
export const SETTINGS_LAUNCHER_STATUS = "settings:launcher-status" as const;
export const SETTINGS_INSTALL_LAUNCHER = "settings:install-launcher" as const;
export const SETTINGS_REMOVE_LAUNCHER = "settings:remove-launcher" as const;
export const SETTINGS_MICROAPPS_CHANGED = "settings:microapps-changed" as const;   // main to the settings view: a push, never registered
