import { validateUnitName } from "../core/names.js";
import { publishToRegistrar, type Fetcher } from "../core/registrar.js";

export type PublishFailureCode = "INVALID_NAME" | "NOT_LOGGED_IN" | "PUBLISH_ERROR";

export type PublishSuccess = {
  ok: true;
  name: string;
  version: string;
  tag: string;
};

export type PublishFailure = {
  ok: false;
  code: PublishFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type PublishResult = PublishSuccess | PublishFailure;

export type PublishOptions = {
  name: string;
};

export const publishUnit = async (
  options: PublishOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<PublishResult> => {
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return {
      ok: false,
      code: "INVALID_NAME",
      message: `${JSON.stringify(options.name)} does not name a unit: ${nameProblems.join("; ")}`,
      suggestions: [],
      usage: true,
    };
  }

  const result = await publishToRegistrar({ unit: `skillsets/${options.name}` }, env, fetcher);

  if (!result.ok) {
    return {
      ok: false,
      code: result.code === "NOT_LOGGED_IN" ? "NOT_LOGGED_IN" : "PUBLISH_ERROR",
      message: result.message,
      suggestions: [],
      usage: false,
    };
  }

  return {
    ok: true,
    name: options.name,
    version: result.version,
    tag: result.tag,
  };
};
