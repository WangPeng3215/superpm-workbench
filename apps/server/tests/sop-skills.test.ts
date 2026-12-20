import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { defaultSopNodes } from "../../../packages/shared/src/sop.js";
import { getSopSkills } from "../src/services/sop-skills.js";

const digest = (skill: ReturnType<typeof getSopSkills>[number]) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        instructions: skill.instructions,
        resources: [...skill.resources].sort((a, b) =>
          a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
        ),
      }),
    )
    .digest("hex");

describe("pinned SOP Skill catalog", () => {
  const customIds = [
    "superpm-scope-decision",
    "superpm-delivery-followup",
    "superpm-acceptance-review",
  ];
  const assertHarnessConfirmation = (body: string) => {
    expect(body).not.toMatch(
      /Never auto-confirm, skip, advance or mark a node accepted|Never auto-approve|不能自动批准/i,
    );
    for (const mode of ["ai_auto", "ai_review", "human"])
      expect(body).toContain(mode);
    expect(body).toContain("executionMode");
    expect(body).toMatch(
      /ai_auto[^\n]*(?:self-check|自评)[^\n]*sop\.execution\.confirm/,
    );
    expect(body).toMatch(
      /ai_review[^\n]*(?:explicit user confirmation|用户明确确认)[^\n]*(?:reason|理由)/,
    );
    expect(body).toMatch(
      /human[^\n]*waiting_external[^\n]*(?:actual user|用户实际)/,
    );
    for (const action of ["input", "skip", "return", "lifecycle"]) {
      expect(body).toContain(`sop.execution.${action}`);
    }
    expect(body).toMatch(
      /(?:Within actual authorization in the current conversation|其他操作也须在当前对话的实际授权范围内)/,
    );
    expect(body).toMatch(/(?:Explain each wait|每次等待须说明)/);
    expect(body).toMatch(/(?:Never invent user confirmation|不能捏造用户确认)/);
    expect(body).toMatch(/(?:Never fabricate|不能[^\n]*虚构执行)/);
    expect(body).toMatch(/(?:No second web confirmation|无需再次网页确认)/);
  };

  it.each(getSopSkills())(
    "keeps $id owned instructions and adapter aligned with Harness confirmation",
    (skill) => {
      assertHarnessConfirmation(skill.instructions);
      assertHarnessConfirmation(
        skill.resources.find((item) => item.path === "superpm-adapter.md")!
          .content,
      );
    },
  );

  it.each(customIds)(
    "keeps discoverable %s aligned with Harness confirmation",
    (id) => {
      assertHarnessConfirmation(
        readFileSync(
          new URL(`../../../.agents/skills/${id}/SKILL.md`, import.meta.url),
          "utf8",
        ),
      );
    },
  );

  it("contains executable pinned bodies for every default node Skill", () => {
    const skills = getSopSkills();
    const ids = [
      ...new Set(defaultSopNodes.flatMap((node) => node.skillIds)),
    ].sort();
    expect(skills.map((skill) => skill.id).sort()).toEqual(ids);
    for (const skill of skills) {
      expect(skill.instructions.length).toBeGreaterThan(500);
      expect(skill.version).toBeTruthy();
      expect(skill.source).toBeTruthy();
      expect(skill.instructions).not.toMatch(
        /TODO|TBD|content goes here|fetch latest/i,
      );
      expect(
        skill.resources.some(
          (resource) => resource.path === "superpm-adapter.md",
        ),
      ).toBe(true);
      expect(skill.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(skill.digest).toBe(digest(skill));
      expect(
        new Set(skill.resources.map((resource) => resource.path)).size,
      ).toBe(skill.resources.length);
      expect(
        skill.resources.every((resource) => resource.content.trim().length > 0),
      ).toBe(true);
    }
  });

  it("returns independent snapshots with stable hashes, including resource contents", () => {
    const first = getSopSkills();
    const second = getSopSkills();
    expect(first).toEqual(second);
    const skill = first[0];
    skill.instructions += " Changed locally.";
    skill.resources[0].content += " Changed locally.";
    expect(digest(skill)).not.toBe(skill.digest);
    expect(getSopSkills()).toEqual(second);
  });

  it("ships source attributions and the managed adaptations' dependency boundaries", () => {
    for (const skill of getSopSkills().filter(
      (item) => !item.id.startsWith("superpm-") && item.id !== "ui-ux-pro-max",
    )) {
      expect(skill.source).toMatch(/[a-f0-9]{40}/);
      expect(
        skill.resources.some((resource) => /LICENSE/.test(resource.path)),
      ).toBe(true);
      const adapter = skill.resources.find(
        (resource) => resource.path === "superpm-adapter.md",
      )!.content;
      expect(adapter).toContain("superPM");
    }
    const prd = getSopSkills().find((skill) => skill.id === "prd-development")!;
    expect(
      prd.resources.some((resource) => resource.path === "dependencies.json"),
    ).toBe(true);
    const ui = getSopSkills().find((skill) => skill.id === "ui-ux-pro-max")!;
    expect(ui.delivery).toBe("local");
    expect(
      ui.resources.some((resource) => resource.path === "local-manifest.json"),
    ).toBe(true);
    const localManifest = JSON.parse(
      ui.resources.find((item) => item.path === "local-manifest.json")!.content,
    ) as {
      files: { path: string; sha256: string; bytes: number }[];
      packageDigest: string;
    };
    expect(
      createHash("sha256")
        .update(JSON.stringify(localManifest.files))
        .digest("hex"),
    ).toBe(localManifest.packageDigest);
    expect(
      localManifest.files.some((item) => item.path === "scripts/search.py"),
    ).toBe(true);
    expect(
      localManifest.files.some((item) => item.path.startsWith("data/")),
    ).toBe(true);
    expect(
      ui.resources.find((item) => item.path === "local-preflight.py")!.content,
    ).toBe(
      readFileSync(
        new URL("../src/sop/local-preflight.py", import.meta.url),
        "utf8",
      ).replace(/\r\n/g, "\n"),
    );
  });

  it("keeps custom executable bodies identical to discoverable local Skills", () => {
    for (const id of [
      "superpm-scope-decision",
      "superpm-delivery-followup",
      "superpm-acceptance-review",
    ]) {
      const skill = getSopSkills().find((item) => item.id === id)!;
      // Git may check out Markdown as CRLF; compare its canonical text body.
      expect(skill.instructions).toBe(
        readFileSync(
          new URL(`../../../.agents/skills/${id}/SKILL.md`, import.meta.url),
          "utf8",
        ).replace(/\r\n/g, "\n"),
      );
    }
  });

  it("preserves exact upstream files and their recorded source hashes", () => {
    for (const skill of getSopSkills().filter(
      (item) => item.delivery === "managed" && !item.id.startsWith("superpm-"),
    )) {
      const provenance = JSON.parse(
        skill.resources.find((item) => item.path === "source.json")!.content,
      ) as { files: { path: string; sha256: string }[] };
      for (const file of provenance.files) {
        const relative = file.path.slice(
          file.path.lastIndexOf(`/${skill.id}/`) + skill.id.length + 2,
        );
        const body = skill.resources.find(
          (item) => item.path === `upstream/${relative}`,
        );
        expect(body, `${skill.id}: ${file.path}`).toBeDefined();
        expect(createHash("sha256").update(body!.content).digest("hex")).toBe(
          file.sha256,
        );
      }
      if (
        ![
          "grilling",
          "discovery-interview-prep",
          "prioritization-advisor",
        ].includes(skill.id)
      ) {
        expect(
          skill.resources.some((item) => item.path === "upstream/template.md"),
        ).toBe(true);
      }
    }
  });

  it("preserves all pinned provenance, dependencies and licenses while owned adapters change", () => {
    const unchangedResources = getSopSkills().map(
      ({ id, source, delivery, resources }) => ({
        id,
        source,
        delivery,
        resources: resources.filter(
          (resource) => resource.path !== "superpm-adapter.md",
        ),
      }),
    );
    expect(
      unchangedResources.reduce(
        (count, skill) => count + skill.resources.length,
        0,
      ),
    ).toBe(75);
    // Recorded from the pre-custom-workflow MVP; independent of owned adapter instructions/version.
    expect(
      createHash("sha256")
        .update(JSON.stringify(unchangedResources))
        .digest("hex"),
    ).toBe("876258901a2183779eff1c011dba787736184ece55a8bf80704a454134d1e65e");
  });

  it("bundles the complete catalog independently of source files and network access", async () => {
    const bundled = await build({
      entryPoints: [
        new URL(
          "../src/services/sop-skills.ts",
          import.meta.url,
        ).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      ],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    const code = bundled.outputFiles[0].text;
    expect(code).not.toMatch(/fetch\(|readFileSync\(|https?\.get\(/);
    const standalone = await import(
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
    );
    expect(standalone.getSopSkills()).toEqual(getSopSkills());
  });
});
