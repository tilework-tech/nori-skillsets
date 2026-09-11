import { addLayer, applyStack, type StackOptions, type StackResult } from "../commands/stack.js";
import { loadCompiledManifest } from "../core/compiled.js";
import path from "node:path";
import fs from "node:fs/promises";

import { makeGitRepository } from "./gitRepository.js";
import { writeSkillset as writeSource, type SkillsetSpec } from "./skillsets.js";
import { makeTmpHome as makeHome, type TmpHome } from "./tmpHome.js";

/** Local authored sources for compiler and ownership regression tests. */
export const makeRepositoryHome = async (): Promise<TmpHome> => {
  const home = await makeHome();
  const repo = await makeGitRepository();
  const env = { ...repo.env, ...home.env, NORI_TEST_REPOSITORY: repo.root };
  await fs.writeFile(
    path.join(home.home, "config.json"),
    JSON.stringify({ repository: [repo.root] }),
  );
  return {
    home: home.home,
    env,
    cleanup: async () => {
      await repo.cleanup();
      await home.cleanup();
    },
  };
};
export const repositorySkillsetDir = (name: string, env: NodeJS.ProcessEnv): string =>
  path.join(env.NORI_TEST_REPOSITORY as string, "skillsets", name);
export const writeRepositorySkillset = (
  home: TmpHome,
  name: string,
  spec: SkillsetSpec = {},
): Promise<string> => writeSource(home, name, spec, repositorySkillsetDir(name, home.env));

/** Applies a complete candidate stack to exercise preparation and output atomicity. */
export const applyTestStack = async (
  options: StackOptions & {
    names: ReadonlyArray<string> | undefined;
  },
  env: NodeJS.ProcessEnv,
): Promise<StackResult> => {
  if (options.names === undefined) return addLayer(options, env);
  const previous = await loadCompiledManifest(options.root);
  if (previous.status === "failed") throw new Error(previous.message);
  return applyStack(
    options,
    options.names,
    previous.status === "ok" ? previous.manifest : undefined,
    env,
  );
};
