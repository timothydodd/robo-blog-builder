// git-commit publish plugin
//
// Stages the specified paths, creates a commit if there are changes, and
// optionally pushes. Returns silently (no-op) when there's nothing to commit
// — so `publish` is idempotent.
//
// Usage in robo-blog.config.mjs:
//
//   import gitCommit from "./robo-blog-builder/plugins/git-commit.mjs";
//   export default {
//     publish: [
//       gitCommit({ paths: ["content", "site"], message: "publish", push: true }),
//     ],
//   };

import { spawn } from "node:child_process";

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

async function git(args, cwd) {
  return run("git", args, { cwd });
}

export default function gitCommit(options = {}) {
  const {
    paths = ["content", "site"],
    message = "publish",
    push = false,
    remote = "origin",
    branch = null, // null = current branch
  } = options;

  return {
    name: "git-commit",
    async publish({ configDir, logger }) {
      const cwd = configDir;

      // Sanity: must be a git repo.
      const repoCheck = await git(["rev-parse", "--is-inside-work-tree"], cwd);
      if (repoCheck.code !== 0) {
        throw new Error(`git-commit: ${cwd} is not a git repository`);
      }

      await git(["add", "--", ...paths], cwd);

      // Any staged changes for the configured paths?
      const diff = await git(["diff", "--cached", "--quiet", "--", ...paths], cwd);
      if (diff.code === 0) {
        logger.info("no changes to commit");
        return;
      }
      if (diff.code !== 1) {
        // diff --quiet returns 0 (no diff) or 1 (diff). Anything else is an error.
        throw new Error(`git diff failed: ${diff.stderr || diff.stdout}`);
      }

      const commit = await git(["commit", "-m", message, "--", ...paths], cwd);
      if (commit.code !== 0) {
        throw new Error(`git commit failed: ${commit.stderr || commit.stdout}`);
      }
      logger.info(commit.stdout.trim().split("\n").pop() || "committed");

      if (push) {
        const target = branch
          ? [remote, branch]
          : [remote, "HEAD"];
        const pushResult = await git(["push", ...target], cwd);
        if (pushResult.code !== 0) {
          throw new Error(`git push failed: ${pushResult.stderr || pushResult.stdout}`);
        }
        logger.info(`pushed to ${remote}${branch ? `/${branch}` : ""}`);
      }
    },
  };
}
