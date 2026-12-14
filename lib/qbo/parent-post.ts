/** How the picker treats a category that has children. */
export function parentPostPolicy(input: {
  hasChildren: boolean;
  allowParentPost: boolean;
}): "ok" | "warn" | "block" {
  if (!input.hasChildren) return "ok";
  return input.allowParentPost ? "warn" : "block";
}
