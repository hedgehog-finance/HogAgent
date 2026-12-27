/** Session IDs become filenames and task-directory segments. */
export function isSafeSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
