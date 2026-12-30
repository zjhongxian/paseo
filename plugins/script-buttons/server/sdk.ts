import type { PluginHandlerContext } from "@getpaseo/plugin/server";

// The host supplies the SDK. Avoid making directory installs resolve the client package.
export type PaseoApi = PluginHandlerContext["paseo"];
export type PaseoWorkspace = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];
