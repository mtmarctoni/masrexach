import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { parse } from "yaml";

const workflow = (name: string) => parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));

it("pins all external actions and keeps untrusted PR triggers secret-free", () => {
  for (const file of readdirSync(".github/workflows").filter((file) => file.endsWith(".yml"))) {
    const config = parse(readFileSync(`.github/workflows/${file}`, "utf8"));
    expect(config.on, file).not.toHaveProperty("pull_request_target");
    for (const job of Object.values(config.jobs) as {
      uses?: string;
      secrets?: unknown;
      steps?: { uses?: string }[];
    }[]) {
      expect(job.secrets, file).not.toBe("inherit");
      for (const action of [job, ...(job.steps ?? [])]) {
        if (action.uses && !action.uses.startsWith("./")) {
          expect(action.uses, file).toMatch(/@[a-f0-9]{40}$/);
        }
      }
    }
  }
});

it("reads secrets only by name, never all of them at once", () => {
  for (const file of readdirSync(".github/workflows").filter((file) => file.endsWith(".yml"))) {
    // Parsed first, so that comments do not count.
    const config = JSON.stringify(parse(readFileSync(`.github/workflows/${file}`, "utf8")));
    expect(config, file).not.toMatch(/\$\{\{[^}]*\bsecrets\b(?!\.\w)/);
  }
});

it("limits credential-bearing previews to trusted same-repository PRs", () => {
  const config = workflow("deploy-preview");
  const condition: string = config.jobs.preview.if;
  expect(condition).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  expect(condition).toContain("github.event.pull_request.draft == false");
  expect(condition).toContain("github.actor != 'dependabot[bot]'");
  expect(condition).toContain("github.event.pull_request.user.login != 'dependabot[bot]'");
  expect(condition).toContain("needs.release-validation.outputs.is_release != 'true'");
  expect(condition).not.toContain("||");
  expect(config.permissions).toEqual({ contents: "read" });
  expect(config.jobs.preview.permissions).toEqual({ contents: "read", "pull-requests": "write" });
});

it("excludes the font license after including source paths in Lighthouse triggers", () => {
  const paths: string[] = workflow("lighthouse").on.pull_request.paths;
  expect(paths).toContain("!src/assets/fonts/OFL.txt");
  expect(paths.indexOf("!src/assets/fonts/OFL.txt")).toBeGreaterThan(paths.indexOf("src/**"));
  // Keep the exception narrow: real font, content and image changes still trigger audits.
  expect(paths.filter((path) => path.startsWith("!"))).toEqual(["!src/assets/fonts/OFL.txt"]);
});

it("keeps optional link-check setup failures non-blocking but Lighthouse failures blocking", () => {
  const steps = workflow("lighthouse").jobs.lighthouse.steps;
  const links = steps.find(
    (step: { name: string }) => step.name === "Internal link check (non-blocking)",
  );
  expect(links["continue-on-error"]).toBe(true);
  expect(links.with.fail).toBe(false);
  const audit = steps.find(
    (step: { name: string }) => step.name === "Lighthouse CI (mobile emulation)",
  );
  expect(audit["continue-on-error"]).not.toBe(true);
  expect(workflow("lighthouse").jobs.lighthouse["continue-on-error"]).not.toBe(true);
});

it("reports the required preview check even for Actions-only and documentation-only PRs", () => {
  const config = workflow("deploy-preview");
  expect(config.on.pull_request).not.toHaveProperty("paths");
  expect(config.on.pull_request).not.toHaveProperty("paths-ignore");
  expect(config.on.pull_request.types).toEqual([
    "opened",
    "synchronize",
    "reopened",
    "ready_for_review",
  ]);
  expect(config.jobs.preview.name).toBe("Cloudflare preview version");
});

it("fails staging deployment when verification of the deployed commit fails", () => {
  const job = workflow("deploy-staging").jobs.deploy;
  const smoke = job.steps.find((step: { name?: string }) => step.name === "Smoke test");
  expect(smoke).toBeDefined();
  expect(smoke.run).toBe(
    'node scripts/smoke.mjs https://masrexach-staging.marctonimas.com "$GITHUB_SHA"',
  );
  expect(smoke["continue-on-error"]).not.toBe(true);
  expect(job["continue-on-error"]).not.toBe(true);
});

it("filters optional Lighthouse jobs to deploy-relevant changes", () => {
  const paths = workflow("lighthouse").on.pull_request.paths;
  for (const path of [
    "pnpm-workspace.yaml",
    "tsconfig.json",
    "src/**",
    "public/**",
    "scripts/**",
    "package.json",
    "pnpm-lock.yaml",
    "astro.config.*",
  ]) {
    expect(paths).toContain(path);
  }
  expect(paths).not.toContain("docs/**");
  expect(paths).toContain(".github/workflows/lighthouse.yml");
});

it("offers the configured full Lighthouse audit and shares Slow 4G settings with routine runs", () => {
  const config = JSON.parse(readFileSync(".lighthouserc.json", "utf8"));
  expect(config.ci.collect.settings.throttling.cpuSlowdownMultiplier).toBe(4);
  expect(workflow("lighthouse").on).toHaveProperty("workflow_dispatch");
  const require = createRequire(import.meta.url);
  const routine = require("../lighthouse-routine.cjs");
  expect(routine.ci.collect.url).toEqual([
    "http://localhost/",
    "http://localhost/catalogo/",
    "http://localhost/catalogo/albufera/",
  ]);
  expect(config.ci.collect.url).toEqual(expect.arrayContaining(routine.ci.collect.url));
  expect(routine.ci.collect.settings).toEqual(config.ci.collect.settings);
  expect(routine.ci.assert).toEqual(config.ci.assert);
  const auditStep = workflow("lighthouse").jobs.lighthouse.steps.find(
    (step: { name: string }) => step.name === "Lighthouse CI (mobile emulation)",
  );
  expect(auditStep.run).toContain(
    'if [ "$EVENT_NAME" = "workflow_dispatch" ]; then\n  pnpm lighthouse',
  );
  // Reading the routine configuration must not change the on-disk full audit.
  expect(JSON.parse(readFileSync(".lighthouserc.json", "utf8"))).toEqual(config);
});

it("runs every built-page test on the production build, before staging overwrites it", () => {
  const steps: { name?: string; run?: string; env?: Record<string, string> }[] =
    workflow("ci").jobs.quality.steps;
  const position = (name: string) => steps.findIndex((step) => step.name === name);
  const index = position("Verify built production pages");
  expect(index).toBeGreaterThan(position("Build"));
  expect(index).toBeLessThan(position("Build and verify staging Worker"));
  expect(steps[index].env).toEqual({
    PUBLIC_BUILD_TYPE: "Production",
    THUMBNAIL_VERIFY_BUILD: "1",
    FONT_VERIFY_BUILD: "1",
  });
  // A new test that needs a finished build must be added to the step by name.
  const builtPageTests = readdirSync("tests")
    .map((file) => `tests/${file}`)
    .filter((file) =>
      /process\.env\.(THUMBNAIL|FONT)_VERIFY_BUILD/.test(readFileSync(file, "utf8")),
    );
  expect(steps[index].run?.match(/tests\/\S+/g)?.sort()).toEqual(builtPageTests.sort());
});
