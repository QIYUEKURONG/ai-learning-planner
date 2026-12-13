export const fileTools = ["list_dir", "read_file", "grep"];

export function defaultTools(local: boolean) {
  return [...(local ? fileTools : []), "search_knowledge", "get_knowledge"];
}
