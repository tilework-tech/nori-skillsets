import fs from "node:fs/promises";
import path from "node:path";

/**
 * Agent configuration to put in a project directory, as a human would have written it.
 *
 * The counterpart to `writeSkillset`: that one builds what nori-skillsets reads from its cache, this one
 * builds what nori-skillsets reads from somebody's repository. Written directly rather than by compiling a
 * skillset, because the whole point of the material under test is that nori-skillsets did not produce it.
 */
export type ProjectSpec = Record<string, string>;

/** Puts files in a project directory, as relative path -> contents, creating parents as needed. */
export const writeProjectFiles = async (root: string, files: ProjectSpec): Promise<void> => {
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents, "utf8");
  }
};

/** Every file in a project, as relative POSIX paths, sorted. Directories are not listed. */
export const projectTree = async (root: string): Promise<Array<string>> => {
  const names = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return names
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
    )
    .sort();
};

/** Every file in a project with its contents, for asserting that a run changed nothing. */
export const projectSnapshot = async (root: string): Promise<Record<string, string>> => {
  const snapshot: Record<string, string> = {};
  for (const relative of await projectTree(root)) {
    snapshot[relative] = await fs.readFile(path.join(root, relative), "utf8");
  }
  return snapshot;
};
