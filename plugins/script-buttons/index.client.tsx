import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import { toolbar } from "./client/toolbar.js";
import { Manager } from "./client/manager.js";
export default function contribute(client: PluginClientContext) {
  const bar = toolbar(client);
  const panel = client.addWorkspacePanel({
    id: "scripts",
    title: "脚本按钮",
    icon: "Terminal",
    params: z.object({
      runId: z.string().optional(),
      review: z.string().optional(),
      version: z.string().optional(),
      restart: z.string().optional(),
      error: z.string().optional(),
    }),
    identity: () => "manager",
    Component: (props) => <Manager props={props} bar={bar} />,
  });
  const command = client.addCommandCenterItem({
    id: "manage",
    title: "管理脚本按钮",
    icon: "Settings",
    context: "workspace",
    keywords: ["脚本", "按钮", "script", "buttons"],
    onSelect: ({ workspace }) => {
      bar.open(workspace.id);
    },
  });
  return () => {
    command();
    panel();
    bar.dispose();
  };
}
