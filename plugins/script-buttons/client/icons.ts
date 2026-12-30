import type { Run } from "../shared/contracts.js";
const shapes = [
  ["hammer-blue", "编译", "#3388eb", "M3 7l5-5 3 1 3 3 3 1 3 3-5 5-3-3-8 9-3-3 9-8-3-3z"],
  [
    "rocket-orange",
    "发布",
    "#f17833",
    "M8 8l4-4c3-2 6-3 10-2 0 4-1 8-4 11l-3 3-1 5-4 1 1-5-4-4-5 1 1-4zm6-1a2 2 0 1 0 4 0 2 2 0 1 0-4 0M3 17l4-1 1 2-6 4z",
  ],
  ["play", "启动", "#23b476", "M5 3Q5 1 8 3L21 11Q23 12 21 13L8 21Q5 23 5 21Z"],
  [
    "bug",
    "调试",
    "#a56fea",
    "M8 5l-2-3 2-1 3 3h2l3-3 2 1-2 3 2 3 4-2 1 2-5 3h5v2h-5l-1 3 5 3-1 2-5-3a6 6 0 0 1-8 0l-5 3-1-2 5-3-1-3H1v-2h5L1 8l1-2 4 2zM11 9v8h2V9Z",
  ],
  ["package", "打包", "#d79232", "M2 6l10-5 10 5-10 5zM2 8l9 5v10l-9-5zM22 8l-9 5v10l9-5z"],
  [
    "test",
    "测试",
    "#19acb1",
    "M8 2h8v2h-1v5l6 10q1 3-2 3H5q-3 0-2-3L9 9V4H8zM11 4v6l-3 5h8l-3-5V4Z",
  ],
  ["bolt", "快速", "#e5a514", "M14 1L3 14h8l-1 9 11-14h-8z"],
  ["server", "服务", "#687dde", "M2 3h20v8H2zm3 3v2h4V6zM2 13h20v8H2zm3 3v2h4v-2z"],
  ["clean", "清理", "#e86880", "M19 1l3 3-9 10-3-3zM9 10l6 6-5 6H1l4-9z"],
  ["star", "收藏", "#e0a100", "M12 1l3 7 8 1-6 6 2 8-7-4-7 4 2-8-6-6 8-1z"],
  ["folder", "目录", "#de9030", "M2 4h8l2 3h10v13H2z"],
  ["terminal", "命令", "#308ba3", "M2 3h20v18H2zM5 8l4 4-4 4 2 1 5-5-5-5zm8 7v2h6v-2z"],
  ["running", "运行中", "#2688e7", "M12 2a10 10 0 1 0 10 10h-3a7 7 0 1 1-7-7zM14 1l7 4-7 4z"],
  ["success", "成功", "#1da371", "M2 12l3-3 5 5L20 4l3 3-13 13z"],
  ["failed", "失败", "#e2504c", "M4 7l3-3 5 5 5-5 3 3-5 5 5 5-3 3-5-5-5 5-3-3 5-5z"],
] as const;
export const icons = shapes.map(([id, title, color, d]) => ({
  id,
  title,
  icon: {
    svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="' +
      color +
      '" fill-rule="evenodd" d="' +
      d +
      '"/></svg>',
  },
}));
export const choices = icons.slice(0, 12);
export function glyph(key: string, run?: Run) {
  const k = run && ["running", "starting", "stopping"].includes(run.state) ? "running" : key;
  return (icons.find((x) => x.id === k) ?? icons[11]).icon;
}
