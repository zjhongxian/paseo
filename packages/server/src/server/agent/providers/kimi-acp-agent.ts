import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Logger } from "pino";

import { findExecutable } from "../../../executable-resolution/executable-resolution.js";
import { spawnProcess } from "../../../utils/spawn.js";
import { buildSelfNodeCommand } from "../../paseo-env.js";
import { sourceLoaderExecArgv } from "../../source-loader.js";
import { createProviderEnv } from "../provider-launch-config.js";
import { discoverKimiDesktop, kimiDesktopUnavailable } from "./kimi-desktop.js";
import type { AgentModelDefinition } from "../agent-sdk-types.js";
import {
  type ACPCatalogModelResolverContext,
  deriveSelectorOptions,
  findSelectConfigOption,
} from "./acp-agent.js";
import { formatProviderDiagnostic, toDiagnosticErrorMessage } from "./diagnostic-utils.js";
import { GenericACPAgentClient } from "./generic-acp-agent.js";

interface KimiACPAgentClientOptions {
  logger: Logger;
  command: [string, ...string[]];
  env?: Record<string, string>;
  providerId?: string;
  label?: string;
}

// Kimi exposes thinking options only for the selected model. Keep its model-switching
// discovery here: other providers can supply a read-only catalog instead.
export async function resolveKimiCatalogModels({
  connection,
  sessionId,
  models,
  configOptions,
  runRequest,
  transformConfigOptions,
  logger,
  provider,
}: ACPCatalogModelResolverContext): Promise<AgentModelDefinition[]> {
  if (models.length <= 1) {
    return models;
  }
  const modelOption = findSelectConfigOption({ configOptions, category: "model" });
  if (!modelOption) {
    return models;
  }

  const resolved: AgentModelDefinition[] = [];
  for (const model of models) {
    try {
      const response = await runRequest(() =>
        connection.setSessionConfigOption({
          sessionId,
          configId: modelOption.id,
          value: model.id,
        }),
      );
      const modelConfigOptions = transformConfigOptions(response.configOptions ?? []);
      const thinkingOptions = deriveSelectorOptions(modelConfigOptions, "thought_level");
      resolved.push({
        ...model,
        thinkingOptions: thinkingOptions.length > 0 ? thinkingOptions : undefined,
        defaultThinkingOptionId:
          thinkingOptions.find((option) => option.isDefault)?.id ?? undefined,
      });
    } catch (error) {
      const errorMessage = toDiagnosticErrorMessage(error);
      if (model.isDefault) {
        logger.warn(
          { modelId: model.id, error: errorMessage },
          `${provider} catalog probe could not refresh thinking options for current model "${model.id}"; keeping session options`,
        );
        resolved.push(model);
        continue;
      }
      logger.warn(
        { modelId: model.id, error: errorMessage },
        `${provider} catalog probe could not resolve thinking options for model "${model.id}"; omitting thinking options`,
      );
      resolved.push({
        ...model,
        thinkingOptions: undefined,
        defaultThinkingOptionId: undefined,
      });
    }
  }
  return resolved;
}

export class KimiACPAgentClient extends GenericACPAgentClient {
  constructor(options: KimiACPAgentClientOptions) {
    super({
      logger: options.logger,
      command: options.command,
      env: options.env,
      providerId: options.providerId,
      label: options.label,
      catalogModelResolver: resolveKimiCatalogModels,
    });
    if (
      process.platform === "win32" &&
      options.command.length === 2 &&
      options.command[0] === "kimi" &&
      options.command[1] === "acp"
    ) {
      this.spawnAdapter = async (spawnOptions, probe) => {
        const cli = await this.findCli();
        if (cli) return spawnProcess(cli, ["acp"], spawnOptions);
        if (spawnOptions.wrap?.length) {
          throw new Error("A wrapped Kimi session requires the Kimi Code CLI.");
        }
        const entry = fileURLToPath(
          new URL(
            import.meta.url.endsWith(".ts") ? "./kimi-desktop-acp.ts" : "./kimi-desktop-acp.js",
            import.meta.url,
          ),
        );
        // Electron cannot reliably use an entry inside app.asar as argv[1].
        const { command, args, env } = buildSelfNodeCommand(
          [
            ...sourceLoaderExecArgv(entry),
            "--input-type=module",
            "--eval",
            "await import((await import('node:url')).pathToFileURL(process.argv[1]).href)",
            entry,
            ...(probe ? ["--probe"] : []),
          ],
          createProviderEnv({ runtimeSettings: this.runtimeSettings }),
        );
        return spawnProcess(command, args, {
          ...spawnOptions,
          envOverlay: undefined,
          envMode: "internal",
          env,
        });
      };
    }
  }

  private findCli() {
    const env = createProviderEnv({ runtimeSettings: this.runtimeSettings });
    const installDir = env.KIMI_INSTALL_DIR || join(homedir(), ".kimi-code");
    return findExecutable("kimi", { env, fallbackDirs: [join(installDir, "bin")] });
  }

  override async isAvailable() {
    if (!this.spawnAdapter) return super.isAvailable();
    return Boolean(
      (await this.findCli()) ||
      (await discoverKimiDesktop(this.runtimeSettings?.env?.KIMI_CODE_HOME)),
    );
  }

  override async getDiagnostic() {
    if (!this.spawnAdapter) return super.getDiagnostic();
    const cli = await this.findCli();
    if (cli) {
      return new GenericACPAgentClient({
        logger: this.logger,
        command: [cli, "acp"],
        env: this.runtimeSettings?.env,
        providerId: "kimi",
        label: "Kimi Code",
      }).getDiagnostic();
    }
    const desktop = await discoverKimiDesktop(this.runtimeSettings?.env?.KIMI_CODE_HOME);
    return {
      diagnostic: formatProviderDiagnostic("Kimi Code", [
        { label: "Launcher", value: desktop ? "Kimi Code Desktop (KAP)" : kimiDesktopUnavailable },
        ...(desktop ? await this.buildACPProbeDiagnosticRows({ phaseTimeoutMs: 10000 }) : []),
      ]),
    };
  }
}
