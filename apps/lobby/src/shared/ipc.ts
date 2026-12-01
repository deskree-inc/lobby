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
