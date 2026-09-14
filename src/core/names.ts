/** Unit names become directory names, so the allowlist is deliberately narrower than npm's. */
const ALLOWED = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const MAX_LENGTH = 128;

/**
 * Names the CLI itself occupies, which no cache entry may take.
 *
 * `nori` is the built-in layer carrying the bundled meta-skill. Reserving it here means the clash
 * is reported when somebody *names* the thing — Python spent thirty years letting a `random.py`
 * shadow the standard library silently, and fixed it in 3.13 by improving the message rather than
 * by allowing it. Deliberately not a prefix rule: `nori-skillsets` and `my-nori` are fine.
 */
const RESERVED = new Map([
  [
    "nori",
    "it names the built-in layer that carries nori-skillsets' own meta-skill, so a skillset called that " +
      "could never be layered into a project",
  ],
]);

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
    // Suggesting a name that is itself reserved would send the reader round a second time.
    const lower = name.toLowerCase();
    problems.push(
      RESERVED.has(lower)
        ? `name must be lowercase, and "${lower}" is reserved by nori-skillsets, so pick another name`
        : `name must be lowercase — try "${lower}"`,
    );
  }
  if (name.endsWith(".") || name.endsWith(" ")) {
    problems.push("name cannot end with a dot or a space, which Windows silently strips");
  }
  if (WINDOWS_RESERVED.test(name)) {
    problems.push(`name "${name}" is a reserved device name on Windows`);
  }
  const reserved = RESERVED.get(name);
  if (reserved !== undefined) {
    problems.push(`name "${name}" is reserved: ${reserved}. Pick another name`);
  }
  if (!ALLOWED.test(name) && problems.length === 0) {
    problems.push(
      `name must match ${ALLOWED.source} — lowercase letters, digits, ".", "_" and "-", ` +
        "starting and ending with a letter or digit",
    );
  }

  return problems;
};
