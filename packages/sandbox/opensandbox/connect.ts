import type { Sandbox } from "../interface.ts";
import type { ConnectOptions } from "../factory.ts";
import { OpenSandbox } from "./sandbox.ts";
import type { OpenSandboxState } from "./state.ts";

function isNotFound(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("not found") || message.includes("404");
}

export async function connectOpenSandbox(
  state: OpenSandboxState,
  options?: ConnectOptions,
): Promise<Sandbox> {
  const env = {
    ...options?.env,
    ...(options?.githubToken ? { GITHUB_TOKEN: options.githubToken } : {}),
  };

  if (state.sandboxId) {
    try {
      return await OpenSandbox.connect({
        state,
        env,
        hooks: options?.hooks,
        timeout: options?.timeout,
      });
    } catch (error) {
      if (!options?.createIfMissing || !isNotFound(error)) {
        throw error;
      }
    }
  }

  return OpenSandbox.create({
    state: { ...state, sandboxId: undefined, expiresAt: undefined },
    env,
    hooks: options?.hooks,
    timeout: options?.timeout,
    vcpus: options?.vcpus,
  });
}
