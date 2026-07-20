import type { Source } from "../types.ts";

export interface OpenSandboxState {
  /** OpenSandbox runtime identifier used to reconnect to a live sandbox. */
  sandboxId?: string;
  /** Source repository used when creating a fresh sandbox. */
  source?: Source;
  /** Timestamp (ms) when OpenSandbox will expire the runtime. */
  expiresAt?: number;
}
