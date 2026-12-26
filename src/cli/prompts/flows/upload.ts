/**
 * Upload flow module
 *
 * Provides the complete interactive upload experience using @clack/prompts.
 * This flow handles:
 * - Spinner during version determination
 * - Skill conflict resolution prompts
 * - Spinner during upload
 * - Note display for upload summary
 */

import { select, text, spinner, note, log } from "@clack/prompts";
import * as semver from "semver";

import { bold, red } from "@/cli/logger.js";
import {
  applyResolveStrategy,
  buildAutoResolutionStrategy,
  buildCommonResolutionOptions,
  buildResolutionOptions,
  countFileChanges,
  getDefaultAction,
  getSuggestedVersion,
  hasConflicts,
  hasSubagentConflicts,
} from "@/core/uploadPolicy.js";

import type {
  SkillConflict,
  SkillResolutionStrategy,
  SkillResolutionAction,
  ExtractedSkillsSummary,
  SubagentConflict,
  SubagentResolutionStrategy,
  ExtractedSubagentsSummary,
} from "@/api/registrar.js";
import type {
  ConflictSelectAction,
  UploadResult,
} from "@/core/uploadPolicy.js";

import { formatDiffForNote } from "./diffFormat.js";
import {
  formatFileChangesForNote,
  summarizeFileChangeCounts,
} from "./fileChangesFormat.js";
import { unwrapPrompt } from "./utils.js";

/**
 * Result of the version determination callback
 */
export type DetermineVersionResult = {
  version: string;
  isNewPackage: boolean;
};

/**
 * Callbacks for the upload flow
 */
export type UploadFlowCallbacks = {
  onDetermineVersion: () => Promise<DetermineVersionResult>;
  onUpload: (args: {
    resolutionStrategy?: SkillResolutionStrategy | null;
    subagentResolutionStrategy?: SubagentResolutionStrategy | null;
    inlineSkillIds?: Array<string> | null;
    inlineSubagentIds?: Array<string> | null;
  }) => Promise<UploadResult>;
  onReadLocalSkillMd?:
    | ((args: { skillId: string }) => Promise<string | null>)
    | null;
  onReadLocalSubagentMd?:
    | ((args: { subagentId: string }) => Promise<string | null>)
    | null;
};

/**
 * Result of the upload flow
 */
export type UploadFlowResult = {
  version: string;
  extractedSkills?: ExtractedSkillsSummary | null;
  extractedSubagents?: ExtractedSubagentsSummary | null;
  linkedSkillVersions: Map<string, string>;
  linkedSubagentVersions: Map<string, string>;
  /**
   * For linked skills whose local SKILL.md diverged from the registry's
   * version, the canonical SKILL.md content the user agreed to "use existing"
   * for. The sync layer overwrites the local file with this content so the
   * next upload doesn't re-detect the same conflict.
   */
  linkedSkillsToReplace: Map<string, string>;
  /** Same as linkedSkillsToReplace, for subagents (SUBAGENT.md). */
  linkedSubagentsToReplace: Map<string, string>;
  namespacedSkillIds: Set<string>;
  inlineSkillIds?: Array<string> | null;
  statusMessage: string;
} | null;

/**
 * Format the conflict message for the select prompt
 * @param args - The function arguments
 * @param args.conflict - The skill conflict
 * @param args.index - The current conflict index (1-based)
 * @param args.total - The total number of conflicts
 *
 * @returns Formatted message string
 */
const formatConflictMessage = (args: {
  conflict: SkillConflict;
  index: number;
  total: number;
}): string => {
  const { conflict, index, total } = args;

  const parts: Array<string> = [];

  if (total > 1) {
    parts.push(`[${index}/${total}]`);
  }

  parts.push(`Resolve conflict for "${conflict.skillId}"`);

  if (conflict.latestVersion != null) {
    parts.push(`(current: v${conflict.latestVersion})`);
  }

  return parts.join(" ");
};

/**
 * Resolve skill conflicts interactively within the flow
 *
 * @param args - The function arguments
 * @param args.conflicts - Array of skill conflicts to resolve
 * @param args.skillsetName - The skillset name for namespace preview
 * @param args.cancelMessage - Message to display on cancel
 * @param args.onReadLocalSkillMd - Optional callback to read local SKILL.md content
 *
 * @returns Resolution strategy or null if cancelled
 */
const resolveConflictsInFlow = async (args: {
  conflicts: Array<SkillConflict>;
  skillsetName: string;
  cancelMessage: string;
  onReadLocalSkillMd?:
    | ((args: { skillId: string }) => Promise<string | null>)
    | null;
}): Promise<SkillResolutionStrategy | null> => {
  const { conflicts, skillsetName, cancelMessage, onReadLocalSkillMd } = args;

  if (conflicts.length === 0) {
    return {};
  }

  const strategy: SkillResolutionStrategy = {};

  for (let i = 0; i < conflicts.length; i++) {
    const conflict = conflicts[i];
    const options = buildResolutionOptions({
      conflict,
      skillsetName,
      hasDiffCallback: onReadLocalSkillMd != null,
    });
    const defaultAction = getDefaultAction({ conflict });

    const message = formatConflictMessage({
      conflict,
      index: i + 1,
      total: conflicts.length,
    });

    const fileCount = countFileChanges({ fileChanges: conflict.fileChanges });
    if (fileCount > 0 && conflict.fileChanges != null) {
      note(
        formatFileChangesForNote({ fileChanges: conflict.fileChanges }),
        `Files changed for "${conflict.skillId}" (${fileCount})`,
      );
    }

    let action: ConflictSelectAction | null = null;

    // Loop to allow viewing diff and then re-prompting
    while (action == null || action === "viewDiff") {
      action = unwrapPrompt({
        value: await select({
          message,
          options,
          initialValue: defaultAction,
        }),
        cancelMessage,
      });

      if (action == null) return null;

      if (action === "viewDiff") {
        if (onReadLocalSkillMd != null && conflict.existingSkillMd != null) {
          const localContent = await onReadLocalSkillMd({
            skillId: conflict.skillId,
          });

          if (localContent == null) {
            note(
              "Local SKILL.md not found for this skill.",
              `Diff unavailable for "${conflict.skillId}"`,
            );
          } else {
            const diffContent = formatDiffForNote({
              existingContent: conflict.existingSkillMd,
              localContent,
            });
            note(diffContent, `Diff for "${conflict.skillId}"`);
          }
        }
      }
    }

    if (action === "updateVersion") {
      const suggestedVersion = getSuggestedVersion({
        currentVersion: conflict.latestVersion,
      });

      const version = unwrapPrompt({
        value: await text({
          message: `Enter new version for "${conflict.skillId}"`,
          defaultValue: suggestedVersion,
          validate: (value) => {
            if (!semver.valid(value)) {
              return "Please enter a valid semver version (e.g., 1.0.0)";
            }
            return undefined;
          },
        }),
        cancelMessage,
      });

      if (version == null) return null;

      strategy[conflict.skillId] = {
        action: "updateVersion",
        version,
      };
    } else {
      strategy[conflict.skillId] = { action };
    }
  }

  return strategy;
};

/**
 * Format unresolved conflicts for display in a note before batch prompting
 *
 * @param args - The function arguments
 * @param args.conflicts - Array of unresolved skill conflicts
 *
 * @returns Formatted string listing all unresolved conflicts
 */
const formatUnresolvedConflictsForNote = (args: {
  conflicts: Array<SkillConflict>;
}): string => {
  const { conflicts } = args;
  const lines: Array<string> = [];

  for (const conflict of conflicts) {
    const versionInfo =
      conflict.latestVersion != null ? ` (v${conflict.latestVersion})` : "";
    lines.push(`  ${conflict.skillId}${versionInfo}`);
  }

  return lines.join("\n");
};

/**
 * Resolve all unresolved conflicts with a single action chosen by the user.
 * For "updateVersion", each skill gets its own incremented version.
 *
 * @param args - The function arguments
 * @param args.conflicts - Array of unresolved skill conflicts
 * @param args.skillsetName - The skillset name for namespace preview
 * @param args.cancelMessage - Message to display on cancel
 *
 * @returns Resolution strategy or null if cancelled
 */
const resolveAllConflictsSameWay = async (args: {
  conflicts: Array<SkillConflict>;
  skillsetName: string;
  cancelMessage: string;
}): Promise<SkillResolutionStrategy | null> => {
  const { conflicts, skillsetName, cancelMessage } = args;

  const options = buildCommonResolutionOptions({ conflicts, skillsetName });

  const action = unwrapPrompt({
    value: await select({
      message: "How should all conflicts be resolved?",
      options,
    }),
    cancelMessage,
  });

  if (action == null) return null;

  const strategy: SkillResolutionStrategy = {};

  if (action === "updateVersion") {
    for (const conflict of conflicts) {
      const version = getSuggestedVersion({
        currentVersion: conflict.latestVersion,
      });
      strategy[conflict.skillId] = { action: "updateVersion", version };
    }
  } else {
    for (const conflict of conflicts) {
      strategy[conflict.skillId] = { action };
    }
  }

  return strategy;
};

/**
 * Resolve inline skill candidates one at a time
 *
 * @param args - The function arguments
 * @param args.candidates - Array of skill IDs without nori.json
 * @param args.cancelMessage - Message to display on cancel
 * @param args.entityLabel - Label for the entity type (e.g., "skill" or "subagent")
 *
 * @returns Array of skill IDs to keep inline, or null if cancelled
 */
const resolveInlineSkillsInFlow = async (args: {
  candidates: Array<string>;
  cancelMessage: string;
  entityLabel?: string | null;
}): Promise<Array<string> | null> => {
  const { candidates, cancelMessage } = args;
  const label = args.entityLabel ?? "skill";
  const inlineSkillIds: Array<string> = [];

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const parts: Array<string> = [];

    if (candidates.length > 1) {
      parts.push(`[${i + 1}/${candidates.length}]`);
    }

    parts.push(`"${candidate}" has no nori.json. Keep inline?`);

    const action = unwrapPrompt({
      value: await select({
        message: parts.join(" "),
        options: [
          {
            value: "inline" as const,
            label: "Keep inline",
            hint: `${label.charAt(0).toUpperCase() + label.slice(1)} stays bundled in the skillset tarball`,
          },
          {
            value: "extract" as const,
            label: "Extract as package",
            hint: `Publish as an independent ${label} package`,
          },
        ],
        initialValue: "inline" as const,
      }),
      cancelMessage,
    });

    if (action == null) return null;

    if (action === "inline") {
      inlineSkillIds.push(candidate);
    }
  }

  return inlineSkillIds;
};

/**
 * Resolve all inline skill candidates with a single choice
 *
 * @param args - The function arguments
 * @param args.candidates - Array of skill IDs without nori.json
 * @param args.cancelMessage - Message to display on cancel
 * @param args.entityLabel - Label for the entity type (e.g., "skill" or "subagent")
 *
 * @returns Array of skill IDs to keep inline, or null if cancelled
 */
const resolveAllInlineSkillsSameWay = async (args: {
  candidates: Array<string>;
  cancelMessage: string;
  entityLabel?: string | null;
}): Promise<Array<string> | null> => {
  const { candidates, cancelMessage } = args;
  const label = args.entityLabel ?? "skill";
  const labelPlural = `${label}s`;

  const action = unwrapPrompt({
    value: await select({
      message: `Keep all ${labelPlural} without nori.json inline?`,
      options: [
        {
          value: "inline" as const,
          label: "Keep all inline",
          hint: `${labelPlural.charAt(0).toUpperCase() + labelPlural.slice(1)} stay bundled in the skillset tarball`,
        },
        {
          value: "extract" as const,
          label: "Extract all as packages",
          hint: `Publish each as an independent ${label} package`,
        },
      ],
      initialValue: "inline" as const,
    }),
    cancelMessage,
  });

  if (action == null) return null;

  return action === "inline" ? [...candidates] : [];
};

/**
 * Format skill summary for display in a note
 * @param args - The function arguments
 * @param args.extractedSkills - Skills extracted during upload
 * @param args.linkedSkillVersions - Map of skill IDs to linked versions
 * @param args.namespacedSkillIds - Set of skill IDs that were namespaced
 * @param args.inlineSkillIds - Skill IDs kept inline in the tarball
 *
 * @returns Formatted skill summary string or null if no skills
 */
const formatSkillSummaryForNote = (args: {
  extractedSkills?: ExtractedSkillsSummary | null;
  linkedSkillVersions: Map<string, string>;
  namespacedSkillIds: Set<string>;
  inlineSkillIds?: Array<string> | null;
}): string | null => {
  const {
    extractedSkills,
    linkedSkillVersions,
    namespacedSkillIds,
    inlineSkillIds,
  } = args;

  const hasInlineSkills = inlineSkillIds != null && inlineSkillIds.length > 0;

  if (extractedSkills == null && !hasInlineSkills) {
    return null;
  }

  const succeeded = extractedSkills?.succeeded ?? [];
  const failed = extractedSkills?.failed ?? [];

  if (succeeded.length === 0 && failed.length === 0 && !hasInlineSkills) {
    return null;
  }

  const lines: Array<string> = ["Skills:"];

  const linkedSkills = succeeded.filter((s) => linkedSkillVersions.has(s.name));
  const namespacedSkills = succeeded.filter((s) =>
    namespacedSkillIds.has(s.name),
  );
  const uploadedSkills = succeeded.filter(
    (s) => !linkedSkillVersions.has(s.name) && !namespacedSkillIds.has(s.name),
  );

  if (uploadedSkills.length > 0) {
    lines.push("  Uploaded:");
    for (const skill of uploadedSkills) {
      lines.push(`    - ${skill.name}@${skill.version}`);
    }
  }

  if (linkedSkills.length > 0) {
    lines.push("  Linked (existing):");
    for (const skill of linkedSkills) {
      lines.push(`    - ${skill.name}@${skill.version}`);
    }
  }

  if (namespacedSkills.length > 0) {
    lines.push("  Namespaced:");
    for (const skill of namespacedSkills) {
      lines.push(`    - ${skill.name}@${skill.version}`);
    }
  }

  if (hasInlineSkills && inlineSkillIds != null) {
    lines.push("  Inlined:");
    for (const skillId of inlineSkillIds) {
      lines.push(`    - ${skillId}`);
    }
  }

  if (failed.length > 0) {
    lines.push("  Failed:");
    for (const skill of failed) {
      lines.push(`    - ${skill.name}: ${skill.error}`);
    }
  }

  return lines.join("\n");
};

/**
 * Format conflicts for non-interactive error display
 * @param args - The function arguments
 * @param args.conflicts - Array of skill conflicts
 *
 * @returns Formatted string for display in a note
 */
const formatConflictsForNote = (args: {
  conflicts: Array<SkillConflict>;
}): string => {
  const { conflicts } = args;
  const lines: Array<string> = [
    red({ text: bold({ text: "Skill conflicts detected" }) }),
    "",
  ];

  for (const conflict of conflicts) {
    const status =
      conflict.contentUnchanged === true
        ? "(unchanged)"
        : red({ text: "(MODIFIED)" });
    lines.push(`  ${conflict.skillId} ${status}`);
    if (conflict.latestVersion != null) {
      lines.push(`    Current: v${conflict.latestVersion}`);
    }
    if (conflict.owner != null) {
      lines.push(`    Owner: ${conflict.owner}`);
    }
    const tally = summarizeFileChangeCounts({
      fileChanges: conflict.fileChanges,
    });
    if (tally !== "") {
      lines.push(`    Files: ${tally}`);
    }
    lines.push(
      `    Available actions: ${conflict.availableActions.join(", ")}`,
    );
    lines.push("");
  }

  lines.push("Manual resolution required for modified skills.");
  lines.push("Run without --non-interactive to resolve interactively,");
  lines.push("or rename conflicting skills in your skillset.");

  return lines.join("\n");
};

/**
 * Execute the interactive upload flow
 *
 * This function handles the complete upload UX:
 * 1. Shows spinner while determining version
 * 2. Attempts upload
 * 3. If conflicts detected, auto-resolves where possible and prompts for rest
 * 4. Shows upload summary in a note
 *
 * @param args - Flow configuration
 * @param args.profileDisplayName - Display name for the skillset (e.g., "dev/onboarding")
 * @param args.skillsetName - The package name (e.g., "onboarding")
 * @param args.registryUrl - The target registry URL
 * @param args.callbacks - Callback functions for version determination and upload
 * @param args.nonInteractive - If true, don't prompt for conflict resolution
 * @param args.resolve - Resolution strategy to apply to unresolved conflicts in non-interactive mode
 * @param args.inlineCandidates - Skill IDs without nori.json that need inline/extract decision
 * @param args.inlineSubagentCandidates - Subagent IDs without nori.json that need inline/extract decision
 *
 * @returns Upload result on success, null on failure or cancellation
 */
export const uploadFlow = async (args: {
  profileDisplayName: string;
  skillsetName: string;
  registryUrl: string;
  callbacks: UploadFlowCallbacks;
  nonInteractive?: boolean | null;
  resolve?: SkillResolutionAction | null;
  inlineCandidates?: Array<string> | null;
  inlineSubagentCandidates?: Array<string> | null;
}): Promise<UploadFlowResult> => {
  const {
    profileDisplayName,
    skillsetName,
    registryUrl: _registryUrl,
    callbacks,
    nonInteractive,
    resolve,
    inlineCandidates,
    inlineSubagentCandidates,
  } = args;
  const cancelMsg = "Upload cancelled.";

  // Track resolution actions for summary
  const linkedSkillVersions = new Map<string, string>();
  const linkedSubagentVersions = new Map<string, string>();
  const linkedSkillsToReplace = new Map<string, string>();
  const linkedSubagentsToReplace = new Map<string, string>();
  const namespacedSkillIds = new Set<string>();

  // profileDisplayName and registryUrl available for use by caller

  // Resolve inline skill candidates before upload
  let inlineSkillIds: Array<string> | undefined;
  const hasCandidates = inlineCandidates != null && inlineCandidates.length > 0;

  if (hasCandidates && !nonInteractive) {
    let resolvedInlineSkills: Array<string> | null = null;

    if (inlineCandidates.length > 1) {
      const batchChoice = unwrapPrompt({
        value: await select({
          message: `Found ${inlineCandidates.length} skill(s) without nori.json. How would you like to handle them?`,
          options: [
            {
              value: "all-same" as const,
              label: "Resolve all the same way",
              hint: "Apply a single choice to all skills",
            },
            {
              value: "one-by-one" as const,
              label: "Choose one-by-one",
              hint: "Decide for each skill individually",
            },
          ],
        }),
        cancelMessage: cancelMsg,
      });

      if (batchChoice == null) {
        return null;
      }

      if (batchChoice === "all-same") {
        resolvedInlineSkills = await resolveAllInlineSkillsSameWay({
          candidates: inlineCandidates,
          cancelMessage: cancelMsg,
        });
      } else {
        resolvedInlineSkills = await resolveInlineSkillsInFlow({
          candidates: inlineCandidates,
          cancelMessage: cancelMsg,
        });
      }
    } else {
      resolvedInlineSkills = await resolveInlineSkillsInFlow({
        candidates: inlineCandidates,
        cancelMessage: cancelMsg,
      });
    }

    if (resolvedInlineSkills == null) {
      return null;
    }

    if (resolvedInlineSkills.length > 0) {
      inlineSkillIds = resolvedInlineSkills;
    }
  }

  // Resolve inline subagent candidates before upload
  let inlineSubagentIds: Array<string> | undefined;
  const hasSubagentCandidates =
    inlineSubagentCandidates != null && inlineSubagentCandidates.length > 0;

  if (hasSubagentCandidates && !nonInteractive) {
    let resolvedInlineSubagents: Array<string> | null = null;

    if (inlineSubagentCandidates.length > 1) {
      const batchChoice = unwrapPrompt({
        value: await select({
          message: `Found ${inlineSubagentCandidates.length} subagent(s) without nori.json. How would you like to handle them?`,
          options: [
            {
              value: "all-same" as const,
              label: "Resolve all the same way",
              hint: "Apply a single choice to all subagents",
            },
            {
              value: "one-by-one" as const,
              label: "Choose one-by-one",
              hint: "Decide for each subagent individually",
            },
          ],
        }),
        cancelMessage: cancelMsg,
      });

      if (batchChoice == null) {
        return null;
      }

      if (batchChoice === "all-same") {
        resolvedInlineSubagents = await resolveAllInlineSkillsSameWay({
          candidates: inlineSubagentCandidates,
          cancelMessage: cancelMsg,
          entityLabel: "subagent",
        });
      } else {
        resolvedInlineSubagents = await resolveInlineSkillsInFlow({
          candidates: inlineSubagentCandidates,
          cancelMessage: cancelMsg,
          entityLabel: "subagent",
        });
      }
    } else {
      resolvedInlineSubagents = await resolveInlineSkillsInFlow({
        candidates: inlineSubagentCandidates,
        cancelMessage: cancelMsg,
        entityLabel: "subagent",
      });
    }

    if (resolvedInlineSubagents == null) {
      return null;
    }

    if (resolvedInlineSubagents.length > 0) {
      inlineSubagentIds = resolvedInlineSubagents;
    }
  }

  // Determine version and upload with a single spinner
  const uploadSpinner = spinner();
  const runUpload: UploadFlowCallbacks["onUpload"] = async (uploadArgs) => {
    try {
      return await callbacks.onUpload(uploadArgs);
    } catch (err) {
      // An active spinner prints "Canceled" when the process exits with code 1
      uploadSpinner.stop("Upload failed");
      throw err;
    }
  };
  uploadSpinner.start("Preparing upload...");

  await callbacks.onDetermineVersion();

  uploadSpinner.message("Uploading...");

  let result = await runUpload({
    inlineSkillIds,
    inlineSubagentIds,
  });

  // Track the last skill resolution strategy for forwarding to subagent conflict retries
  let lastSkillResolutionStrategy: SkillResolutionStrategy | undefined;

  // Step 3: Handle conflicts if any
  if (hasConflicts(result)) {
    const { strategy: autoStrategy, unresolvedConflicts } =
      buildAutoResolutionStrategy({ conflicts: result.conflicts });

    // Track auto-resolved links
    for (const [skillId, resolution] of Object.entries(autoStrategy)) {
      if (resolution.action === "link") {
        const conflict = result.conflicts.find((c) => c.skillId === skillId);
        if (conflict?.latestVersion != null) {
          linkedSkillVersions.set(skillId, conflict.latestVersion);
        }
      }
    }

    // Apply --resolve strategy to remaining unresolved conflicts
    let stillUnresolved = unresolvedConflicts;
    if (resolve != null && unresolvedConflicts.length > 0) {
      const applied = applyResolveStrategy({
        conflicts: unresolvedConflicts,
        resolve,
        getConflictId: ({ conflict }) => conflict.skillId,
      });
      Object.assign(autoStrategy, applied.resolutions);
      stillUnresolved = applied.stillUnresolved;
    }

    // If all can be auto-resolved, retry immediately
    if (stillUnresolved.length === 0) {
      uploadSpinner.message(
        `Auto-resolving ${Object.keys(autoStrategy).length} skill(s)...`,
      );

      lastSkillResolutionStrategy = autoStrategy;
      result = await runUpload({
        resolutionStrategy: autoStrategy,
        inlineSkillIds,
        inlineSubagentIds,
      });
    } else if (nonInteractive) {
      // Non-interactive mode with unresolved conflicts
      uploadSpinner.stop("Upload blocked");

      note(formatConflictsForNote({ conflicts: result.conflicts }), "Error");

      log.error(red({ text: "Upload failed: unresolved skill conflicts" }));
      return null;
    } else {
      // Interactive resolution needed
      uploadSpinner.stop("Skill conflicts detected");

      let interactiveStrategy: SkillResolutionStrategy | null = null;

      if (unresolvedConflicts.length > 1) {
        // Show all conflicts in a note, then ask batch vs one-by-one
        note(
          formatUnresolvedConflictsForNote({ conflicts: unresolvedConflicts }),
          `${unresolvedConflicts.length} conflicts require resolution`,
        );

        const batchChoice = unwrapPrompt({
          value: await select({
            message: "How would you like to resolve these conflicts?",
            options: [
              {
                value: "all-same" as const,
                label: "Resolve all the same way",
                hint: "Apply a single resolution to all conflicts",
              },
              {
                value: "one-by-one" as const,
                label: "Choose one-by-one",
                hint: "Resolve each conflict individually",
              },
            ],
          }),
          cancelMessage: cancelMsg,
        });

        if (batchChoice == null) {
          return null;
        }

        if (batchChoice === "all-same") {
          interactiveStrategy = await resolveAllConflictsSameWay({
            conflicts: unresolvedConflicts,
            skillsetName,
            cancelMessage: cancelMsg,
          });
        } else {
          interactiveStrategy = await resolveConflictsInFlow({
            conflicts: unresolvedConflicts,
            skillsetName,
            cancelMessage: cancelMsg,
            onReadLocalSkillMd: callbacks.onReadLocalSkillMd,
          });
        }
      } else {
        // Single unresolved conflict — go straight to individual resolution
        interactiveStrategy = await resolveConflictsInFlow({
          conflicts: unresolvedConflicts,
          skillsetName,
          cancelMessage: cancelMsg,
          onReadLocalSkillMd: callbacks.onReadLocalSkillMd,
        });
      }

      if (interactiveStrategy == null) {
        return null;
      }

      // Track resolution actions
      for (const [skillId, resolution] of Object.entries(interactiveStrategy)) {
        if (resolution.action === "link") {
          const conflict = unresolvedConflicts.find(
            (c) => c.skillId === skillId,
          );
          if (conflict?.latestVersion != null) {
            linkedSkillVersions.set(skillId, conflict.latestVersion);
          }
          // For changed-content "Use Existing", record the canonical SKILL.md
          // so the sync layer can overwrite the local file. The UI hint
          // promises "discard any local changes" — make it true.
          if (
            conflict != null &&
            conflict.contentUnchanged !== true &&
            conflict.existingSkillMd != null
          ) {
            linkedSkillsToReplace.set(skillId, conflict.existingSkillMd);
          }
        } else if (resolution.action === "namespace") {
          namespacedSkillIds.add(skillId);
        }
      }

      // Merge strategies
      const combinedStrategy: SkillResolutionStrategy = {
        ...autoStrategy,
        ...interactiveStrategy,
      };

      // Retry upload with resolution strategy
      lastSkillResolutionStrategy = combinedStrategy;
      uploadSpinner.start("Uploading with resolutions...");
      result = await runUpload({
        resolutionStrategy: combinedStrategy,
        inlineSkillIds,
        inlineSubagentIds,
      });
    }
  }

  // Step 3b: Handle subagent conflicts if any
  if (hasSubagentConflicts(result)) {
    uploadSpinner.message("Resolving subagent conflicts...");
    const subagentConflicts = result.subagentConflicts;

    // Auto-resolve unchanged subagents (same pattern as skills)
    const autoResolved: SubagentResolutionStrategy = {};
    const unresolvedSubagentConflicts: Array<SubagentConflict> = [];

    for (const conflict of subagentConflicts) {
      if (
        conflict.contentUnchanged === true &&
        conflict.availableActions.includes("link")
      ) {
        autoResolved[conflict.subagentId] = { action: "link" };
        if (conflict.latestVersion != null) {
          linkedSubagentVersions.set(
            conflict.subagentId,
            conflict.latestVersion,
          );
        }
      } else {
        unresolvedSubagentConflicts.push(conflict);
      }
    }

    // Apply --resolve strategy to remaining unresolved subagent conflicts
    let stillUnresolvedSubagents = unresolvedSubagentConflicts;
    if (resolve != null && unresolvedSubagentConflicts.length > 0) {
      const applied = applyResolveStrategy({
        conflicts: unresolvedSubagentConflicts,
        resolve,
        getConflictId: ({ conflict }) => conflict.subagentId,
      });
      Object.assign(autoResolved, applied.resolutions);
      stillUnresolvedSubagents = applied.stillUnresolved;
    }

    if (stillUnresolvedSubagents.length === 0) {
      uploadSpinner.message(
        `Auto-resolving ${Object.keys(autoResolved).length} subagent(s)...`,
      );
      result = await runUpload({
        resolutionStrategy: lastSkillResolutionStrategy,
        subagentResolutionStrategy: autoResolved,
        inlineSkillIds,
        inlineSubagentIds,
      });
    } else if (nonInteractive) {
      uploadSpinner.stop("Upload blocked");
      log.error(red({ text: "Upload failed: unresolved subagent conflicts" }));
      return null;
    } else {
      uploadSpinner.stop("Subagent conflicts detected");

      // Resolve subagent conflicts interactively (reuse skill conflict resolver adapted for subagents)
      const subagentStrategy: SubagentResolutionStrategy = {};

      for (const conflict of unresolvedSubagentConflicts) {
        // Build options for this subagent conflict
        const skillLikeConflict: SkillConflict = {
          skillId: conflict.subagentId,
          exists: conflict.exists,
          canPublish: conflict.canPublish,
          latestVersion: conflict.latestVersion,
          owner: conflict.owner,
          availableActions:
            conflict.availableActions as unknown as Array<SkillResolutionAction>,
          contentUnchanged: conflict.contentUnchanged,
          existingSkillMd: conflict.existingSubagentMd,
          fileChanges: conflict.fileChanges,
        };
        const options = buildResolutionOptions({
          conflict: skillLikeConflict,
          skillsetName,
          hasDiffCallback: callbacks.onReadLocalSubagentMd != null,
        });
        const defaultAction = getDefaultAction({ conflict: skillLikeConflict });

        const message = `Resolve subagent conflict for "${conflict.subagentId}"${conflict.latestVersion != null ? ` (current: v${conflict.latestVersion})` : ""}`;

        const subagentFileCount = countFileChanges({
          fileChanges: conflict.fileChanges,
        });
        if (subagentFileCount > 0 && conflict.fileChanges != null) {
          note(
            formatFileChangesForNote({ fileChanges: conflict.fileChanges }),
            `Files changed for "${conflict.subagentId}" (${subagentFileCount})`,
          );
        }

        let action: ConflictSelectAction | null = null;

        while (action == null || action === "viewDiff") {
          action = unwrapPrompt({
            value: await select({
              message,
              options,
              initialValue: defaultAction,
            }),
            cancelMessage: cancelMsg,
          });

          if (action == null) return null;

          if (action === "viewDiff") {
            if (
              callbacks.onReadLocalSubagentMd != null &&
              conflict.existingSubagentMd != null
            ) {
              const localContent = await callbacks.onReadLocalSubagentMd({
                subagentId: conflict.subagentId,
              });

              if (localContent == null) {
                note(
                  "Local SUBAGENT.md not found for this subagent.",
                  `Diff unavailable for "${conflict.subagentId}"`,
                );
              } else {
                const diffContent = formatDiffForNote({
                  existingContent: conflict.existingSubagentMd,
                  localContent,
                });
                note(diffContent, `Diff for "${conflict.subagentId}"`);
              }
            }
          }
        }

        if (action === "link") {
          if (conflict.latestVersion != null) {
            linkedSubagentVersions.set(
              conflict.subagentId,
              conflict.latestVersion,
            );
          }
          // For changed-content "Use Existing", record the canonical
          // SUBAGENT.md so the sync layer can overwrite the local file.
          if (
            conflict.contentUnchanged !== true &&
            conflict.existingSubagentMd != null
          ) {
            linkedSubagentsToReplace.set(
              conflict.subagentId,
              conflict.existingSubagentMd,
            );
          }
        }

        if (action === "updateVersion") {
          const suggestedVersion = getSuggestedVersion({
            currentVersion: conflict.latestVersion,
          });
          const version = unwrapPrompt({
            value: await text({
              message: `Enter new version for "${conflict.subagentId}"`,
              defaultValue: suggestedVersion,
              validate: (value) => {
                if (!semver.valid(value)) {
                  return "Please enter a valid semver version (e.g., 1.0.0)";
                }
                return undefined;
              },
            }),
            cancelMessage: cancelMsg,
          });

          if (version == null) return null;

          subagentStrategy[conflict.subagentId] = {
            action: "updateVersion",
            version,
          };
        } else {
          subagentStrategy[conflict.subagentId] = { action };
        }
      }

      // Merge auto-resolved and interactive strategies
      const combinedSubagentStrategy: SubagentResolutionStrategy = {
        ...autoResolved,
        ...subagentStrategy,
      };
      uploadSpinner.start("Uploading with subagent resolutions...");
      result = await runUpload({
        resolutionStrategy: lastSkillResolutionStrategy,
        subagentResolutionStrategy: combinedSubagentStrategy,
        inlineSkillIds,
        inlineSubagentIds,
      });
    }
  }

  // Step 4: Handle final result
  if (!result.success) {
    uploadSpinner.stop("Upload failed");

    if ("error" in result) {
      log.error(result.error);
    } else if (!hasConflicts(result) && !hasSubagentConflicts(result)) {
      // Unexpected upload result shape. Surface diagnostic detail so future
      // client/server protocol drift is visible instead of silently swallowed.
      let preview: string;
      try {
        preview = JSON.stringify(result).slice(0, 500);
      } catch {
        preview = String(result).slice(0, 500);
      }
      log.error(
        `Unexpected upload result shape from registrar (no recognizable error or conflict variant). Raw preview: ${preview}`,
      );
    }

    log.error(red({ text: "Upload failed" }));
    return null;
  }

  uploadSpinner.stop("Uploaded");

  // Step 5: Show summary
  const skillSummary = formatSkillSummaryForNote({
    extractedSkills: result.extractedSkills,
    linkedSkillVersions,
    namespacedSkillIds,
    inlineSkillIds,
  });

  const summaryLines: Array<string> = [];

  if (skillSummary != null) {
    summaryLines.push(skillSummary);
    summaryLines.push("");
  }

  // Format subagent summary
  const extractedSubagents = result.extractedSubagents;
  if (extractedSubagents != null) {
    const succeeded = extractedSubagents.succeeded ?? [];
    const failed = extractedSubagents.failed ?? [];

    if (succeeded.length > 0 || failed.length > 0) {
      summaryLines.push("Subagents:");
      if (succeeded.length > 0) {
        summaryLines.push("  Extracted:");
        for (const subagent of succeeded) {
          summaryLines.push(`    - ${subagent.name}@${subagent.version}`);
        }
      }
      if (failed.length > 0) {
        summaryLines.push("  Failed:");
        for (const subagent of failed) {
          summaryLines.push(`    - ${subagent.name}: ${subagent.reason}`);
        }
      }
      summaryLines.push("");
    }
  }

  summaryLines.push("Others can install it with:");
  summaryLines.push(`  nori-skillsets download ${profileDisplayName}`);

  note(summaryLines.join("\n"), "Upload Summary");

  return {
    version: result.version,
    extractedSkills: result.extractedSkills,
    extractedSubagents: result.extractedSubagents,
    linkedSkillVersions,
    linkedSubagentVersions,
    linkedSkillsToReplace,
    linkedSubagentsToReplace,
    namespacedSkillIds,
    inlineSkillIds,
    statusMessage: `Uploaded ${bold({ text: `${profileDisplayName}@${result.version}` })}`,
  };
};
