import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { DesktopHostBridge } from "@/desktop/host";

function windowsPath(path: string): string {
  return path
    .replaceAll("\\", "/")
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "");
}

function directoryPrefix(path: string): string {
  return windowsPath(path).replace(/\/+$/, "") + "/";
}

export function createWorkspaceFilePicker(
  desktop: DesktopHostBridge | null,
  local: boolean,
  directory: string | null | undefined,
  projectRoot?: string | null,
): PluginWorkspacePanelProps["pickWorkspaceFile"] {
  const open = desktop?.dialog?.open;
  const start = projectRoot || directory;
  if (!local || desktop?.platform !== "win32" || !start || !open) return undefined;
  // A project can have a separate checkout. Its buttons use the same relative
  // script path in every worktree, including when browsing the checkout itself.
  const roots = [directoryPrefix(start)];
  if (directory) roots.push(directoryPrefix(directory));
  roots.sort((a, b) => b.length - a.length);
  return async (options) => {
    const selected = await open({
      title: options?.title,
      filters: options?.filters,
      defaultPath: start.replaceAll("/", "\\").replace(/\\+$/, "") + "\\",
      directory: false,
      multiple: false,
    });
    if (selected === null) return { kind: "cancelled" };
    if (typeof selected !== "string") throw new Error("Unexpected file picker response");
    const path = windowsPath(selected);
    const root = roots.find((prefix) => path.toLowerCase().startsWith(prefix.toLowerCase()));
    if (!root) {
      if (
        options?.allowExternalPrograms &&
        /^[a-z]:\//i.test(path) &&
        /\.(exe|lnk)$/i.test(path) &&
        !path.split("/").some((part) => part === ".." || part === ".")
      ) {
        return { kind: "selected", path: selected };
      }
      return { kind: "outside" };
    }
    const relative = path.slice(root.length);
    if (relative.split("/").some((part) => !part || part === "." || part === "..")) {
      return { kind: "outside" };
    }
    return { kind: "selected", path: relative };
  };
}
