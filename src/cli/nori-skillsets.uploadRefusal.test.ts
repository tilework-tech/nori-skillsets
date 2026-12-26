/**
 * Runs the built CLI against a local registrar that refuses v1 uploads, so the
 * real spinner, framing and exit handlers are exercised together.
 */

import { execFile, execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const cliPath = path.resolve("build/src/cli/nori-skillsets.js");
const v2RegistrarUrl = "https://acme.example.test/registrar-v2/";
const serverError =
  "This organization has moved to skillsets v2, so v1 uploads are refused. " +
  `Edit and publish in ${v2RegistrarUrl} with nori-skillsets v2 instead.`;

describe("built CLI uploads refused by an org on skillsets v2", () => {
  let homeDir: string;
  let server: Server;
  let registrarUrl: string;
  let uploadRequests: Array<string>;

  beforeAll(() => {
    execFileSync("npm", ["run", "build"], { stdio: "pipe" });
  });

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(tmpdir(), "nori-upload-refusal-"));
    uploadRequests = [];
    server = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        const isUpload = request.method === "PUT";
        if (isUpload) {
          uploadRequests.push(request.url ?? "");
        }
        response.writeHead(isUpload ? 410 : 404, {
          "Content-Type": "application/json",
        });
        response.end(
          JSON.stringify(
            isUpload
              ? {
                  error: serverError,
                  code: "V1_UPLOADS_REFUSED",
                  v2RegistrarUrl,
                }
              : { error: "Not found" },
          ),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (address == null || typeof address === "string") {
      throw new Error("fake registrar did not bind a TCP port");
    }
    registrarUrl = `http://127.0.0.1:${address.port}`;

    const skillsetDir = path.join(
      homeDir,
      ".nori",
      "profiles",
      "personal",
      "my-profile",
    );
    const skillDir = path.join(skillsetDir, "skills", "my-skill");
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillsetDir, "nori.json"),
      JSON.stringify({ name: "my-profile", version: "1.0.0" }),
    );
    await fs.writeFile(path.join(skillsetDir, "AGENTS.md"), "# My profile\n");
    await fs.writeFile(
      path.join(skillDir, "nori.json"),
      JSON.stringify({ name: "my-skill", version: "1.0.0" }),
    );
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: my-skill\ndescription: Test skill\n---\n\n# My skill\n",
    );
    await fs.writeFile(
      path.join(homeDir, ".nori-config.json"),
      JSON.stringify({
        installDir: path.join(homeDir, ".claude"),
        autoupdate: "disabled",
        auth: {
          username: "user@example.com",
          organizationUrl: registrarUrl,
          idToken: "test-id-token",
          idTokenExpiresAt: Date.now() + 600_000,
        },
      }),
    );
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error == null ? resolve() : reject(error)));
    });
    await fs.rm(homeDir, { recursive: true, force: true });
  });

  const runCli = (args: {
    cliArgs: Array<string>;
  }): Promise<{ exitCode: number | string; output: string }> => {
    const { cliArgs } = args;
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [cliPath, ...cliArgs, "--registry", registrarUrl],
        {
          cwd: homeDir,
          env: {
            PATH: process.env.PATH,
            CI: "1",
            FORCE_COLOR: "0",
            HOME: homeDir,
            NORI_GLOBAL_CONFIG: homeDir,
            NORI_NO_ANALYTICS: "1",
          },
          timeout: 8_000,
        },
        (error, stdout, stderr) =>
          resolve({
            exitCode: error == null ? 0 : (error.code ?? "killed"),
            output: stdout + stderr,
          }),
      );
    });
  };

  const modes: Array<[string, Array<string>]> = [
    ["default", []],
    ["--non-interactive", ["--non-interactive"]],
    ["--silent", ["--silent"]],
  ];

  it.each(modes)(
    "upload reports the refusal as a failure and how to publish the skillset in %s mode",
    async (_mode, flags) => {
      const { exitCode, output } = await runCli({
        cliArgs: [...flags, "upload", "my-profile"],
      });

      expect(exitCode).toBe(1);
      expect(output).not.toMatch(/cancell?ed/i);
      expect(output.split(serverError)).toHaveLength(2);
      expect(output).toContain(
        "nori-sessions skillsets pull --name my-profile --dir <new-folder>",
      );
      expect(output).toContain(
        "nori-sessions skillsets publish --name my-profile --dir <new-folder>",
      );
      expect(uploadRequests).toEqual(["/api/skillsets/my-profile/skillset"]);
    },
  );

  it.each(modes)(
    "upload-skill reports the refusal as a failure and how to publish the skill in %s mode",
    async (_mode, flags) => {
      const { exitCode, output } = await runCli({
        cliArgs: [
          ...flags,
          "upload-skill",
          "my-skill",
          "--skillset",
          "personal/my-profile",
        ],
      });

      expect(exitCode).toBe(1);
      expect(output).not.toMatch(/cancell?ed/i);
      expect(output.split(serverError)).toHaveLength(2);
      expect(output).toContain(
        `Edit and publish the skill "my-skill" in ${v2RegistrarUrl}.`,
      );
      expect(uploadRequests).toEqual(["/api/skills/my-skill/skill"]);
    },
  );
});
