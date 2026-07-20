import {
  ConnectionConfig,
  Sandbox as OpenSandboxSDK,
} from "@alibaba-group/opensandbox";
import type { Dirent } from "fs";
import { posix } from "node:path";
import type {
  ExecResult,
  Sandbox,
  SandboxHooks,
  SandboxStats,
} from "../interface.ts";
import type { OpenSandboxState } from "./state.ts";

const DEFAULT_WORKING_DIRECTORY = "/tmp/open-agents";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function connectionConfig(): ConnectionConfig {
  return new ConnectionConfig({
    domain: process.env.OPEN_SANDBOX_DOMAIN ?? "localhost:8080",
    apiKey: process.env.OPEN_SANDBOX_API_KEY,
    protocol: process.env.OPEN_SANDBOX_PROTOCOL === "https" ? "https" : "http",
    useServerProxy: true,
    requestTimeoutSeconds: 120,
  });
}

function outputText(messages: Array<{ text: string }>): string {
  return messages.map((message) => message.text).join("");
}

function toStats(info: {
  type?: string;
  size?: number;
  modifiedAt?: Date;
}): SandboxStats {
  return {
    isDirectory: () => info.type === "directory",
    isFile: () => info.type === "file",
    size: info.size ?? 0,
    mtimeMs: info.modifiedAt?.getTime() ?? 0,
  };
}

function toDirent(path: string, type?: string): Dirent {
  const name = posix.basename(path) || path;
  return {
    name,
    parentPath: path.slice(0, Math.max(0, path.length - name.length - 1)),
    path: path.slice(0, Math.max(0, path.length - name.length - 1)),
    isFile: () => type === "file",
    isDirectory: () => type === "directory",
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isSymbolicLink: () => type === "symlink",
    isFIFO: () => false,
    isSocket: () => false,
  } as Dirent;
}

export class OpenSandbox implements Sandbox {
  readonly type = "cloud" as const;
  readonly workingDirectory = DEFAULT_WORKING_DIRECTORY;
  readonly environmentDetails =
    "This workspace runs in a self-hosted OpenSandbox container.";

  private constructor(
    private readonly sdk: OpenSandboxSDK,
    private readonly state: OpenSandboxState,
    readonly env?: Record<string, string>,
    readonly hooks?: SandboxHooks,
    readonly currentBranch?: string,
    readonly timeout?: number,
  ) {}

  static async create(options: {
    state: OpenSandboxState;
    env?: Record<string, string>;
    hooks?: SandboxHooks;
    timeout?: number;
    vcpus?: number;
  }): Promise<OpenSandbox> {
    const timeout = options.timeout ?? 5 * 60 * 1000;
    const memory =
      process.env.OPEN_SANDBOX_MEMORY_LIMIT ??
      (options.vcpus && options.vcpus > 1 ? "2Gi" : "1Gi");
    const sdk = await OpenSandboxSDK.create({
      connectionConfig: connectionConfig(),
      image: process.env.OPEN_SANDBOX_IMAGE ?? "node:24-bookworm",
      timeoutSeconds: Math.max(60, Math.ceil(timeout / 1000)),
      env: options.env,
      metadata: { application: "open-agents" },
      resource: {
        cpu: process.env.OPEN_SANDBOX_CPU_LIMIT ?? "1",
        memory,
      },
      resourceRequests: {
        cpu: process.env.OPEN_SANDBOX_CPU_REQUEST ?? "50m",
        memory: process.env.OPEN_SANDBOX_MEMORY_REQUEST ?? "128Mi",
      },
      readyTimeoutSeconds: 180,
    });

    const info = await sdk.getInfo();
    const state: OpenSandboxState = {
      ...options.state,
      sandboxId: sdk.id,
      expiresAt: info.expiresAt?.getTime(),
    };
    const sandbox = new OpenSandbox(
      sdk,
      state,
      options.env,
      options.hooks,
      undefined,
      timeout,
    );
    try {
      await sandbox.prepareWorkspace(options.state.source);
      await options.hooks?.afterStart?.(sandbox);
      return sandbox;
    } catch (error) {
      await sdk.kill().catch(() => undefined);
      await sdk.close().catch(() => undefined);
      throw error;
    }
  }

  static async connect(options: {
    state: OpenSandboxState;
    env?: Record<string, string>;
    hooks?: SandboxHooks;
    timeout?: number;
  }): Promise<OpenSandbox> {
    if (!options.state.sandboxId) {
      throw new Error("OpenSandbox sandboxId is required to reconnect");
    }
    const sdk = await OpenSandboxSDK.connect({
      connectionConfig: connectionConfig(),
      sandboxId: options.state.sandboxId,
      readyTimeoutSeconds: 120,
    });
    const info = await sdk.getInfo();
    return new OpenSandbox(
      sdk,
      {
        ...options.state,
        expiresAt: info.expiresAt?.getTime(),
      },
      options.env,
      options.hooks,
      undefined,
      options.timeout,
    );
  }

  private async prepareWorkspace(source?: OpenSandboxState["source"]) {
    await this.mkdir(this.workingDirectory, { recursive: true });
    if (!source) {
      await this.exec("git init", this.workingDirectory, 30_000);
      return;
    }

    const branch = source.branch ? `--branch ${shellQuote(source.branch)}` : "";
    const auth = this.env?.GITHUB_TOKEN
      ? '-c http.extraHeader="AUTHORIZATION: bearer $GITHUB_TOKEN"'
      : "";
    const clone = await this.exec(
      `git ${auth} clone ${branch} ${shellQuote(source.repo)} ${shellQuote(this.workingDirectory)}`,
      "/",
      180_000,
    );
    if (!clone.success) {
      throw new Error(`Failed to clone repository: ${clone.stderr}`);
    }
    if (source.newBranch) {
      const checkout = await this.exec(
        `git checkout -b ${shellQuote(source.newBranch)}`,
        this.workingDirectory,
        30_000,
      );
      if (!checkout.success) {
        throw new Error(`Failed to create branch: ${checkout.stderr}`);
      }
    }
  }

  async readFile(path: string, _encoding: "utf-8"): Promise<string> {
    return this.sdk.files.readFile(path, { encoding: "utf-8" });
  }

  async readFileBuffer(path: string): Promise<Buffer> {
    return Buffer.from(await this.sdk.files.readBytes(path));
  }

  async writeFile(
    path: string,
    content: string,
    _encoding: "utf-8",
  ): Promise<void> {
    await this.sdk.files.writeFiles([{ path, data: content }]);
  }

  async stat(path: string): Promise<SandboxStats> {
    const info = (await this.sdk.files.getFileInfo([path]))[path];
    if (!info) {
      throw new Error(`ENOENT: no such file or directory, stat '${path}'`);
    }
    return toStats(info);
  }

  async access(path: string): Promise<void> {
    await this.stat(path);
  }

  async mkdir(path: string, _options?: { recursive?: boolean }): Promise<void> {
    await this.sdk.files.createDirectories([{ path }]);
  }

  async readdir(
    path: string,
    _options: { withFileTypes: true },
  ): Promise<Dirent[]> {
    const entries = await this.sdk.files.listDirectory({ path, depth: 1 });
    return entries
      .filter((entry) => entry.path !== path)
      .map((entry) => toDirent(entry.path, entry.type));
  }

  async exec(
    command: string,
    cwd: string,
    timeoutMs: number,
    options?: { signal?: AbortSignal },
  ): Promise<ExecResult> {
    const execution = await this.sdk.commands.run(
      command,
      {
        workingDirectory: cwd,
        timeoutSeconds: Math.max(1, Math.ceil(timeoutMs / 1000)),
        envs: this.env,
      },
      undefined,
      options?.signal,
    );
    const stdout = outputText(execution.logs.stdout);
    const stderr = outputText(execution.logs.stderr);
    const exitCode = execution.exitCode ?? (execution.error ? 1 : 0);
    return {
      success: exitCode === 0,
      exitCode,
      stdout,
      stderr,
      truncated: false,
    };
  }

  async execDetached(
    command: string,
    cwd: string,
  ): Promise<{ commandId: string }> {
    const execution = await this.sdk.commands.run(command, {
      workingDirectory: cwd,
      background: true,
      envs: this.env,
    });
    if (!execution.id) {
      throw new Error("OpenSandbox did not return a background command ID");
    }
    return { commandId: execution.id };
  }

  domain(port: number): string {
    const domain =
      process.env.OPEN_SANDBOX_PUBLIC_DOMAIN ??
      process.env.OPEN_SANDBOX_DOMAIN ??
      "localhost:8080";
    const protocol =
      process.env.OPEN_SANDBOX_PUBLIC_PROTOCOL ??
      process.env.OPEN_SANDBOX_PROTOCOL ??
      "http";
    return `${protocol}://${domain}/v1/sandboxes/${this.sdk.id}/proxy/${port}`;
  }

  async stop(): Promise<void> {
    await this.hooks?.beforeStop?.(this);
    await this.sdk.kill();
    await this.sdk.close();
  }

  async extendTimeout(additionalMs: number): Promise<{ expiresAt: number }> {
    const currentExpiry = this.state.expiresAt ?? Date.now();
    const timeoutSeconds = Math.max(
      60,
      Math.ceil((currentExpiry - Date.now() + additionalMs) / 1000),
    );
    const result = await this.sdk.renew(timeoutSeconds);
    const expiresAt =
      result.expiresAt?.getTime() ?? Date.now() + timeoutSeconds * 1000;
    this.state.expiresAt = expiresAt;
    await this.hooks?.onTimeoutExtended?.(this, additionalMs);
    return { expiresAt };
  }

  getState(): { type: "opensandbox" } & OpenSandboxState {
    return { type: "opensandbox", ...this.state };
  }
}
