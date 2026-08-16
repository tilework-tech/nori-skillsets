/** Unit names become directory names, so the allowlist is deliberately narrower than npm's. */
const ALLOWED = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const MAX_LENGTH = 128;

/**
 * Returns one actionable message per problem with `name`, or an empty array if it is usable as a
 * directory name on Linux, macOS and Windows alike.
 */
export const validateUnitName = (name: string): Array<string> => {
  if (typeof name !== "string" || name.length === 0) {
    return ["name must be a non-empty string"];
  }

  const problems: Array<string> = [];

  if (name.length > MAX_LENGTH) {
    problems.push(`name must be at most ${MAX_LENGTH} characters, but is ${name.length}`);
  }
  if (name === "." || name === "..") {
    problems.push(`name cannot be "${name}", which refers to a directory rather than naming one`);
  }
  if (name.includes("/") || name.includes("\\")) {
    problems.push('name cannot contain a path separator ("/" or "\\")');
  }
  if (name !== name.toLowerCase()) {
    problems.push(`name must be lowercase — try "${name.toLowerCase()}"`);
  }
  if (name.endsWith(".") || name.endsWith(" ")) {
    problems.push("name cannot end with a dot or a space, which Windows silently strips");
  }
  if (WINDOWS_RESERVED.test(name)) {
    problems.push(`name "${name}" is a reserved device name on Windows`);
  }
  if (!ALLOWED.test(name) && problems.length === 0) {
    problems.push(
      `name must match ${ALLOWED.source} — lowercase letters, digits, ".", "_" and "-", ` +
        "starting and ending with a letter or digit",
    );
  }

  return problems;
};
