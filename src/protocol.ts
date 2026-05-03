/** NovaFlow message envelope (no legacy extension keys). */
export const PAGE_MSG_NS = "__novaflow_v1" as const;

/** Diagnostic log relay from page-world (where WA Web hijacks console) → content script. */
export const LOG_MSG_NS = "__novaflow_log_v1" as const;
export interface LogEnvelope {
  ns: typeof LOG_MSG_NS;
  level: "log" | "error";
  args: unknown[];
}

export type PageRequest =
  | { type: "ping" }
  | { type: "waitReady"; timeoutMs?: number }
  | { type: "getLoginState" }
  | { type: "listGroups" }
  | { type: "getParticipants"; groupId: string; includeAdmins?: boolean }
  | { type: "sendText"; wid: string; text: string };

export type PageResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface BridgeEnvelope {
  ns: typeof PAGE_MSG_NS;
  id: string;
  req?: PageRequest;
  res?: PageResponse;
}
