import { resolveCredentials } from "../core/credentials.js";
import { listUnits, type UnitProblem } from "./list.js";
import { downloadUnit } from "./download.js";
import type { Fetcher } from "../core/registrar.js";

export type SyncUpdatedItem = {
  name: string;
  from: string;
  to: string;
  dir: string;
};

export type SyncCurrentItem = {
  name: string;
  version: string;
};

export type SyncFailedItem = {
  name: string;
  code: string;
  message: string;
};

export type SyncSuccess = {
  ok: true;
  updated: Array<SyncUpdatedItem>;
  current: Array<SyncCurrentItem>;
  failed: Array<SyncFailedItem>;
  problems: Array<UnitProblem>;
};

export type SyncFailure = {
  ok: false;
  code: "NOT_LOGGED_IN";
  message: string;
};

export type SyncResult = SyncSuccess | SyncFailure;

export const syncCache = async (
  env: NodeJS.ProcessEnv = process.env,
  fetcher?: Fetcher,
): Promise<SyncResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const { units, problems } = await listUnits(env);

  const updated: Array<SyncUpdatedItem> = [];
  const current: Array<SyncCurrentItem> = [];
  const failed: Array<SyncFailedItem> = [];

  for (const unit of units) {
    const result = await downloadUnit({ spec: unit.name }, env, fetcher);
    if (!result.ok) {
      failed.push({ name: unit.name, code: result.code, message: result.message });
      continue;
    }
    if (result.skipped) {
      current.push({ name: unit.name, version: unit.version });
    } else {
      updated.push({ name: unit.name, from: unit.version, to: result.version, dir: result.dir });
    }
  }

  return { ok: true, updated, current, failed, problems };
};
