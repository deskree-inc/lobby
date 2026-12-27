// IPC channel names shared by the main process, the preload and the renderer.
// A task is one turn of a session (plan Task 12).
export const HARNESS_STATUS = "harness:status" as const;
export const HARNESS_CONNECT = "harness:connect" as const;
export const HARNESS_DISCONNECT = "harness:disconnect" as const;
export const PERMISSION_REQUEST = "permission:request" as const;
export const PERMISSION_ANSWER = "permission:answer" as const;
// The task view's calls (plan Task 13), registered for the tasks caller only, beside PERMISSION_ANSWER above.
// PERMISSION_REQUEST is its push, never registered.
export const PERMISSION_PENDING = "permission:pending" as const;
export const TASKS_CLOSE = "tasks:close" as const;
export const CONFIG_TASK_MODEL = "config:task-model" as const;
export const CONFIG_SET_TASK_MODEL = "config:set-task-model" as const;
export const CONFIG_TASK_AGENT = "config:task-agent" as const;
export const CONFIG_SET_TASK_AGENT = "config:set-task-agent" as const;
export const SETTINGS_AGENT_PAGE = "settings:agent-page" as const; // an agent's install page, in the browser
export const CONFIG_TASK_CHOICES = "config:task-choices" as const;
export const CONFIG_SET_TASK_CHOICE = "config:set-task-choice" as const;

// The board's own calls (widget board plan Task 24), registered for the board caller only.
export const BOARD_RUN = "board:run" as const;
export const BOARD_CHANGED = "board:changed" as const;
export const BOARD_MICROAPPS = "board:microapps" as const;
export const BOARD_OPEN_SETTINGS = "board:open-settings" as const;
export const BOARD_COMMUNITY = "board:community" as const;              // the Community list (ADR 0056), read when asked
export const BOARD_COMMUNITY_ADD = "board:community-add" as const;      // Settings, on the review of a Community app
export const BOARD_COMMUNITY_HERE = "board:community-here" as const;    // what is ready on this computer (ADR 0098): four yeses or noes and Lobby's version
export const BOARD_COMMUNITY_REQUEST = "board:community-request" as const;   // a request for an app, with Lobby's guide, to the clipboard
// Making an app (ADR 0104): what is being made and by which agent, and what the person presses. The page gives their words
// or an app's number, and nothing else.
export const BOARD_MAKING = "board:making" as const;
export const BOARD_MAKING_START = "board:making-start" as const;
export const BOARD_MAKING_CHANGE = "board:making-change" as const;
export const BOARD_MAKING_FIX = "board:making-fix" as const;
export const BOARD_MAKING_RETRY = "board:making-retry" as const;
export const BOARD_MAKING_STOP = "board:making-stop" as const;
export const BOARD_MAKING_DELETE = "board:making-delete" as const;
export const BOARD_MAKING_TRY = "board:making-try" as const;            // the app in a window of its own, where nothing is kept
export const BOARD_MAKING_ADD = "board:making-add" as const;            // Settings, on its review
export const BOARD_MAKING_AGENT = "board:making-agent" as const;        // Settings, on Agents
export const BOARD_MAKING_CHANGED = "board:making-changed" as const;    // main to the board: a push, never registered
export const BOARD_OPEN_COMMUNITY = "board:open-community" as const;    // main to the board: a push, never registered (ADR 0057)
export const BOARD_GO_HOME = "board:go-home" as const;                  // main to the board: Home in settings' bar; a push, never registered
export const BOARD_COMMUNITY_TAB = "board:community-tab" as const;      // where the Community tab is, or null when closed, for settings' bar
export const BOARD_DOCS = "board:docs" as const;                        // the Docs tab's text (ADR 0062), read when asked
export const BOARD_DOCS_COPY = "board:docs-copy" as const;              // that same text, to the clipboard
export const BOARD_DOCS_TAB = "board:docs-tab" as const;                // where the Docs tab is, or null when closed, for settings' bar
export const BOARD_OPEN_DOCS = "board:open-docs" as const;              // main to the board, with true to open it or false to close it: a push, never registered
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
export const BOARD_EDITING = "board:editing" as const;
export const BOARD_EDIT_LAYOUT = "board:edit-layout" as const;
export const BOARD_CHROME = "board:chrome" as const;
export const BOARD_FULL_SCREEN = "board:full-screen" as const;
export const BOARD_PANEL_WIDTH = "board:panel-width" as const;                 // the side panels' width, dragged on Home
export const BOARD_PANEL_WIDTH_CHANGED = "board:panel-width-changed" as const; // main to the board: a push, never registered
export const BOARD_UPDATES = "board:updates" as const;                  // what has an update (ADR 0074), read when asked
export const BOARD_UPDATES_CHANGED = "board:updates-changed" as const;  // main to the board, with the new notice: a push, never registered
export const BOARD_OPEN_UPDATE = "board:open-update" as const;          // Settings, on Updates ("lobby") or on that microapp's page

// The library in a microapp's frame, registered for microapp callers only.
export const LOBBY_SESSIONS_READ = "lobby:sessions-read" as const;
export const LOBBY_SESSIONS_CHANGED = "lobby:sessions-changed" as const;
// Home back in front of the pages open over it: each widget's frame is told, so it reads again.
export const LOBBY_HOME_SHOWN = "lobby:home-shown" as const;
export const LOBBY_COPY_RESUME = "lobby:copy-resume" as const;
export const LOBBY_OPEN_SETTINGS = "lobby:open-settings" as const;
export const LOBBY_OPEN_PAGE = "lobby:open-page" as const;
export const LOBBY_SHOW_FOLDER = "lobby:show-folder" as const;
export const LOBBY_CHOOSE_FOLDER = "lobby:choose-folder" as const;
// window.lobby.folders (ADR 0094): files in a folder the person picked for the microapp.
export const LOBBY_FOLDERS_LIST = "lobby:folders-list" as const;
export const LOBBY_FOLDERS_PICK = "lobby:folders-pick" as const;
export const LOBBY_FOLDERS_ENTRIES = "lobby:folders-entries" as const;
export const LOBBY_FOLDERS_READ = "lobby:folders-read" as const;
export const LOBBY_FOLDERS_WRITE = "lobby:folders-write" as const;
export const LOBBY_FOLDERS_TRASH = "lobby:folders-trash" as const;
export const LOBBY_FOLDERS_MOVE = "lobby:folders-move" as const;
export const LOBBY_OPEN_LINK = "lobby:open-link" as const;
// One request to a program on this Mac, at a port the microapp declares in "local" and the person switched on.
export const LOBBY_LOCAL_FETCH = "lobby:local-fetch" as const;
// Main to a full page: what the fingers on the trackpad did over it that its own wheel events never say (ADR 0059).
// One TrackpadMoment, and nothing else.
export const LOBBY_TRACKPAD = "lobby:trackpad" as const;
export const LOBBY_STATE_GET = "lobby:state-get" as const;
export const LOBBY_STATE_SET = "lobby:state-set" as const;
export const LOBBY_STATE_REMOVE = "lobby:state-remove" as const;
export const LOBBY_STATE_KEYS = "lobby:state-keys" as const;
export const LOBBY_AGENT_RUN = "lobby:agent-run" as const;
export const LOBBY_AGENT_CANCEL = "lobby:agent-cancel" as const;
// A kept task's next turn, and closing its session (ADR 0068).
export const LOBBY_AGENT_FOLLOW_UP = "lobby:agent-follow-up" as const;
export const LOBBY_AGENT_END = "lobby:agent-end" as const;
export const LOBBY_AGENT_EVENT = "lobby:agent-event" as const;
export const LOBBY_COMMANDS_RUN = "lobby:commands-run" as const;
export const LOBBY_SESSIONS_PROJECTS = "lobby:sessions-projects" as const;
export const LOBBY_PERMISSIONS_REQUEST = "lobby:permissions-request" as const;
export const LOBBY_SERVERS_BOARD = "lobby:servers-board" as const;
export const LOBBY_SERVERS_START = "lobby:servers-start" as const;
export const LOBBY_SERVERS_STOP = "lobby:servers-stop" as const;
export const LOBBY_SERVERS_STOP_ALL = "lobby:servers-stop-all" as const;
export const LOBBY_TOOL_REGISTER = "lobby:tool-register" as const;
export const LOBBY_TOOL_UNREGISTER = "lobby:tool-unregister" as const;
export const LOBBY_TOOL_CALL = "lobby:tool-call" as const;
export const LOBBY_TOOL_RUN = "lobby:tool-run" as const;      // main to the microapp's frame: run one tool
export const LOBBY_TOOL_REPLY = "lobby:tool-reply" as const;
// Events between microapps (ADR 0068): a publish from the page, and each event main sends to the frames that hear it.
// Where the calling frame runs: "widget", "page", "background" or "host" (ADR 0068).
export const LOBBY_SURFACE = "lobby:surface" as const;
// The project the host chose when it opened the session, for host.js (ADR 0068).
export const LOBBY_HOST_PROJECT = "lobby:host-project" as const;
// One mouse and keyboard for several computers (ADR 0095), and main telling a microapp's frames its new status.
export const LOBBY_DESK_STATUS = "lobby:desk-status" as const;
export const LOBBY_DESK_CHANGED = "lobby:desk-changed" as const;
export const LOBBY_DESK_ADD = "lobby:desk-add" as const;
export const LOBBY_DESK_JOIN = "lobby:desk-join" as const;
export const LOBBY_DESK_TURN = "lobby:desk-turn" as const;
export const LOBBY_DESK_PLACE = "lobby:desk-place" as const;
export const LOBBY_DESK_CHANGE = "lobby:desk-change" as const;
export const LOBBY_DESK_REMOVE = "lobby:desk-remove" as const;
export const LOBBY_DESK_LEAVE = "lobby:desk-leave" as const;
export const LOBBY_DESK_CLIPBOARD = "lobby:desk-clipboard" as const;
export const LOBBY_DESK_ACCESS = "lobby:desk-access" as const;
// A notification a microapp shows, and main telling a microapp's frame it was woken (ADR 0068).
export const LOBBY_NOTIFY = "lobby:notify" as const;
// Speech turned into text on this Mac (ADR 0090), and main telling the frame that opened a stream what was said.
export const LOBBY_SPEECH_STATUS = "lobby:speech-status" as const;
export const LOBBY_SPEECH_PREPARE = "lobby:speech-prepare" as const;
export const LOBBY_SPEECH_OPEN = "lobby:speech-open" as const;
export const LOBBY_SPEECH_AUDIO = "lobby:speech-audio" as const;
export const LOBBY_SPEECH_TERMS = "lobby:speech-terms" as const;
export const LOBBY_SPEECH_CLOSE = "lobby:speech-close" as const;
export const LOBBY_SPEECH_EVENT = "lobby:speech-event" as const;
export const LOBBY_SPEECH_VOICE_STATUS = "lobby:speech-voice-status" as const;
export const LOBBY_SPEECH_VOICE_PREPARE = "lobby:speech-voice-prepare" as const;
export const LOBBY_SPEECH_SAY = "lobby:speech-say" as const;
export const LOBBY_SPEECH_HUSH = "lobby:speech-hush" as const;
export const LOBBY_WAKE = "lobby:wake" as const;
// A preview window for a declared local port (ADR 0068).
export const LOBBY_PREVIEW_OPEN = "lobby:preview-open" as const;
export const LOBBY_EVENTS_PUBLISH = "lobby:events-publish" as const;
export const LOBBY_EVENT = "lobby:event" as const;
// Shared sessions (stage 4 Task 90), refused from a host page's frame.
export const LOBBY_SHARED_OPEN = "lobby:shared-open" as const;
export const LOBBY_SHARED_CURRENT = "lobby:shared-current" as const;
export const LOBBY_SHARED_SEND = "lobby:shared-send" as const;
export const LOBBY_SHARED_LEAVE = "lobby:shared-leave" as const;
export const LOBBY_SHARED_COPY_INVITATION = "lobby:shared-copy-invitation" as const;
export const LOBBY_SHARED_JOIN = "lobby:shared-join" as const;   // ADR 0062: Lobby's join box, on the person's click
export const LOBBY_SHARED_EVENT = "lobby:shared-event" as const;  // main to the microapp's widget and page frames: a push

// The host page's own calls (stage 4 Task 89), registered through handleForHost for a host page's frame only.
export const LOBBY_HOST_STARTED = "lobby:host-started" as const;   // the host page to main: whether host.js ran without an error
export const LOBBY_HOST_PEOPLE = "lobby:host-people" as const;
export const LOBBY_HOST_SEND = "lobby:host-send" as const;
export const LOBBY_HOST_REMOVE = "lobby:host-remove" as const;
export const LOBBY_HOST_END = "lobby:host-end" as const;
export const LOBBY_HOST_EVENT = "lobby:host-event" as const;       // main to the session's host page: a push

// The settings view's calls (widget board plan Task 28b), registered for the settings caller only. The
// harness and config channels above are its too.
export const HARNESS_PLAN = "harness:plan" as const;
export const HARNESS_STATUS_CHANGED = "harness:status-changed" as const;
// "Let my agent operate Lobby" (Task 29, ADR 0021): the connector's switch for one harness.
export const AGENT_STATUS = "agent:status" as const;
export const AGENT_PLAN = "agent:plan" as const;
export const AGENT_CONNECT = "agent:connect" as const;
export const AGENT_DISCONNECT = "agent:disconnect" as const;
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
export const SETTINGS_USAGE = "settings:usage" as const;          // what each running microapp uses, read only when asked
export const SETTINGS_CHOOSE_FOLDER_FOR = "settings:choose-folder-for" as const;
export const SETTINGS_FORGET_ALWAYS_RUN = "settings:forget-always-run" as const;
export const SETTINGS_CHOOSE_FOLDER_TO_IMPORT = "settings:choose-folder-to-import" as const;
export const SETTINGS_IMPORT_DROPPED_FOLDER = "settings:import-dropped-folder" as const;
export const SETTINGS_CHOOSE_ARTIFACT = "settings:choose-artifact" as const;
export const SETTINGS_IMPORT_DROPPED_ARTIFACT = "settings:import-dropped-artifact" as const;
export const SETTINGS_IMPORT_ARTIFACT_LINK = "settings:import-artifact-link" as const;
export const SETTINGS_STOP_ARTIFACT_LINK = "settings:stop-artifact-link" as const;
export const SETTINGS_IMPORT_GIT = "settings:import-git" as const;
export const SETTINGS_OPEN_COMMUNITY = "settings:open-community" as const;   // the Community tab, in place of settings (ADR 0057)
export const SETTINGS_COMMUNITY_APP = "settings:community-app" as const;     // a Community app's name and folder, for its review
export const SETTINGS_COMMUNITY_PLACE = "settings:community-place" as const; // where the board's Community tab is among the apps' tabs, or null
export const SETTINGS_OPEN_DOCS = "settings:open-docs" as const;             // the Docs tab (ADR 0062), in place of settings
export const SETTINGS_DOCS_PLACE = "settings:docs-place" as const;           // where the board's Docs tab is among the apps' tabs, or null
export const SETTINGS_CLOSE_DOCS = "settings:close-docs" as const;           // its close button in settings' bar: settings stays
export const SETTINGS_HOME = "settings:home" as const;                       // Home in settings' bar: Home in front, settings closed
export const SETTINGS_APPROVE_IMPORT = "settings:approve-import" as const;
export const SETTINGS_DISCARD_IMPORT = "settings:discard-import" as const;
export const SETTINGS_CHECK_FOR_UPDATE = "settings:check-for-update" as const;
export const SETTINGS_UPDATE_ALL = "settings:update-all" as const;               // starts Update all in main (ADR 0078); takes nothing
export const SETTINGS_UPDATE_ALL_STATE = "settings:update-all-state" as const;   // where Update all is, or what it last did
export const SETTINGS_REMOVE_MICROAPP = "settings:remove-microapp" as const;
export const SETTINGS_STAGE_MAKING = "settings:stage-making" as const;       // an app made in Community, for its review (ADR 0104)
export const SETTINGS_MAKING_APP = "settings:making-app" as const;           // its name and whether it has an icon, while it is fetched
export const SETTINGS_LAUNCHER_STATUS = "settings:launcher-status" as const;
export const SETTINGS_INSTALL_LAUNCHER = "settings:install-launcher" as const;
export const SETTINGS_REMOVE_LAUNCHER = "settings:remove-launcher" as const;
export const SETTINGS_MICROAPPS_CHANGED = "settings:microapps-changed" as const;   // main to the settings view: a push, never registered
// The Privacy page's calls (widget board plan Task 113), registered for the settings caller only. None takes an argument.
export const SETTINGS_PRIVACY_CLEAR_SESSIONS = "settings:privacy-clear-sessions" as const;
export const SETTINGS_PRIVACY_CLEAR_OPENS = "settings:privacy-clear-opens" as const;
export const SETTINGS_PRIVACY_BACKUPS = "settings:privacy-backups" as const;
export const SETTINGS_PRIVACY_SHOW_BACKUPS = "settings:privacy-show-backups" as const;
export const SETTINGS_PRIVACY_SHOW_FOLDER = "settings:privacy-show-folder" as const;
export const SETTINGS_PANEL_WIDTH = "settings:panel-width" as const;          // the side panels' width, dragged in settings
export const SETTINGS_PANEL_WIDTH_CHANGED = "settings:panel-width-changed" as const; // main to the settings view: a push, never registered
// The Updates page's calls (ADR 0071), registered for the settings caller only. Only setAutomatic takes an argument.
export const SETTINGS_UPDATES = "settings:updates" as const;
export const SETTINGS_UPDATES_CHECK = "settings:updates-check" as const;
export const SETTINGS_UPDATES_INSTALL = "settings:updates-install" as const;
export const SETTINGS_UPDATES_SET_AUTOMATIC = "settings:updates-set-automatic" as const;
export const SETTINGS_UPDATES_RELEASES = "settings:updates-releases" as const;     // the releases page, in the browser
export const SETTINGS_UPDATES_CHANGED = "settings:updates-changed" as const;       // main to the settings view: a push, never registered
// Shared sessions in Lobby's own pages (stage 4 Task 93): the settings view's, registered for the settings caller only,
// and the board's, registered for the board caller only.
export const SETTINGS_SESSIONS_SETTINGS = "settings:sessions-settings" as const;
export const SETTINGS_SESSIONS_SET_SETTINGS = "settings:sessions-set-settings" as const;
export const SETTINGS_SESSIONS_READ_INVITATION = "settings:sessions-read-invitation" as const;
export const SETTINGS_SESSIONS_PENDING_INVITATION = "settings:sessions-pending-invitation" as const;   // Task 108
export const SETTINGS_SESSIONS_JOIN = "settings:sessions-join" as const;
export const SETTINGS_SESSIONS_LIST = "settings:sessions-list" as const;
export const SETTINGS_SESSIONS_COPY_INVITATION = "settings:sessions-copy-invitation" as const;
export const SETTINGS_SESSIONS_REMOVE = "settings:sessions-remove" as const;
export const SETTINGS_SESSIONS_LEAVE = "settings:sessions-leave" as const;
export const SETTINGS_SESSIONS_CHECK_RELAY = "settings:sessions-check-relay" as const;   // Task 115
export const SETTINGS_SESSIONS_JOIN_PENDING = "settings:sessions-join-pending" as const;   // Task 101
export const SETTINGS_MAKING_ADD = "settings:making-add" as const;         // main to the settings view: a push, never registered (ADR 0104)
export const SETTINGS_COMMUNITY_ADD = "settings:community-add" as const;   // main to the settings view: a push, never registered (ADR 0056)
export const SETTINGS_JOIN_STEP = "settings:join-step" as const;   // main to the settings view: a push, never registered (Task 101)
export const BOARD_SESSION = "board:session" as const;
export const BOARD_SESSION_COPY_INVITATION = "board:session-copy-invitation" as const;
export const BOARD_SESSION_REMOVE = "board:session-remove" as const;
export const BOARD_SESSION_LEAVE = "board:session-leave" as const;
// General settings (widget board plan Task 111), registered for the settings caller only.
// Settings › Components (ADR 0091): the list, Delete and Show in Finder; and a push when any of it changes.
export const SETTINGS_COMPONENTS = "settings:components" as const;
export const SETTINGS_COMPONENTS_REMOVE = "settings:components-remove" as const;
export const SETTINGS_COMPONENTS_SHOW_FOLDER = "settings:components-show-folder" as const;
export const SETTINGS_COMPONENTS_CHANGED = "settings:components-changed" as const;   // main to the settings view: a push, never registered
export const SETTINGS_GENERAL = "settings:general" as const;
export const SETTINGS_SET_GENERAL = "settings:set-general" as const;
