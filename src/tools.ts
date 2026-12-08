/**
 * Normalizes the many tool names an agent may report into a small canonical set,
 * and classifies each canonical tool as mutating or read-only.
 */

export const CANONICAL_TOOLS = [
  "terminal",
  "edit",
  "create",
  "delete",
  "web_fetch",
  "web_search",
  "read",
  "search",
  "list",
  "ask_user",
  "todo",
  "task",
  "mcp",
  "other",
] as const;
export type CanonicalTool = (typeof CANONICAL_TOOLS)[number];

const ALIASES: Record<string, CanonicalTool> = {
  // terminal
  run_in_terminal: "terminal",
  runinterminal: "terminal",
  run_terminal_cmd: "terminal",
  runterminalcmd: "terminal",
  terminal: "terminal",
  bash: "terminal",
  shell: "terminal",
  powershell: "terminal",
  execute_command: "terminal",
  executecommand: "terminal",
  // edit
  edit: "edit",
  edit_file: "edit",
  editfile: "edit",
  editfiles: "edit",
  apply_patch: "edit",
  applypatch: "edit",
  str_replace_editor: "edit",
  strreplaceeditor: "edit",
  replace_string_in_file: "edit",
  replacestringinfile: "edit",
  multi_replace_string_in_file: "edit",
  multireplacestringinfile: "edit",
  insert_edit_into_file: "edit",
  inserteditintofile: "edit",
  write: "edit",
  notebook_edit: "edit",
  notebookedit: "edit",
  // create
  create: "create",
  create_file: "create",
  createfile: "create",
  createfiles: "create",
  write_file: "create",
  writefile: "create",
  new_file: "create",
  newfile: "create",
  // delete
  delete: "delete",
  delete_file: "delete",
  deletefile: "delete",
  deletefiles: "delete",
  remove_file: "delete",
  removefile: "delete",
  // web
  web_fetch: "web_fetch",
  webfetch: "web_fetch",
  fetch_webpage: "web_fetch",
  fetchwebpage: "web_fetch",
  fetch: "web_fetch",
  web_search: "web_search",
  websearch: "web_search",
  search_web: "web_search",
  searchweb: "web_search",
  // read-only
  read: "read",
  read_file: "read",
  readfile: "read",
  view: "read",
  get_errors: "read",
  geterrors: "read",
  grep: "search",
  grep_search: "search",
  grepsearch: "search",
  rg: "search",
  glob: "list",
  file_search: "list",
  filesearch: "list",
  list_dir: "list",
  listdir: "list",
  ls: "list",
  // interaction
  ask_user: "ask_user",
  askuser: "ask_user",
  askuserquestion: "ask_user",
  vscode_askquestions: "ask_user",
  vscodeaskquestions: "ask_user",
  todo: "todo",
  update_todo: "todo",
  updatetodo: "todo",
  todowrite: "todo",
  task: "task",
  agent: "task",
  runsubagent: "task",
  run_subagent: "task",
};

const MUTATING: ReadonlySet<CanonicalTool> = new Set<CanonicalTool>([
  "terminal",
  "edit",
  "create",
  "delete",
  "web_fetch",
]);

/** Tools that are always safe to skip in `write_only` mode. */
export const READ_ONLY_TOOLS: readonly CanonicalTool[] = [
  "read",
  "search",
  "list",
  "ask_user",
  "todo",
  "task",
  "web_search",
  "other",
];

export function normalizeToolName(rawName: string): CanonicalTool {
  const key = rawName.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const direct = ALIASES[key];
  if (direct !== undefined) return direct;

  const compact = key.replace(/_/g, "");
  const compactMatch = ALIASES[compact];
  if (compactMatch !== undefined) return compactMatch;

  // MCP tools are namespaced as `mcp__server__tool` or `server/tool`.
  if (key.startsWith("mcp__") || key.includes("/")) return "mcp";

  return "other";
}

export function isMutating(canonical: CanonicalTool): boolean {
  return MUTATING.has(canonical);
}

/** True when the call must be evaluated under the given guard mode. */
export function requiresEvaluation(canonical: CanonicalTool, mode: "write_only" | "all"): boolean {
  if (mode === "all") return true;
  return isMutating(canonical);
}
