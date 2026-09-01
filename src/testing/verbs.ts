/**
 * Every verb the CLI is meant to offer.
 *
 * Kept here rather than in one test file because three of them need it: the help tests, the
 * unknown-command tests, and the completion tests, which must agree on what a user can type.
 * `help` is commander's own and appears under every command that has subcommands, so it is not
 * listed here — see `HELP_COMMAND`.
 */
export const VERBS = [
  "new",
  "list",
  "dir",
  "config",
  "switch",
  "layer",
  "unlayer",
  "clear",
  "status",
  "explain",
  "init",
  "fork",
  "edit",
  "login",
  "logout",
  "download",
  "search",
  "clone",
  "submit",
  "publish",
  "promote",
  "export",
  "sync",
  "completion",
];

/** Commander adds this under every command that has subcommands of its own. */
export const HELP_COMMAND = "help";

export const CONFIG_SUBCOMMANDS = ["get", "set", "add", "remove", "unset", "list"];
