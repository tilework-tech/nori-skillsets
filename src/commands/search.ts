import { UNIT_TYPES, type UnitType } from "../core/manifest.js";
import { searchUnits, type Fetcher, type SearchHit } from "../core/registrar.js";
import { nearestMatches } from "../core/suggest.js";

export type SearchCommandFailureCode =
  "NOT_LOGGED_IN" | "NETWORK_ERROR" | "EMPTY_QUERY" | "INVALID_TYPE" | "INVALID_LIMIT";

export type SearchCommandSuccess = {
  ok: true;
  hits: SearchHit[];
  query: string;
};

export type SearchCommandFailure = {
  ok: false;
  code: SearchCommandFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type SearchCommandResult = SearchCommandSuccess | SearchCommandFailure;

export type SearchCommandOptions = {
  query: string;
  type?: string;
  limit?: number;
};

const USAGE_CODES: ReadonlySet<string> = new Set(["EMPTY_QUERY", "INVALID_TYPE", "INVALID_LIMIT"]);

export const searchRegistrar = async (
  options: SearchCommandOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher?: Fetcher,
): Promise<SearchCommandResult> => {
  if (options.query.trim().length === 0) {
    return {
      ok: false,
      code: "EMPTY_QUERY",
      message: "search query must not be empty",
      suggestions: [],
      usage: true,
    };
  }

  if (options.type !== undefined) {
    if (!(UNIT_TYPES as ReadonlyArray<string>).includes(options.type)) {
      return {
        ok: false,
        code: "INVALID_TYPE",
        message:
          `${JSON.stringify(options.type)} is not a unit type; ` +
          `choose from ${UNIT_TYPES.join(", ")}`,
        suggestions: nearestMatches(options.type, UNIT_TYPES),
        usage: true,
      };
    }
  }

  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
    return {
      ok: false,
      code: "INVALID_LIMIT",
      message: `limit must be a positive integer, got ${JSON.stringify(options.limit)}`,
      suggestions: [],
      usage: true,
    };
  }

  const result = await searchUnits(
    {
      query: options.query,
      type: options.type as UnitType | undefined,
      limit: options.limit,
    },
    env,
    fetcher,
  );

  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: [],
      usage: USAGE_CODES.has(result.code),
    };
  }

  return result;
};
