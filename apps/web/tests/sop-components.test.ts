import { readFileSync } from "node:fs";
import { compileScript, compileTemplate, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import * as icons from "@element-plus/icons-vue";
import * as shared from "@superpm/shared";
import recommendedConfig from "../src/features/sop/recommended-workflow.json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as model from "../src/features/sop/model";
import * as auth from "../src/stores/auth";
import { ApiError, errorMessage } from "../src/api/client";

const api = {
  scanSkills: vi.fn(),
  skillVersions: vi.fn(),
  previewDeployment: vi.fn(),
  deploySkill: vi.fn(),
  listCapabilities: vi.fn(),
  getCapability: vi.fn(),
  previewSkill: vi.fn(),
  createCapability: vi.fn(),
  updateCapability: vi.fn(),
  listLibraryTemplates: vi.fn(),
  createLibraryTemplate: vi.fn(),
  getLibraryTemplate: vi.fn(),
  updateLibraryTemplate: vi.fn(),
  deleteLibraryTemplate: vi.fn(),
  applyLibraryTemplate: vi.fn(),
  createWorkflowFromTemplate: vi.fn(),
  exportLibraryTemplate: vi.fn(),
  previewConfig: vi.fn(),
  importConfig: vi.fn(),
  exportConfig: vi.fn(),
  listWorkflows: vi.fn(),
  createWorkflow: vi.fn(),
  getWorkflow: vi.fn(),
  saveWorkflow: vi.fn(),
  publishWorkflow: vi.fn(),
  copyWorkflow: vi.fn(),
  setWorkflowStatus: vi.fn(),
  deleteWorkflow: vi.fn(),
  listWorkflowVersions: vi.fn(),
  getWorkflowVersion: vi.fn(),
  restoreWorkflowVersion: vi.fn(),
  saveDefinition: vi.fn(),
  publishDefinition: vi.fn(),
  definitionVersions: vi.fn(),
  definitionVersion: vi.fn(),
  restoreDefinitionVersion: vi.fn(),
  overview: vi.fn(),
  getRun: vi.fn(),
  harnessBindings: vi.fn(),
  createHarnessBinding: vi.fn(),
  updateHarnessBindingPermissions: vi.fn(),
  revokeHarnessBinding: vi.fn(),
  listRunsForRequirement: vi.fn(),
  previewRequirementSync: vi.fn(),
  confirmRequirementSync: vi.fn(),
  feedback: vi.fn(),
  createFeedback: vi.fn(),
  exportFeedback: vi.fn(),
};
const confirm = vi.fn();
const message = { success: vi.fn(), warning: vi.fn() };
const focusCanvasNode = vi.fn();
const disposers: (() => void)[] = [];
const route = vue.reactive({ query: {} as Record<string, string> });
const routerPush = vi.fn(async () => undefined);
const definition = () => ({
  name: "产品 SOP",
  description: "",
  nodes: structuredClone(shared.defaultSopNodes),
});
const skills = [
  ...new Set(shared.defaultSopNodes.flatMap((node) => node.skillIds)),
].map((id) => ({
  id,
  name: id,
  version: "1",
  digest: "a".repeat(64),
  source: "catalog",
  delivery: "managed",
}));
const template = (): shared.SopTemplate => ({
  version: 1,
  draft: definition(),
  published: null,
});
const workflow = (
  id = "workflow-a",
  name = "同名流程",
): shared.SopWorkflowDetail => ({
  id,
  name,
  description: "工作流说明",
  status: "active",
  draftVersion: 1,
  publishedVersion: null,
  nodeCount: 0,
  runCount: 0,
  lastRunAt: null,
  template: {
    workflowId: id,
    version: 1,
    draft: { name, description: "", nodes: [] },
    published: null,
  },
});
const replaceRoute = vi.fn(
  async (location: { query: Record<string, string> }) => {
    route.query = { ...location.query };
  },
);
const run = () =>
  ({
    id: 7,
    title: "运行",
    brief: "真实需求",
    version: 3,
    sopVersion: 1,
    status: "active",
    definition: definition(),
    skills,
    currentNodeId: "intake",
    steps: shared.defaultSopNodes.map((node, index) => ({
      nodeId: node.id,
      status: index ? "pending" : "review",
      revision: index ? 0 : 2,
      acceptedRevision: null,
      inputs: [],
      submissions: index
        ? []
        : [
            {
              revision: 1,
              content: "old",
              status: "review",
              createdAt: "2026-12-09T12:00:00Z",
            },
            {
              revision: 2,
              content: "new",
              status: "review",
              createdAt: "2026-12-09T12:00:00Z",
            },
          ],
    })),
    events: [],
    createdAt: "2026-12-09T12:00:00Z",
    updatedAt: "2026-12-09T12:00:00Z",
  }) as shared.SopRun;

interface RenderNode {
  style: Record<string, string>;
  focus: () => void;
  type: string;
  text: string;
  props: Record<string, any>;
  children: RenderNode[];
  parent: RenderNode | null;
}
const renderNode = (type: string, text = ""): RenderNode => ({
  style: {},
  focus() {},
  type,
  text,
  props: {},
  children: [],
  parent: null,
});
function renderedText(node: RenderNode): string {
  return node.text + node.children.map(renderedText).join("");
}
function renderedNodes(
  node: RenderNode,
  predicate: (node: RenderNode) => boolean,
): RenderNode[] {
  return [
    ...(predicate(node) ? [node] : []),
    ...node.children.flatMap((child) => renderedNodes(child, predicate)),
  ];
}

function mount(
  file: string,
  props: Record<string, unknown>,
  renderTemplate = false,
) {
  const { descriptor } = parse(
    readFileSync(
      new URL("../src/features/sop/" + file, import.meta.url),
      "utf8",
    ),
  );
  const compiled = compileScript(descriptor, { id: file });
  const code = transpileModule(compiled.content, {
    compilerOptions: {
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as { default: any } };
  const require = (name: string): unknown => {
    if (name === "vue") return vue;
    if (name === "@element-plus/icons-vue") return icons;
    if (name === "vue-router")
      return {
        useRoute: () => route,
        useRouter: () => ({ replace: replaceRoute, push: routerPush }),
        onBeforeRouteLeave: vi.fn(),
        onBeforeRouteUpdate: vi.fn(),
      };
    if (name === "@superpm/shared") return shared;
    if (name === "./recommended-workflow.json")
      return { default: recommendedConfig };
    if (name === "element-plus")
      return { ElMessage: message, ElMessageBox: { confirm } };
    if (name.endsWith("/api/sop")) return { sopApi: api };
    if (name.endsWith("/api/client")) return { ApiError, errorMessage };
    if (name.endsWith("/stores/auth")) return auth;
    if (name === "./model" || name.endsWith("/sop/model")) return model;
    if (name.endsWith(".css")) return {};
    if (name.endsWith("SopWorkflowCanvas.vue"))
      return {
        default: {
          setup(
            _props: unknown,
            { expose }: { expose: (value: unknown) => void },
          ) {
            expose({ focusNode: focusCanvasNode });
            return () => null;
          },
        },
      };
    if (name.endsWith(".vue")) return { default: { render: () => null } };
    if (name.endsWith("/renderTodoMarkdown"))
      return { renderTodoMarkdown: (value: string) => value };
    throw new Error("Unknown test dependency: " + name);
  };
  new Function("require", "module", "exports", code)(
    require,
    module,
    module.exports,
  );
  let state: any;
  const component = module.exports.default;
  const setup = component.setup;
  const emitted: unknown[][] = [];
  component.setup = (values: any, context: any) => {
    state = setup(values, {
      ...context,
      emit: (...args: unknown[]) => emitted.push(args),
    });
    state.emitted = emitted;
    return state;
  };
  if (renderTemplate) {
    const rendered = compileTemplate({
      source: descriptor.template!.content,
      filename: file,
      id: file,
      compilerOptions: { bindingMetadata: compiled.bindings },
    });
    expect(rendered.errors).toEqual([]);
    const renderModule = { exports: {} as { render: any } };
    new Function(
      "require",
      "module",
      "exports",
      transpileModule(rendered.code, {
        compilerOptions: {
          module: ModuleKind.CommonJS,
          target: ScriptTarget.ES2022,
        },
      }).outputText,
    )(require, renderModule, renderModule.exports);
    component.render = renderModule.exports.render;
  } else component.render = () => null;
  const renderer = vue.createRenderer<RenderNode, RenderNode>({
    createElement: (type) => renderNode(type),
    createText: (text) => renderNode("text", text),
    createComment: () => renderNode("comment"),
    insert(node, parent, anchor) {
      if (node.parent)
        node.parent.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = parent;
      const index = anchor ? parent.children.indexOf(anchor) : -1;
      parent.children.splice(
        index < 0 ? parent.children.length : index,
        0,
        node,
      );
    },
    remove(node) {
      node.parent?.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = null;
    },
    setText(node, text) {
      node.text = text;
    },
    setElementText(node, text) {
      node.text = text;
      node.children = [];
    },
    parentNode: (node) => node.parent,
    nextSibling: (node) =>
      node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
    patchProp(node, key, _oldValue, value) {
      node.props[key] = value;
    },
  });
  const renderProps = vue.shallowRef(props);
  const app = renderer.createApp({
    setup: () => () => vue.h(component, renderProps.value),
  });
  for (const name of [
    "RouterLink",
    "ElInputNumber",
    "ElButton",
    "ElDropdown",
    "ElDropdownMenu",
    "ElDropdownItem",
    "ElDrawer",
    "ElDialog",
    "ElRadioGroup",
    "ElRadio",
    "ElTag",
    "ElSelect",
    "ElOption",
    "ElInput",
    "ElDatePicker",
    "ElEmpty",
    "ElForm",
    "ElFormItem",
    "ElSwitch",
    "ElAlert",
    "ElSkeleton",
    "ElTabs",
    "ElTabPane",
  ]) {
    app.component(name, {
      setup:
        (_props, { attrs, slots }) =>
        () =>
          vue.h(
            name === "ElButton" ? "button" : "div",
            attrs,
            name === "ElDialog"
              ? [...(slots.default?.() ?? []), ...(slots.footer?.() ?? [])]
              : slots.default?.(),
          ),
    });
  }
  const host = renderNode("root");
  app.mount(host);
  disposers.push(() => app.unmount());
  state.host = host;
  state.updateProps = (values: Record<string, unknown>) => {
    renderProps.value = values;
  };
  return state;
}
beforeEach(() => {
  vi.resetAllMocks();
  route.query = {};
  routerPush.mockClear();
  api.overview.mockResolvedValue({
    template: template(),
    skills,
    runs: [],
    workflows: [],
  });
  api.listWorkflows.mockResolvedValue({ workflows: [] });
  api.listLibraryTemplates.mockResolvedValue({ templates: [] });
  confirm.mockResolvedValue(true);
  auth.setAuthUser({
    id: 8,
    username: "user",
    displayName: "用户",
    isAdmin: false,
  });
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});

describe("Skill Manager", () => {
  it("discards a late preview after the selected target changes", async () => {
    api.skillVersions.mockResolvedValue([{ digest: "abc", version: "1" }]);
    const state = mount("SopSkillDeploy.vue", { id: "sample" });
    await state.start();
    state.selected.value = ["Codex"];
    let finish!: (value: unknown) => void;
    api.previewDeployment.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending = state.preview();
    state.selected.value = ["Qoder"];
    finish({ digest: "stale", targets: [{ action: "create" }] });
    await pending;
    await state.deploy();
    expect(state.plan.value).toBeUndefined();
    expect(api.deploySkill).not.toHaveBeenCalled();
  });
  it("imports selected complete snapshots and refreshes discovery", async () => {
    const item = {
      directory: "/sample",
      id: "sample",
      name: "Sample",
      digest: "abc",
      status: "new",
    };
    api.scanSkills.mockResolvedValue([item]);
    api.createCapability.mockResolvedValue({});
    const state = mount("SopLocalSkills.vue", {});
    await state.scan();
    state.selected.value = [item];
    await state.save();
    expect(api.createCapability).toHaveBeenCalledWith(
      expect.objectContaining({ capturePackage: true, expectedDigest: "abc" }),
    );
    expect(api.scanSkills).toHaveBeenCalledTimes(2);
  });
  it("blocks conflict and cancelled plans and confirms a reviewed selection", async () => {
    api.skillVersions.mockResolvedValue([{ digest: "abc", version: "1" }]);
    const state = mount("SopSkillDeploy.vue", { id: "sample" });
    await state.start();
    state.selected.value = [...shared.skillHarnesses];
    api.previewDeployment
      .mockResolvedValueOnce({
        digest: "old",
        targets: [{ action: "conflict" }],
      })
      .mockResolvedValue({ digest: "ok", targets: [{ action: "create" }] });
    await state.preview();
    await state.deploy();
    expect(api.deploySkill).not.toHaveBeenCalled();
    await state.preview();
    state.cancel();
    await state.deploy();
    expect(api.deploySkill).not.toHaveBeenCalled();
    await state.start();
    state.selected.value = [...shared.skillHarnesses];
    await state.preview();
    await state.deploy();
    expect(api.deploySkill).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedDigest: "ok",
        harnesses: shared.skillHarnesses,
      }),
    );
  });
});
describe("custom workflow design interactions", () => {
  it("keeps the complete initial directory when a capability is saved before the first list finishes", async () => {
    const builtin = {
      id: "builtin",
      kind: "skill",
      name: "内置",
      revision: 1,
      builtin: true,
      enabled: true,
    };
    const accepted = {
      id: "lookup",
      kind: "mcp",
      name: "新登记",
      description: "",
      version: "1",
      revision: 1,
      builtin: false,
      enabled: true,
    };
    let resolve!: (value: unknown) => void;
    api.listCapabilities.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    api.createCapability.mockResolvedValue(accepted);
    const state = mount("SopCapabilityCenter.vue", {});
    const loading = state.openCenter();
    state.beginCreate("mcp");
    Object.assign(state.form, {
      id: "lookup",
      name: "新登记",
      serverKey: "local",
      toolNames: "read",
    });
    await state.saveCapability();
    resolve({ capabilities: [builtin] });
    await loading;
    expect(state.capabilities.value).toEqual([builtin, accepted]);
  });
  it("updates a reopened directory when a save from the previous drawer context succeeds", async () => {
    const accepted = {
      id: "lookup",
      kind: "mcp",
      name: "新登记",
      description: "",
      version: "1",
      revision: 1,
      builtin: false,
      enabled: true,
    };
    let resolve!: (value: unknown) => void;
    api.listCapabilities.mockResolvedValue({ capabilities: [] });
    api.createCapability.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopCapabilityCenter.vue", {});
    await state.openCenter();
    state.beginCreate("mcp");
    Object.assign(state.form, {
      id: "lookup",
      name: "新登记",
      serverKey: "local",
      toolNames: "read",
    });
    const saving = state.saveCapability();
    state.close();
    await state.openCenter();
    state.beginCreate("skill");
    resolve(accepted);
    await saving;
    expect(state.capabilities.value).toEqual([accepted]);
    expect(state.detail.value).toBeNull();
    expect(state.form.kind).toBe("skill");
  });
  it.each(["create", "update"])(
    "keeps an accepted capability %s when an older list request finishes later",
    async (operation) => {
      const original = {
        id: "lookup",
        kind: "mcp",
        name: "旧名称",
        description: "",
        version: "1",
        revision: 1,
        enabled: true,
        builtin: false,
        digest: "a".repeat(64),
        mcp: {
          id: "lookup",
          name: "旧名称",
          description: "",
          version: "1",
          digest: "a".repeat(64),
          serverKey: "local",
          toolNames: ["read"],
        },
      };
      const accepted = {
        ...original,
        name: "保存的新名称",
        revision: operation === "create" ? 1 : 2,
      };
      let resolve!: (value: unknown) => void;
      api.listCapabilities.mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
      api.getCapability.mockResolvedValue(original);
      api.createCapability.mockResolvedValue(accepted);
      api.updateCapability.mockResolvedValue(accepted);
      const state = mount("SopCapabilityCenter.vue", {});
      const loading = state.openCenter();
      if (operation === "create") {
        state.beginCreate("mcp");
        Object.assign(state.form, {
          id: "lookup",
          serverKey: "local",
          toolNames: "read",
        });
      } else await state.selectCapability(original);
      state.form.name = "保存的新名称";
      await state.saveCapability();
      expect(state.capabilities.value).toEqual([accepted]);
      resolve({ capabilities: operation === "create" ? [] : [original] });
      await loading;
      expect(state.capabilities.value).toEqual([accepted]);
      expect(state.loading.value).toBe(false);
      expect(state.detail.value.name).toBe("保存的新名称");
    },
  );
  it("refreshes directory options when an accepted save finishes after its drawer closes", async () => {
    api.listCapabilities.mockResolvedValue({ capabilities: [] });
    let resolve!: (value: unknown) => void;
    api.createCapability.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopCapabilityCenter.vue", {});
    await state.openCenter();
    state.beginCreate("mcp");
    Object.assign(state.form, {
      id: "bridge",
      name: "工具",
      serverKey: "local",
      toolNames: "read",
    });
    const saving = state.saveCapability();
    state.close();
    resolve({
      id: "bridge",
      kind: "mcp",
      name: "工具",
      description: "",
      version: "1",
      revision: 1,
      enabled: true,
      builtin: false,
    });
    await saving;
    expect(state.emitted).toContainEqual(["changed"]);
    expect(state.detail.value).toBeNull();
    expect(state.open.value).toBe(false);
  });
  it("keeps a normalized Skill preview and requires a new preview after a reread save conflict", async () => {
    const capability = {
      id: "review",
      kind: "skill",
      name: "评审",
      description: "",
      version: "1",
      revision: 2,
      enabled: true,
      builtin: false,
      digest: "a".repeat(64),
      skill: { sourceDirectory: "C:\\skills\\review", instructions: "old" },
    };
    api.listCapabilities.mockResolvedValue({ capabilities: [capability] });
    api.getCapability.mockResolvedValue(capability);
    api.previewSkill.mockResolvedValue({
      directory: "C:\\skills\\review",
      instructions: "new",
      digest: "b".repeat(64),
    });
    api.updateCapability.mockRejectedValueOnce(
      new ApiError("文件已变化，请重新预览", "PREVIEW_CONFLICT", 409),
    );
    const state = mount("SopCapabilityCenter.vue", {});
    await state.openCenter();
    await state.selectCapability(capability);
    state.form.directory = "C:/skills/review";
    await state.previewLocalSkill();
    await vue.nextTick();
    expect(state.preview.value?.instructions).toBe("new");
    await state.saveCapability();
    expect(api.updateCapability).toHaveBeenCalledTimes(1);
    await state.saveCapability();
    expect(api.updateCapability).toHaveBeenCalledTimes(1);
    expect(state.error.value).toContain("预览");
  });
  it("does not let an older overview overwrite a newer capability refresh", async () => {
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    let resolve!: (value: unknown) => void;
    api.overview.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const older = state.loadOverview();
    api.overview.mockResolvedValueOnce({
      template: template(),
      skills: [],
      mcps: [{ id: "fresh" }],
      runs: [],
      workflows: [],
    });
    await state.refreshCapabilities();
    resolve({
      template: template(),
      skills,
      mcps: [],
      runs: [],
      workflows: [],
    });
    await older;
    expect(state.overview.value.mcps).toEqual([{ id: "fresh" }]);
    expect(state.overview.value.skills).toEqual([]);
  });

  it("shows frozen MCP requirements and the selected node's reported environment checks", () => {
    const value = run();
    value.definition.nodes[0].mcpIds = ["frozen-mcp"];
    value.mcps = [
      {
        id: "frozen-mcp",
        name: "冻结工具",
        description: "",
        version: "2",
        digest: "b".repeat(64),
        serverKey: "configured-bridge",
        toolNames: ["search_exact"],
      },
    ];
    value.capabilityChecks = [
      {
        nodeId: value.definition.nodes[0].id,
        environmentId: "codex-local",
        checkedAt: "2026-12-13T12:00:00Z",
        generation: 1,
        bindingId: 12,
        authorizationId: "auth-one",
        results: [
          {
            kind: "mcp",
            id: "frozen-mcp",
            digest: "b".repeat(64),
            status: "unavailable",
            reason: "连接中缺少 search_exact 工具",
          },
        ],
      },
    ];
    const state = mount("SopRunDetail.vue", { run: value }, true);
    const text = renderedText(state.host);
    expect(text).toContain("冻结工具");
    expect(text).toContain("configured-bridge");
    expect(text).toContain("codex-local");
    expect(text).toContain("绑定 #12");
    expect(text).toContain("连接中缺少 search_exact 工具");
    expect(text).toContain("等待外部条件");
    state.selectStep(value.definition.nodes[1].id);
    expect(state.selectedChecks.value).toEqual([]);
  });
  it("shows missing MCP references for portable templates without removing them", async () => {
    const config = shared.toSopNodeConfig({
      ...definition().nodes[0],
      mcpIds: ["unknown-mcp"],
    });
    const item = {
      id: "node-mcp",
      kind: "node",
      name: "工具节点",
      description: "",
      version: 1,
      config,
    };
    api.getLibraryTemplate.mockResolvedValue(item);
    const state = mount("SopTemplateLibrary.vue", { skills, mcps: [] }, true);
    await state.openLibrary("node");
    await state.selectTemplate(item);
    expect(renderedText(state.host)).toContain("unknown-mcp");
    expect(state.detailMissingMcps.value).toEqual([
      expect.objectContaining({ missingMcpIds: ["unknown-mcp"] }),
    ]);
    expect(state.detail.value.config.content.mcpIds).toEqual(["unknown-mcp"]);
  });
  it("requires a current local Skill preview before registration and retains changed-file errors", async () => {
    api.listCapabilities.mockResolvedValue({ capabilities: [] });
    api.previewSkill.mockResolvedValue({
      directory: "C:\\skills\\review",
      instructions: "# Review\nRead carefully",
      digest: "a".repeat(64),
    });
    const state = mount("SopCapabilityCenter.vue", {});
    await state.openCenter();
    state.beginCreate("skill");
    state.form.id = "my-review";
    state.form.name = "我的评审";
    state.form.directory = "C:\\skills\\review";
    await state.saveCapability();
    expect(api.createCapability).not.toHaveBeenCalled();
    await state.previewLocalSkill();
    expect(state.preview.value.instructions).toContain("Read carefully");
    api.createCapability.mockRejectedValueOnce(
      new ApiError("文件已变化，请重新预览", "SKILL_CHANGED", 409),
    );
    await state.saveCapability();
    expect(api.createCapability).toHaveBeenCalledWith(
      expect.objectContaining({
        directory: "C:\\skills\\review",
        expectedDigest: "a".repeat(64),
      }),
    );
    expect(state.error.value).toContain("重新预览");
    expect(state.preview.value).toBeNull();
    expect(state.form.name).toBe("我的评审");
  });
  it("updates and disables a private MCP with its reviewed revision", async () => {
    const capability = {
      id: "my-mcp",
      kind: "mcp",
      name: "工具",
      description: "说明",
      version: "1",
      revision: 3,
      enabled: true,
      builtin: false,
      digest: "b".repeat(64),
      mcp: {
        id: "my-mcp",
        name: "工具",
        version: "1",
        description: "说明",
        serverKey: "local",
        toolNames: ["read"],
        digest: "b".repeat(64),
      },
    };
    api.listCapabilities.mockResolvedValue({ capabilities: [capability] });
    api.getCapability.mockResolvedValue(capability);
    api.updateCapability.mockResolvedValue({
      ...capability,
      revision: 4,
      enabled: false,
    });
    const state = mount("SopCapabilityCenter.vue", {});
    await state.openCenter();
    await state.selectCapability(capability);
    await state.setEnabled(false);
    expect(api.updateCapability).toHaveBeenCalledWith("my-mcp", {
      expectedRevision: 3,
      enabled: false,
    });
    expect(state.emitted).toContainEqual(["changed"]);
  });
  it("ignores obsolete local previews after another capability is selected", async () => {
    api.listCapabilities.mockResolvedValue({ capabilities: [] });
    let resolve!: (value: unknown) => void;
    api.previewSkill.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopCapabilityCenter.vue", {});
    await state.openCenter();
    state.beginCreate("skill");
    state.form.directory = "C:\\skills";
    const reading = state.previewLocalSkill();
    state.beginCreate("mcp");
    resolve({
      directory: "C:\\skills",
      instructions: "obsolete",
      digest: "a".repeat(64),
    });
    await reading;
    expect(state.preview.value).toBeNull();
    expect(state.form.kind).toBe("mcp");
    expect(state.working.value).toBe(false);
  });
  it("refreshes selectable capabilities without replacing the selected unsaved workflow", async () => {
    const first = workflow();
    api.getWorkflow.mockResolvedValue(first);
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [first],
    });
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    const selected = state.selectedWorkflow.value;
    state.configurationDirty.value = true;
    api.overview.mockResolvedValue({
      template: template(),
      skills: [],
      mcps: [{ id: "new-mcp" }],
      runs: [],
      workflows: [],
    });
    await state.refreshCapabilities();
    expect(state.selectedWorkflow.value).toBe(selected);
    expect(state.configurationDirty.value).toBe(true);
    expect(state.overview.value.mcps).toEqual([{ id: "new-mcp" }]);
    expect(state.overview.value.skills).toEqual([]);
  });
  it("retains missing node MCPs in draft save and locates the MCP publish issue", async () => {
    const value = template();
    value.draft.nodes[0].mcpIds = ["unknown-mcp"];
    api.saveDefinition.mockResolvedValue({ ...value, version: 2 });
    const state = mount("SopDefinitionEditor.vue", {
      template: value,
      skills,
      mcps: [],
    });
    await state.save();
    expect(api.saveDefinition).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        nodes: expect.arrayContaining([
          expect.objectContaining({ mcpIds: ["unknown-mcp"] }),
        ]),
      }),
    );
    await state.check();
    expect(state.issues.value).toContainEqual(
      expect.objectContaining({ nodeIndex: 0, field: "mcpIds" }),
    );
    expect(state.selected.value).toBe(value.draft.nodes[0].id);
    expect(state.validationOpen.value).toBe(true);
  });
  it.each(["cancel", "success"])(
    "clears the retained file input after import %s so the same file can be selected again",
    async (completion) => {
      const config = shared.toSopNodeConfig(definition().nodes[0]);
      api.previewConfig.mockResolvedValue({ config, missingSkills: [] });
      api.createLibraryTemplate.mockResolvedValue({
        id: "imported-node",
        kind: "node",
        name: config.content.name,
        description: "",
        version: 1,
        config,
      });
      const state = mount("SopTemplateLibrary.vue", { skills }, true);
      state.openImport();
      await vue.nextTick();
      const input = renderedNodes(
        state.host,
        (node) => node.type === "input" && node.props.type === "file",
      )[0] as RenderNode & { value: string; files: unknown[] };
      const file = {
        size: 20,
        text: vi.fn().mockResolvedValue(JSON.stringify(config)),
      };
      input.value = "C:\\fakepath\\same.sop.json";
      input.files = [file];
      await state.readFile({ target: input });
      await state.previewImport();
      if (completion === "success") await state.confirmImport();
      else state.close();
      expect(state.importOpen.value).toBe(false);
      expect(input.value).toBe("");
      state.openImport();
      await vue.nextTick();
      expect(state.importText.value).toBe("");
      expect(input.value).toBe("");
      input.value = "C:\\fakepath\\same.sop.json";
      input.files = [file];
      await state.readFile({ target: input });
      await state.previewImport();
      expect(file.text).toHaveBeenCalledTimes(2);
      expect(state.importPreview.value.config).toEqual(config);
    },
  );
  it("offers the recommended workflow on an empty account and imports a private copy", async () => {
    api.listLibraryTemplates.mockResolvedValue({ templates: [] });
    const state = mount("SopTemplateLibrary.vue", { skills });
    await state.openLibrary("workflow");
    const item = state.filtered.value[0];
    expect(item.name).toBe("标准功能需求设计 SOP");
    await state.selectTemplate(item);
    state.useTemplate();
    expect(state.emitted).toContainEqual(["import", recommendedConfig]);
    expect(api.getLibraryTemplate).not.toHaveBeenCalled();
    state.kind.value = "node";
    expect(state.filtered.value).toEqual([]);
  });
  it("ends the file loading state when a pending read is superseded by an oversized file", async () => {
    const state = mount("SopTemplateLibrary.vue", { skills });
    state.openImport();
    let resolve!: (value: string) => void;
    const reading = state.readFile({
      target: {
        files: [
          {
            size: 20,
            text: () =>
              new Promise<string>((done) => {
                resolve = done;
              }),
          },
        ],
      },
    });
    expect(state.fileReading.value).toBe(true);
    await state.readFile({
      target: {
        files: [{ size: shared.SOP_CONFIG_MAX_BYTES + 1, text: vi.fn() }],
      },
    });
    expect(state.fileReading.value).toBe(false);
    resolve("obsolete");
    await reading;
    expect(state.importText.value).toBe("");
    expect(state.error.value).toContain("2 MiB");
  });
  it("keeps edited library metadata and the selected template when an update conflicts", async () => {
    const config = shared.toSopNodeConfig(definition().nodes[0]);
    const item = {
      id: "library-a",
      kind: "node",
      name: "节点模板",
      description: "说明",
      version: 2,
      config,
    };
    api.getLibraryTemplate.mockResolvedValue(item);
    api.updateLibraryTemplate.mockRejectedValue(
      new ApiError("模板已更新，请重新预览", "VERSION_CONFLICT", 409),
    );
    const state = mount("SopTemplateLibrary.vue", { skills });
    await state.openLibrary("node");
    await state.selectTemplate(item);
    state.metadataName.value = "未提交成功的新名称";
    state.metadataDescription.value = "未提交成功的新说明";
    await state.saveMetadata();
    expect(state.metadataName.value).toBe("未提交成功的新名称");
    expect(state.metadataDescription.value).toBe("未提交成功的新说明");
    expect(state.detail.value.version).toBe(2);
    expect(state.error.value).toContain("重新预览");
    expect(state.working.value).toBe(false);
  });
  it("cancels deleting a template and does not allow a changed source through confirmation", async () => {
    const config = shared.toSopNodeConfig(definition().nodes[0]);
    const item = {
      id: "library-a",
      kind: "node",
      name: "节点模板",
      description: "说明",
      version: 2,
      config,
    };
    api.getLibraryTemplate.mockResolvedValue(item);
    const state = mount("SopTemplateLibrary.vue", { skills });
    await state.openLibrary("node");
    await state.selectTemplate(item);
    confirm.mockRejectedValueOnce("cancel");
    await state.deleteTemplate();
    expect(api.deleteLibraryTemplate).not.toHaveBeenCalled();
    let resolve!: () => void;
    confirm.mockReturnValueOnce(
      new Promise<void>((done) => {
        resolve = done;
      }),
    );
    const deleting = state.deleteTemplate();
    state.close();
    resolve();
    await deleting;
    expect(api.deleteLibraryTemplate).not.toHaveBeenCalled();
  });
  it("creates a new workflow from a reviewed library source only after leaving confirmation", async () => {
    const source = {
      id: "library-a",
      version: 3,
      kind: "workflow",
      config: shared.toSopWorkflowConfig(definition()),
    };
    const first = workflow();
    const created = workflow("new-from-template");
    api.getWorkflow.mockResolvedValue(first);
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [first],
    });
    api.createWorkflowFromTemplate.mockResolvedValue(created);
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    state.definitionEditor.value = {
      isBusy: () => false,
      confirmLeave: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValue(true),
    };
    await state.useLibraryTemplate(source);
    expect(api.createWorkflowFromTemplate).not.toHaveBeenCalled();
    await state.useLibraryTemplate(source);
    expect(api.createWorkflowFromTemplate).toHaveBeenCalledWith(source.id, {
      expectedVersion: 3,
    });
    expect(state.selectedWorkflow.value.id).toBe(created.id);
    expect(route.query).toEqual({ workflowId: created.id });
  });
  it("rejects an async node template result after the selected workflow changes", async () => {
    const first = workflow();
    const config = shared.toSopNodeConfig(definition().nodes[0]);
    let resolve!: (value: shared.SopConfigPreview) => void;
    api.applyLibraryTemplate.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    api.getWorkflow.mockResolvedValue(first);
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [first],
    });
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    const insert = vi.fn();
    state.definitionEditor.value = {
      isBusy: () => false,
      getContext: () => 0,
      insertTemplateNode: insert,
    };
    const applying = state.useLibraryTemplate({
      id: "library-a",
      version: 1,
      kind: "node",
      config,
    });
    state.selectedId.value = "elsewhere";
    resolve({ config, missingSkills: [] });
    await applying;
    expect(insert).not.toHaveBeenCalled();
  });
  it("refuses import creation if leaving confirmation resolves in another workflow context", async () => {
    const first = workflow();
    api.getWorkflow.mockResolvedValue(first);
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [first],
    });
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    let resolve!: (value: boolean) => void;
    state.definitionEditor.value = {
      isBusy: () => false,
      confirmLeave: () =>
        new Promise((done) => {
          resolve = done;
        }),
    };
    const importing = state.importWorkflowConfig(
      shared.toSopWorkflowConfig(definition()),
    );
    state.selectedId.value = "different";
    resolve(true);
    await importing;
    expect(api.importConfig).not.toHaveBeenCalled();
  });
  it("refuses a leaving decision reviewed before the draft changed", async () => {
    const state = mount("../../pages/SopPage.vue", {});
    let resolve!: (value: boolean) => void;
    let fingerprint = "before";
    state.definitionEditor.value = {
      isBusy: () => false,
      getDraftFingerprint: () => fingerprint,
      confirmLeave: () =>
        new Promise((done) => {
          resolve = done;
        }),
    };
    const creating = state.createWorkflow();
    fingerprint = "after";
    resolve(true);
    await creating;
    expect(api.createWorkflow).not.toHaveBeenCalled();
  });
  it("blocks every editor mutation and save during an external workflow operation", async () => {
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
      lifecycleBusy: true,
    });
    const initial = model.cloneDefinition(state.draft.value);
    state.addNode();
    state.duplicateNode();
    state.deleteNode();
    state.disconnect(initial.nodes[0].id, initial.nodes[1].id);
    await state.save();
    await state.publish();
    expect(state.draft.value).toEqual(initial);
    expect(api.saveDefinition).not.toHaveBeenCalled();
    expect(api.publishDefinition).not.toHaveBeenCalled();
  });
  it("saves a current snapshot to a new or explicitly selected same-kind library template", async () => {
    const config = shared.toSopNodeConfig(definition().nodes[0]);
    const item = {
      id: "library-a",
      kind: "node",
      name: "节点模板",
      description: "",
      version: 2,
      createdAt: "now",
      updatedAt: "now",
      config,
    };
    api.listLibraryTemplates.mockResolvedValue({
      templates: [item, { ...item, id: "flow", kind: "workflow" }],
    });
    api.createLibraryTemplate.mockResolvedValue(item);
    api.updateLibraryTemplate.mockResolvedValue({ ...item, version: 3 });
    const state = mount("SopTemplateLibrary.vue", { skills });
    await state.openSnapshot(config);
    expect(
      state.updateCandidates.value.map(
        (value: shared.SopLibraryTemplateSummary) => value.id,
      ),
    ).toEqual(["library-a"]);
    state.snapshotName.value = "当前快照";
    await state.saveSnapshot();
    expect(api.createLibraryTemplate).toHaveBeenCalledWith({
      name: "当前快照",
      description: "",
      config,
    });
    await state.openSnapshot(config);
    state.snapshotMode.value = "update";
    state.updateId.value = "library-a";
    await state.saveSnapshot();
    expect(api.updateLibraryTemplate).toHaveBeenCalledWith("library-a", {
      expectedVersion: 2,
      config,
    });
    expect(state.snapshotOpen.value).toBe(false);
  });
  it("previews imports without writing and refuses oversized or obsolete file reads", async () => {
    const config = shared.toSopWorkflowConfig(definition());
    api.previewConfig.mockResolvedValue({ config, missingSkills: [] });
    const state = mount("SopTemplateLibrary.vue", { skills });
    state.openImport();
    state.importText.value = JSON.stringify(config);
    await state.previewImport();
    expect(state.importPreview.value.config).toEqual(config);
    expect(api.importConfig).not.toHaveBeenCalled();
    expect(api.createLibraryTemplate).not.toHaveBeenCalled();
    state.openImport();
    expect(state.importPreview.value).toBeNull();
    state.importText.value = JSON.stringify(config);
    await state.readFile({
      target: {
        files: [{ size: shared.SOP_CONFIG_MAX_BYTES + 1, text: vi.fn() }],
      },
    });
    expect(state.error.value).toContain("2 MiB");
    expect(state.importText.value).toBe("");
    let resolve!: (value: string) => void;
    const reading = state.readFile({
      target: {
        files: [
          {
            size: 20,
            text: () =>
              new Promise<string>((done) => {
                resolve = done;
              }),
          },
        ],
      },
    });
    expect(state.importText.value).toBe("");
    state.close();
    resolve(JSON.stringify(config));
    await reading;
    expect(state.importPreview.value).toBeNull();
  });
  it("discards obsolete library details and keeps missing dependencies visible in previews", async () => {
    const config = shared.toSopNodeConfig(definition().nodes[0]);
    config.content.skillIds = ["unknown"];
    const item = {
      id: "library-a",
      kind: "node",
      name: "节点模板",
      description: "说明",
      version: 1,
      config,
    };
    let resolve!: (value: unknown) => void;
    api.getLibraryTemplate.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopTemplateLibrary.vue", { skills });
    await state.openLibrary("node");
    const loading = state.selectTemplate(item);
    state.close();
    resolve(item);
    await loading;
    expect(state.detail.value).toBeNull();
    api.getLibraryTemplate.mockResolvedValue(item);
    await state.openLibrary("node");
    await state.selectTemplate(item);
    expect(state.detailMissing.value).toEqual([
      { nodeIndex: 0, missingSkillIds: ["unknown"] },
    ]);
  });
  it("shows a source conflict in the active library without clearing the reviewed snapshot", async () => {
    const config = shared.toSopNodeConfig(definition().nodes[0]);
    const item = {
      id: "library-a",
      kind: "node",
      name: "节点模板",
      description: "说明",
      version: 1,
      config,
    };
    api.getLibraryTemplate.mockResolvedValue(item);
    const state = mount("SopTemplateLibrary.vue", { skills }, true);
    await state.openLibrary("node");
    await state.selectTemplate(item);
    state.reportError("来源版本已变化，请重新预览");
    await vue.nextTick();
    expect(renderedText(state.host)).toContain("来源版本已变化，请重新预览");
    expect(state.detail.value.config).toEqual(config);
  });
  it("adds unconnected template snapshots and preserves unsaved edits", async () => {
    const value = workflow();
    value.template.draft.nodes = definition().nodes.slice(0, 2);
    const state = mount("SopDefinitionEditor.vue", {
      workflowId: value.id,
      template: value.template,
      skills,
    });
    state.draft.value.name = "尚未保存";
    const config = shared.toSopNodeConfig(definition().nodes[2]);
    const first = state.insertTemplateNode(config);
    const second = state.insertTemplateNode(config);
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(
      state.draft.value.nodes.map((item: shared.SopNode) => item.name),
    ).toEqual([
      definition().nodes[0].name,
      definition().nodes[1].name,
      config.content.name,
      config.content.name,
    ]);
    expect(
      new Set(state.draft.value.nodes.map((item: shared.SopNode) => item.id))
        .size,
    ).toBe(4);
    state.node.value.goal = "单独编辑";
    expect(config.content.goal).not.toBe("单独编辑");
    expect(state.draft.value.nodes[2].goal).not.toBe("单独编辑");
    expect(state.draft.value.name).toBe("尚未保存");
    expect(state.dirty.value).toBe(true);
    state.busy.value = true;
    expect(state.insertTemplateNode(config)).toBe(false);
  });
  it("takes portable current snapshots and makes missing Skills removable without publishing", async () => {
    const state = mount(
      "SopDefinitionEditor.vue",
      { template: template(), skills },
      true,
    );
    state.draft.value.name = "当前未保存快照";
    state.node.value.skillIds = ["missing"];
    state.requestSnapshot("workflow");
    state.requestSnapshot("node");
    const snapshots = state.emitted.filter(
      (entry: unknown[]) => entry[0] === "save-template",
    );
    expect(snapshots[0][1].content.name).toBe("当前未保存快照");
    expect(snapshots[1][1].content).not.toHaveProperty("id");
    await vue.nextTick();
    expect(renderedText(state.host)).toContain("缺失 Skill：missing");
    state.removeMissingSkill("missing");
    expect(state.node.value.skillIds).toEqual([]);
    expect(state.dirty.value).toBe(true);
    expect(api.saveWorkflow).not.toHaveBeenCalled();
  });
  const button = (state: any, label: string) =>
    renderedNodes(
      state.host,
      (node) =>
        node.type === "button" &&
        (node.props["aria-label"] === label || renderedText(node) === label),
    )[0];
  it("shows an empty account and emits stable IDs for duplicate display names", async () => {
    const state = mount(
      "SopWorkflowList.vue",
      { workflows: [], selectedId: null },
      true,
    );
    expect(renderedText(state.host)).toContain("尚无工作流");
    button(state, "新建空白工作流").props.onClick();
    expect(state.emitted).toContainEqual(["create"]);
    state.updateProps({
      workflows: [workflow(), workflow("workflow-b")],
      selectedId: "workflow-a",
    });
    await vue.nextTick();
    button(state, "编辑工作流 同名流程 workflow-b").props.onClick();
    expect(state.emitted).toContainEqual(["select", "workflow-b"]);
    button(state, "复制工作流 同名流程 workflow-b").props.onClick();
    expect(state.emitted).toContainEqual(["copy", "workflow-b"]);
    button(state, "停用工作流 同名流程 workflow-b").props.onClick();
    expect(state.emitted).toContainEqual(["status", "workflow-b", "inactive"]);
    button(state, "删除工作流 同名流程 workflow-b").props.onClick();
    expect(state.emitted).toContainEqual(["delete", "workflow-b"]);
  });

  it("adds thirteen blank nodes, duplicates fresh IDs, connects selection and deletes the selected node", async () => {
    const value = workflow();
    const state = mount(
      "SopDefinitionEditor.vue",
      { workflowId: value.id, template: value.template, skills },
      true,
    );
    for (let i = 0; i < 13; i++) {
      state.addNode();
      await vue.nextTick();
    }
    expect(state.draft.value.nodes).toHaveLength(13);
    expect(
      new Set(state.draft.value.nodes.map((node: shared.SopNode) => node.id))
        .size,
    ).toBe(13);
    expect(state.node.value.skillIds).toEqual([]);
    expect(state.node.value).not.toHaveProperty("enabled");
    expect(renderedText(state.host)).toContain("节点 13 / 13");
    const selectedId = state.node.value.id;
    expect(
      state.draft.value.nodes.every(
        (n: shared.SopNode) => n.nextIds?.length === 0,
      ),
    ).toBe(true);
    button(state, "复制节点").props.onClick();
    await vue.nextTick();
    expect(state.node.value.id).not.toBe(selectedId);
    expect(state.node.value.name).toBe("");
    button(state, "删除节点").props.onClick();
    await vue.nextTick();
    expect(state.draft.value.nodes).toHaveLength(13);
    expect(state.node.value).toBeDefined();
    expect(
      state.draft.value.nodes.some(
        (node: shared.SopNode) => node.id === selectedId,
      ),
    ).toBe(true);
    while (state.draft.value.nodes.length) {
      button(state, "删除节点").props.onClick();
      await vue.nextTick();
    }
    expect(state.node.value).toBeUndefined();
    expect(renderedText(state.host)).toContain("添加第一个节点");
  });

  it("keeps links independent from node order, removes incident links only, and ignores stale edits", () => {
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    const nodes = state.draft.value.nodes;
    const [a, b, c] = nodes;
    state.connect(a.id, c.id);
    expect(a.nextIds).toEqual([b.id, c.id]);
    state.disconnect(a.id, b.id);
    expect(a.nextIds).toEqual([c.id]);
    state.connect(a.id, "missing");
    expect(a.nextIds).toEqual([c.id]);
    state.selectNode(b.id);
    state.deleteNode();
    expect(a.nextIds).toEqual([c.id]);
    state.busy.value = true;
    state.disconnect(a.id, c.id);
    expect(a.nextIds).toEqual([c.id]);
  });

  it("opens node properties when selected from the canvas and reveals invalid workflow settings", async () => {
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    state.inspectorOpen.value = false;
    state.inspectorTab.value = "workflow";
    state.selectNode(state.draft.value.nodes[2].id);
    expect(state.inspectorOpen.value).toBe(true);
    expect(state.inspectorTab.value).toBe("node");
    expect(state.selected.value).toBe(state.draft.value.nodes[2].id);
    state.inspectorOpen.value = false;
    state.selectNode(state.draft.value.nodes[1].id, false);
    expect(state.selected.value).toBe(state.draft.value.nodes[1].id);
    expect(state.inspectorOpen.value).toBe(false);
    state.draft.value.name = "";
    await state.validate();
    expect(state.inspectorTab.value).toBe("workflow");
  });

  it("keeps validation results open until dismissed and can reopen a passing result", async () => {
    const state = mount(
      "SopDefinitionEditor.vue",
      { template: template(), skills },
      true,
    );
    await state.check();
    await vue.nextTick();
    const resultPanels = () =>
      renderedNodes(
        state.host,
        (item) => item.props["aria-label"] === "配置校验结果",
      );
    expect(resultPanels()).toHaveLength(1);
    expect(renderedText(resultPanels()[0]!)).toContain(
      "配置校验通过，可以保存并发布",
    );
    expect(message.success).not.toHaveBeenCalled();
    button(state, "关闭校验结果").props.onClick();
    await vue.nextTick();
    expect(resultPanels()).toHaveLength(0);
    await state.check();
    await vue.nextTick();
    expect(resultPanels()).toHaveLength(1);
  });

  it("closes validation independently of field errors and reopens it on a failed publication", async () => {
    const value = template();
    value.draft.nodes[2]!.prompt = "";
    const state = mount(
      "SopDefinitionEditor.vue",
      { template: value, skills },
      true,
    );
    await state.check();
    await vue.nextTick();
    const issue = state.issues.value.find(
      (item: model.DefinitionIssue) => item.nodeIndex === 2,
    );
    expect(issue).toBeDefined();
    state.inspectorOpen.value = false;
    focusCanvasNode.mockClear();
    const issueButton = button(state, "节点 3：" + issue.message);
    await issueButton.props.onClick();
    expect(state.selected.value).toBe(value.draft.nodes[2]!.id);
    expect(state.inspectorOpen.value).toBe(true);
    expect(state.inspectorTab.value).toBe("node");
    expect(focusCanvasNode).toHaveBeenCalledWith(value.draft.nodes[2]!.id, 24);
    focusCanvasNode.mockClear();
    await issueButton.props.onClick();
    expect(focusCanvasNode).toHaveBeenCalledWith(value.draft.nodes[2]!.id, 24);
    button(state, "关闭校验结果").props.onClick();
    await vue.nextTick();
    expect(state.issues.value).toContainEqual(issue);
    expect(
      renderedNodes(
        state.host,
        (item) => item.props["aria-label"] === "配置校验结果",
      ),
    ).toHaveLength(0);
    await state.publish();
    await vue.nextTick();
    expect(
      renderedNodes(
        state.host,
        (item) => item.props["aria-label"] === "配置校验结果",
      ),
    ).toHaveLength(1);
    expect(api.publishDefinition).not.toHaveBeenCalled();
  });

  it("keeps an open validation result accurate after reloading an incomplete server draft", async () => {
    const state = mount(
      "SopDefinitionEditor.vue",
      { template: template(), skills },
      true,
    );
    await state.check();
    await vue.nextTick();
    const resultPanel = () =>
      renderedNodes(
        state.host,
        (item) => item.props["aria-label"] === "配置校验结果",
      )[0];
    expect(renderedText(resultPanel()!)).toContain(
      "配置校验通过，可以保存并发布",
    );

    state.draft.value.description = "本机编辑";
    api.saveDefinition.mockRejectedValueOnce(
      new ApiError("conflict", "VERSION_CONFLICT", 409),
    );
    await state.save();
    expect(state.conflict.value).toBe(true);
    const server = template();
    server.version = 2;
    server.draft.nodes[2]!.prompt = "";
    api.overview.mockResolvedValueOnce({ template: server, skills });
    await vue.nextTick();
    await button(state, "载入服务器版本").props.onClick();
    await vue.nextTick();

    expect(state.baseVersion.value).toBe(2);
    expect(state.draft.value.nodes[2].prompt).toBe("");
    expect(resultPanel()).toBeDefined();
    expect(renderedText(resultPanel()!)).toContain("请先修正 1 项配置");
    expect(renderedText(resultPanel()!)).not.toContain("配置校验通过");
    const issue = state.issues.value.find(
      (item: model.DefinitionIssue) =>
        item.nodeIndex === 2 && item.field === "prompt",
    );
    expect(issue).toBeDefined();
    expect(button(state, "节点 3：" + issue.message)).toBeDefined();
  });

  it("saves incomplete draft with zero Skills and validates only publication", async () => {
    const value = workflow();
    const state = mount(
      "SopDefinitionEditor.vue",
      { workflowId: value.id, template: value.template, skills },
      true,
    );
    state.addNode();
    await vue.nextTick();
    const saved = {
      ...value,
      draftVersion: 2,
      template: {
        ...value.template,
        version: 2,
        draft: model.cloneDefinition(state.draft.value),
      },
    };
    api.saveWorkflow.mockResolvedValueOnce(saved);
    await state.save();
    await vue.nextTick();
    expect(api.saveWorkflow).toHaveBeenCalledWith(value.id, {
      expectedVersion: 1,
      definition: saved.template.draft,
    });
    await state.publish();
    expect(api.publishWorkflow).not.toHaveBeenCalled();
    expect(
      state.issues.value.some(
        (issue: model.DefinitionIssue) => issue.field === "prompt",
      ),
    ).toBe(true);
    expect(renderedText(state.host)).toContain("可不选择 Skill");
    expect(renderedText(state.host)).toContain("Harness 自检");
    expect(renderedText(state.host)).toContain("明确确认");
    expect(renderedText(state.host)).toContain("实际结果");
  });

  it("restores only this workflow local draft and preserves dirty edits through refresh and conflict", async () => {
    const value = workflow();
    model.saveDefinitionDraft(localStorage, 8, value.id, 1, {
      name: "本机草稿",
      description: "",
      nodes: [],
    });
    model.saveDefinitionDraft(localStorage, 8, "workflow-b", 1, {
      name: "另一流程",
      description: "",
      nodes: [],
    });
    const state = mount("SopDefinitionEditor.vue", {
      workflowId: value.id,
      template: value.template,
      skills,
    });
    expect(state.draft.value.name).toBe("本机草稿");
    state.updateProps({
      workflowId: value.id,
      template: { ...value.template, version: 3 },
      skills,
    });
    await vue.nextTick();
    expect(state.draft.value.name).toBe("本机草稿");
    expect(state.baseVersion.value).toBe(1);
    api.saveWorkflow.mockRejectedValueOnce(
      new ApiError("conflict", "VERSION_CONFLICT", 409),
    );
    await state.save();
    expect(state.conflict.value).toBe(true);
    expect(state.draft.value.name).toBe("本机草稿");
    expect(
      model.readDefinitionDraft(localStorage, 8, "workflow-b", 1)?.name,
    ).toBe("另一流程");
  });

  it("edits every node field including six Skills, all delivery formats and execution modes", async () => {
    const value = workflow();
    const state = mount(
      "SopDefinitionEditor.vue",
      { workflowId: value.id, template: value.template, skills },
      true,
    );
    state.addNode();
    await vue.nextTick();
    const setField = async (label: string, value: unknown) => {
      const field = renderedNodes(
        state.host,
        (node) => node.props["aria-label"] === label,
      )[0];
      expect(field).toBeDefined();
      field.props["onUpdate:modelValue"](value);
      await vue.nextTick();
    };
    await setField("工作流名称", "自定义工作流");
    await setField("工作流说明", "描述");
    for (const [label, key] of [
      ["节点名称", "name"],
      ["节点目标", "goal"],
      ["节点提示词", "prompt"],
      ["所需输入", "input"],
      ["预期输出", "output"],
      ["完成条件", "completion"],
      ["追问策略", "questions"],
    ]) {
      await setField(label, key + "内容");
      expect(state.node.value[key]).toBe(key + "内容");
    }
    for (const format of shared.sopDeliveryFormats) {
      await setField("交付格式", format);
      expect(state.node.value.deliveryFormat).toBe(format);
    }
    for (const mode of shared.sopExecutionModes) {
      await setField("执行模式", mode);
      expect(state.node.value.executionMode).toBe(mode);
    }
    const skillIds = skills.slice(0, 6).map((skill) => skill.id);
    await setField("调用 Skill", skillIds);
    expect(state.node.value.skillIds).toEqual(skillIds);
    await setField("调用 Skill", []);
    await setField("允许跳过节点", true);
    expect(state.node.value.skippable).toBe(true);
    expect(model.definitionIssues(state.draft.value, skills)).toEqual([]);
    const saved = {
      ...value,
      draftVersion: 2,
      template: {
        ...value.template,
        version: 2,
        draft: model.cloneDefinition(state.draft.value),
      },
    };
    api.saveWorkflow.mockResolvedValueOnce(saved);
    await state.save();
    api.publishWorkflow.mockResolvedValueOnce({
      ...saved,
      template: {
        ...saved.template,
        version: 3,
        published: {
          version: 1,
          definition: saved.template.draft,
          publishedAt: "2026-12-12T00:00:00Z",
        },
      },
    });
    await state.publish();
    expect(api.publishWorkflow).toHaveBeenCalledWith(value.id, {
      expectedVersion: 2,
    });
  });

  it("discards a save response after switching away and returning to the workflow", async () => {
    const first = workflow();
    const second = workflow("workflow-b");
    let resolve!: (value: shared.SopWorkflowDetail) => void;
    api.saveWorkflow.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      workflowId: first.id,
      template: first.template,
      skills,
    });
    state.draft.value.name = "提交的修改";
    const saving = state.save();
    await vue.nextTick();
    state.updateProps({
      workflowId: second.id,
      template: second.template,
      skills,
    });
    await vue.nextTick();
    state.updateProps({
      workflowId: first.id,
      template: first.template,
      skills,
    });
    await vue.nextTick();
    const currentDraft = model.cloneDefinition(state.draft.value);
    resolve({
      ...first,
      draftVersion: 2,
      template: {
        ...first.template,
        version: 2,
        draft: { ...first.template.draft, name: "过期保存响应" },
      },
    });
    await saving;
    expect(state.baseVersion.value).toBe(1);
    expect(state.draft.value).toEqual(currentDraft);
    expect(
      state.emitted.filter((entry: unknown[]) => entry[0] === "saved"),
    ).toEqual([]);
  });

  it("omits legacy enabled metadata when saving an imported workflow draft", async () => {
    const value = workflow();
    value.template.draft.nodes = [{ ...definition().nodes[0], enabled: false }];
    const state = mount("SopDefinitionEditor.vue", {
      workflowId: value.id,
      template: value.template,
      skills,
    });
    state.draft.value.name = "迁移后的工作流";
    const saved = {
      ...value,
      draftVersion: 2,
      template: {
        ...value.template,
        version: 2,
        draft: model.cloneDefinition(state.draft.value),
      },
    };
    api.saveWorkflow.mockResolvedValueOnce(saved);
    await state.save();
    expect(
      api.saveWorkflow.mock.calls[0][1].definition.nodes[0],
    ).not.toHaveProperty("enabled");
    expect(state.node.value.skippable).toBe(
      value.template.draft.nodes[0].skippable,
    );
  });

  it("creates a blank workflow, copies it, toggles status and deletes an unpublished draft", async () => {
    const first = workflow();
    const second = workflow("workflow-b");
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    expect(state.selectedWorkflow.value).toBeNull();
    api.createWorkflow.mockResolvedValueOnce(first);
    await state.createWorkflow();
    expect(api.createWorkflow).toHaveBeenCalledWith();
    expect(state.selectedWorkflow.value.id).toBe(first.id);
    api.copyWorkflow.mockResolvedValueOnce(second);
    await state.copyWorkflow(first.id);
    expect(api.copyWorkflow).toHaveBeenCalledWith(first.id);
    expect(state.selectedWorkflow.value.id).toBe(second.id);
    api.setWorkflowStatus.mockResolvedValueOnce({
      ...second,
      status: "inactive",
      draftVersion: 2,
      template: { ...second.template, version: 2 },
    });
    await state.setWorkflowStatus(second.id, "inactive");
    expect(api.setWorkflowStatus).toHaveBeenCalledWith(second.id, {
      expectedVersion: 1,
      status: "inactive",
    });
    api.deleteWorkflow.mockResolvedValueOnce(undefined);
    api.getWorkflow.mockResolvedValueOnce(first);
    await state.deleteWorkflow(second.id);
    expect(api.deleteWorkflow).toHaveBeenCalledWith(second.id, {
      expectedVersion: 2,
    });
    expect(
      state.overview.value.workflows.map(
        (item: shared.SopWorkflowSummary) => item.id,
      ),
    ).toEqual([first.id]);
    expect(state.selectedWorkflow.value.id).toBe(first.id);
  });

  it("guards unsaved switching, clears an unresolved old run and ignores a stale workflow response", async () => {
    const first = workflow();
    const second = workflow("workflow-b");
    route.query = { workflowId: first.id, run: "7" };
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [first, second],
    });
    api.getWorkflow.mockResolvedValue(first);
    api.getRun.mockResolvedValue(run());
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    state.definitionEditor.value = {
      confirmLeave: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValue(true),
    };
    await state.selectWorkflow(second.id);
    expect(state.selectedWorkflow.value.id).toBe(first.id);
    let resolve!: (value: shared.SopWorkflowDetail) => void;
    api.getWorkflow.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const stale = state.loadWorkflow(first.id);
    api.getWorkflow.mockResolvedValue(second);
    await state.selectWorkflow(second.id);
    expect(route.query).toEqual({ workflowId: second.id });
    resolve(first);
    await stale;
    expect(state.selectedWorkflow.value.id).toBe(second.id);
    expect(state.workflowError.value).toBe("");
  });

  it("reports an explicitly missing workflow instead of falling back to a same-name workflow", async () => {
    route.query = { workflowId: "missing" };
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [workflow()],
    });
    api.getWorkflow.mockRejectedValue(
      new ApiError("工作流不存在", "NOT_FOUND", 404),
    );
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    expect(state.selectedWorkflow.value).toBeNull();
    expect(state.workflowError.value).toContain("工作流不存在");
    expect(route.query.workflowId).toBe("missing");
  });

  it("keeps newer saved metadata when a stale overview or status response finishes", async () => {
    const first = workflow();
    route.query = { workflowId: first.id };
    api.overview.mockImplementation(async () => ({
      template: template(),
      skills,
      runs: [],
      workflows: [{ ...first }],
    }));
    api.getWorkflow.mockResolvedValue(first);
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    let resolve!: (value: shared.SopWorkflowDetail) => void;
    api.setWorkflowStatus.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const changing = state.setWorkflowStatus(first.id, "inactive");
    state.acceptTemplate({
      ...first.template,
      version: 5,
      draft: { ...first.template.draft, name: "已保存的新名称" },
    });
    await state.loadOverview();
    expect(state.overview.value.workflows[0].draftVersion).toBe(5);
    resolve({
      ...first,
      draftVersion: 2,
      status: "inactive",
      template: { ...first.template, version: 2 },
    });
    await changing;
    expect(state.selectedWorkflow.value.draftVersion).toBe(5);
    expect(state.selectedWorkflow.value.name).toBe("已保存的新名称");
  });

  it("does not resurrect a deleted workflow from a pre-deletion overview response", async () => {
    const first = workflow();
    const second = workflow("workflow-b");
    const response = () => ({
      template: template(),
      skills,
      runs: [],
      workflows: [structuredClone(first), structuredClone(second)],
    });
    route.query = { workflowId: second.id };
    api.overview.mockImplementation(async () => response());
    api.getWorkflow.mockResolvedValue(second);
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    let resolve!: (value: shared.SopOverview) => void;
    api.overview.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const stale = state.loadOverview();
    api.deleteWorkflow.mockResolvedValueOnce(undefined);
    await state.deleteWorkflow(first.id);
    expect(
      state.overview.value.workflows.map(
        (item: shared.SopWorkflowSummary) => item.id,
      ),
    ).toEqual([second.id]);
    api.getWorkflow.mockClear();
    resolve(response());
    await stale;
    expect(
      state.overview.value.workflows.map(
        (item: shared.SopWorkflowSummary) => item.id,
      ),
    ).toEqual([second.id]);
    expect(state.selectedWorkflow.value.id).toBe(second.id);
    expect(api.getWorkflow).not.toHaveBeenCalled();
  });

  it.each(["create", "copy"] as const)(
    "keeps a %s result when a pre-mutation overview finishes later",
    async (action) => {
      const first = workflow();
      const second = workflow("workflow-b");
      const response = () => ({
        template: template(),
        skills,
        runs: [],
        workflows: [structuredClone(first)],
      });
      route.query = { workflowId: first.id };
      api.overview.mockImplementation(async () => response());
      api.getWorkflow.mockResolvedValue(first);
      const state = mount("../../pages/SopPage.vue", {});
      await state.loadOverview();
      let resolve!: (value: shared.SopOverview) => void;
      api.overview.mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
      const stale = state.loadOverview();
      if (action === "create") {
        api.createWorkflow.mockResolvedValueOnce(second);
        await state.createWorkflow();
      } else {
        api.copyWorkflow.mockResolvedValueOnce(second);
        await state.copyWorkflow(first.id);
      }
      api.getWorkflow.mockClear();
      resolve(response());
      await stale;
      expect(
        state.overview.value.workflows.map(
          (item: shared.SopWorkflowSummary) => item.id,
        ),
      ).toEqual([first.id, second.id]);
      expect(state.selectedWorkflow.value.id).toBe(second.id);
      expect(state.workflowError.value).toBe("");
      expect(api.getWorkflow).not.toHaveBeenCalled();
    },
  );
});
describe("SOP configuration drafts", () => {
  it("preserves a local edit on save conflict and cancels leaving when requested", async () => {
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    state.draft.value.nodes[0].goal = "用户正在编辑的目标";
    api.saveDefinition.mockRejectedValueOnce(
      new ApiError("conflict", "VERSION_CONFLICT", 409),
    );
    await state.save();
    expect(state.draft.value.nodes[0].goal).toBe("用户正在编辑的目标");
    expect(state.conflict.value).toBe(true);
    expect(state.baseVersion.value).toBe(1);
    confirm.mockRejectedValueOnce(new Error("cancel"));
    expect(await state.confirmLeave()).toBe(false);
  });

  it("does not publish edits before saving them", async () => {
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    state.draft.value.name = "new unsaved name";
    await state.publish();
    expect(api.publishDefinition).not.toHaveBeenCalled();
  });

  it("does not publish a draft edited while publication confirmation is open", async () => {
    let resolve!: (value: boolean) => void;
    confirm.mockReturnValueOnce(
      new Promise<boolean>((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    const publishing = state.publish();
    await vue.nextTick();
    expect(confirm).toHaveBeenCalledOnce();
    state.draft.value.name = "确认期间的新编辑";
    resolve(true);
    await publishing;
    expect(api.publishDefinition).not.toHaveBeenCalled();
    expect(state.draft.value.name).toBe("确认期间的新编辑");
    expect(state.error.value).toContain("重新核对");
  });

  it("does not publish an unreviewed server configuration refreshed during confirmation", async () => {
    let resolve!: (value: boolean) => void;
    confirm.mockReturnValueOnce(
      new Promise<boolean>((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    const publishing = state.publish();
    await vue.nextTick();
    expect(confirm).toHaveBeenCalledOnce();
    const refreshed = { ...template(), version: 4 };
    refreshed.draft.name = "尚未审阅的服务器配置";
    state.updateProps({ template: refreshed, skills });
    await vue.nextTick();
    expect(state.baseVersion.value).toBe(4);
    resolve(true);
    await publishing;
    expect(api.publishDefinition).not.toHaveBeenCalled();
    expect(state.error.value).toContain("重新核对");
  });

  it("does not replace a newer refreshed configuration with an older publish response", async () => {
    let resolve!: (value: shared.SopTemplate) => void;
    api.publishDefinition.mockReturnValueOnce(
      new Promise<shared.SopTemplate>((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    const publishing = state.publish();
    await vue.nextTick();
    await vue.nextTick();
    expect(api.publishDefinition).toHaveBeenCalledExactlyOnceWith(1);
    const refreshed = { ...template(), version: 4 };
    refreshed.draft.name = "较新的服务器配置";
    state.updateProps({ template: refreshed, skills });
    await vue.nextTick();
    resolve({ ...template(), version: 2 });
    await publishing;
    expect(state.baseVersion.value).toBe(4);
    expect(state.draft.value.name).toBe("较新的服务器配置");
  });

  it("preserves new draft edits made before a publish response returns", async () => {
    let resolve!: (value: shared.SopTemplate) => void;
    api.publishDefinition.mockReturnValueOnce(
      new Promise<shared.SopTemplate>((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    const publishing = state.publish();
    await vue.nextTick();
    await vue.nextTick();
    expect(api.publishDefinition).toHaveBeenCalledExactlyOnceWith(1);
    state.draft.value.name = "请求期间的未保存编辑";
    resolve({ ...template(), version: 2 });
    await publishing;
    expect(state.draft.value.name).toBe("请求期间的未保存编辑");
    expect(state.baseVersion.value).toBe(2);
    expect(state.dirty.value).toBe(true);
  });

  it("preserves local edits when a save response arrives behind a newer server version", async () => {
    let resolve!: (value: shared.SopTemplate) => void;
    api.saveDefinition.mockReturnValueOnce(
      new Promise<shared.SopTemplate>((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    state.draft.value.name = "本机配置编辑";
    const saving = state.save();
    await vue.nextTick();
    expect(api.saveDefinition).toHaveBeenCalledOnce();
    state.updateProps({ template: { ...template(), version: 4 }, skills });
    await vue.nextTick();
    resolve({ ...template(), version: 2 });
    await saving;
    expect(state.draft.value.name).toBe("本机配置编辑");
    expect(state.baseVersion.value).toBe(1);
    expect(state.conflict.value).toBe(true);
  });

  it("preserves edits made after a configuration save request began", async () => {
    let resolve!: (value: shared.SopTemplate) => void;
    api.saveDefinition.mockReturnValueOnce(
      new Promise<shared.SopTemplate>((done) => {
        resolve = done;
      }),
    );
    const state = mount("SopDefinitionEditor.vue", {
      template: template(),
      skills,
    });
    state.draft.value.name = "已提交的编辑";
    const saving = state.save();
    await vue.nextTick();
    expect(api.saveDefinition).toHaveBeenCalledOnce();
    state.draft.value.name = "请求之后的新编辑";
    const saved = { ...template(), version: 2 };
    saved.draft.name = "已提交的编辑";
    resolve(saved);
    await saving;
    expect(state.draft.value.name).toBe("请求之后的新编辑");
    expect(state.baseVersion.value).toBe(2);
    expect(state.dirty.value).toBe(true);
    await vue.nextTick();
    expect(model.readDefinitionDraft(localStorage, 8, 2)?.name).toBe(
      "请求之后的新编辑",
    );
  });
});

describe("SOP refresh concurrency", () => {
  it.each([
    ["create", "loaded"],
    ["copy", "loaded"],
    ["create", "pending"],
    ["copy", "pending"],
  ])(
    "keeps the new workflow selected after %s with an old %s run",
    async (action, oldState) => {
      const first = workflow("workflow-a");
      const second = workflow("workflow-b");
      const oldRun = { ...run(), workflowId: first.id };
      route.query = { workflowId: first.id, run: String(oldRun.id) };
      api.overview.mockResolvedValue({
        template: template(),
        skills,
        runs: [],
        workflows: [first],
      });
      api.getWorkflow.mockImplementation(async (id) =>
        id === first.id ? first : second,
      );
      let finishOld!: (value: shared.SopRun) => void;
      if (oldState === "pending")
        api.getRun.mockReturnValueOnce(
          new Promise((resolve) => {
            finishOld = resolve;
          }),
        );
      else api.getRun.mockResolvedValueOnce(oldRun);
      const state = mount("../../pages/SopPage.vue", {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (oldState === "loaded")
        expect(state.selectedRun.value?.id).toBe(oldRun.id);
      if (action === "create") {
        api.createWorkflow.mockResolvedValueOnce(second);
        await state.createWorkflow();
      } else {
        api.copyWorkflow.mockResolvedValueOnce(second);
        await state.copyWorkflow(first.id);
      }
      expect(route.query).toEqual({ workflowId: second.id });
      expect(state.selectedRun.value).toBeNull();
      expect(state.runLoading.value).toBe(false);
      if (oldState === "pending") {
        finishOld(oldRun);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(state.selectedId.value).toBe(second.id);
      expect(state.selectedWorkflow.value.id).toBe(second.id);
      expect(state.selectedRun.value).toBeNull();
      expect(route.query).toEqual({ workflowId: second.id });
    },
  );
  it("clears an incompatible selected run when explicitly switching workflows", async () => {
    route.query = { workflowId: "workflow-a", run: "7" };
    api.getRun.mockResolvedValue({ ...run(), workflowId: "workflow-a" });
    api.getWorkflow.mockImplementation(async (id) => workflow(id));
    const state = mount("../../pages/SopPage.vue", {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    await state.selectWorkflow("workflow-b");
    expect(route.query).toEqual({ workflowId: "workflow-b" });
    expect(state.selectedRun.value).toBeNull();
  });
  it("resolves a run-only deep link to its frozen workflow instead of selecting the first list item", async () => {
    route.query = { run: "7" };
    const a = workflow("workflow-a");
    const b = workflow("workflow-b");
    api.overview.mockResolvedValue({
      template: template(),
      skills,
      runs: [],
      workflows: [a, b],
    });
    api.getWorkflow.mockImplementation(async (id) => (id === a.id ? a : b));
    api.getRun.mockResolvedValue({
      ...run(),
      workflowId: b.id,
      workflowName: b.name,
    });
    const state = mount("../../pages/SopPage.vue", {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.selectedId.value).toBe(b.id);
    expect(route.query).toEqual({ run: "7", workflowId: b.id });
    expect(api.getWorkflow).not.toHaveBeenCalledWith(a.id);
  });

  it("does not navigate back after an overview response arrives after unmount", async () => {
    let done!: (value: unknown) => void;
    api.overview.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    mount("../../pages/SopPage.vue", {});
    disposers.pop()!();
    done({ template: template(), skills, runs: [], workflows: [workflow()] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(replaceRoute).not.toHaveBeenCalled();
  });

  it.each(["create", "copy"])(
    "does not install a completed %s after page unmount",
    async (action) => {
      const state = mount("../../pages/SopPage.vue", {});
      await state.loadOverview();
      let done!: (value: unknown) => void;
      if (action === "create")
        api.createWorkflow.mockReturnValueOnce(
          new Promise((resolve) => {
            done = resolve;
          }),
        );
      else
        api.copyWorkflow.mockReturnValueOnce(
          new Promise((resolve) => {
            done = resolve;
          }),
        );
      const pending =
        action === "create"
          ? state.createWorkflow()
          : state.copyWorkflow("workflow-a");
      await vue.nextTick();
      disposers.pop()!();
      done(workflow());
      await pending;
      expect(replaceRoute).not.toHaveBeenCalled();
    },
  );
  it.each(["create", "copy"])(
    "does not send %s after a leave confirmation resolves on an unmounted page",
    async (action) => {
      const state = mount("../../pages/SopPage.vue", {});
      await state.loadOverview();
      let done!: (value: boolean) => void;
      state.definitionEditor.value = {
        confirmLeave: () =>
          new Promise((resolve) => {
            done = resolve;
          }),
      };
      const pending =
        action === "create"
          ? state.createWorkflow()
          : state.copyWorkflow("workflow-a");
      disposers.pop()!();
      done(true);
      await pending;
      expect(api.createWorkflow).not.toHaveBeenCalled();
      expect(api.copyWorkflow).not.toHaveBeenCalled();
    },
  );
  it("ignores an older run response when a newer refresh finishes first", async () => {
    let resolveOld!: (value: shared.SopRun) => void;
    api.getRun.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
    );
    api.getRun.mockResolvedValueOnce({ ...run(), version: 5 });
    const state = mount("../../pages/SopPage.vue", {});
    const oldRefresh = state.loadRun(7);
    const newRefresh = state.loadRun(7);
    await newRefresh;
    resolveOld({ ...run(), version: 3 });
    await oldRefresh;
    expect(state.selectedRun.value.version).toBe(5);
  });

  it("does not replace a newer configuration with a stale overview", async () => {
    api.overview.mockResolvedValue({ template: template(), skills, runs: [] });
    const state = mount("../../pages/SopPage.vue", {});
    await state.loadOverview();
    let resolve!: (value: shared.SopOverview) => void;
    api.overview.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const refresh = state.loadOverview();
    state.acceptTemplate({ ...template(), version: 5 });
    resolve({ template: template(), skills, runs: [] });
    await refresh;
    expect(state.overview.value.template.version).toBe(5);
  });
});

describe("SOP version history", () => {
  it("discards history details after switching workflow and preserves dirty reloads", async () => {
    api.listWorkflowVersions.mockResolvedValue({ versions: [] });
    const state = mount("SopVersionHistory.vue", {
      workflowId: "flow-a",
      template: template(),
      configurationDirty: false,
    });
    await state.loadVersions();
    let done!: (value: unknown) => void;
    api.getWorkflowVersion.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const oldLoad = state.selectVersion(1);
    state.updateProps({
      workflowId: "flow-b",
      template: template(),
      configurationDirty: true,
    });
    await vue.nextTick();
    done({ version: 1, definition: definition() });
    await oldLoad;
    expect(state.detail.value).toBeNull();
    await state.reloadServer();
    expect(api.getWorkflow).not.toHaveBeenCalled();
    expect(state.error.value).toContain("未保存修改");
  });
  it("scopes history and restore to the selected workflow and shows its real count", async () => {
    const value = {
      ...definition(),
      nodes: [{ ...definition().nodes[0], id: "custom-one" }],
    };
    api.listWorkflowVersions.mockResolvedValue({
      versions: [{ version: 3, publishedAt: "2026-12-12T00:00:00Z" }],
    });
    api.getWorkflowVersion.mockResolvedValue({
      workflowId: "flow-a",
      version: 3,
      publishedAt: "2026-12-12T00:00:00Z",
      definition: value,
    });
    const restored = workflow("flow-a");
    restored.template.version = 6;
    api.restoreWorkflowVersion.mockResolvedValue(restored);
    const state = mount(
      "SopVersionHistory.vue",
      {
        workflowId: "flow-a",
        template: {
          ...template(),
          workflowId: "flow-a",
          version: 5,
          draft: value,
        },
        configurationDirty: false,
      },
      true,
    );
    await state.loadVersions();
    await vue.nextTick();
    expect(api.listWorkflowVersions).toHaveBeenCalledWith("flow-a");
    expect(api.getWorkflowVersion).toHaveBeenCalledWith("flow-a", 3);
    expect(renderedText(state.host)).toContain("1 个节点");
    await state.restoreSelected();
    expect(api.restoreWorkflowVersion).toHaveBeenCalledWith("flow-a", 3, {
      expectedVersion: 5,
    });
    expect(state.emitted).toContainEqual(["restored", restored.template]);
  });

  it("ignores an earlier version request after selection moves away and back", async () => {
    api.listWorkflowVersions.mockResolvedValue({ versions: [] });
    const state = mount("SopVersionHistory.vue", {
      workflowId: "flow-a",
      template: template(),
      configurationDirty: false,
    });
    await state.loadVersions();
    let done!: (value: unknown) => void;
    api.getWorkflowVersion.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const oldLoad = state.selectVersion(1);
    api.getWorkflowVersion.mockResolvedValueOnce({
      version: 2,
      definition: definition(),
    });
    await state.selectVersion(2);
    api.getWorkflowVersion.mockResolvedValueOnce({
      version: 1,
      definition: { ...definition(), name: "最新响应" },
    });
    await state.selectVersion(1);
    done({ version: 1, definition: { ...definition(), name: "过期响应" } });
    await oldLoad;
    expect(state.detail.value.definition.name).toBe("最新响应");
  });
  it("compares the previous release first and tracks graph-only changes", async () => {
    const old = definition();
    const current = structuredClone(old);
    current.nodes[0].nextIds = ["scope", "prd"];
    current.nodes[0].branch = {
      source: "brief",
      operator: "contains",
      value: "评审",
      otherwiseId: "prd",
    };
    api.definitionVersions.mockResolvedValue({
      versions: [{ version: 2 }, { version: 1 }],
    });
    api.definitionVersion.mockResolvedValue({ version: 1, definition: old });
    const state = mount("SopVersionHistory.vue", {
      template: {
        ...template(),
        published: { version: 2, definition: current },
      },
      configurationDirty: false,
    });
    await state.loadVersions();
    expect(state.selectedVersion.value).toBe(1);
    expect(state.visibleDiffs.value).toHaveLength(1);
    expect(
      state.visibleDiffs.value[0].changes.map(
        (x: { field: string }) => x.field,
      ),
    ).toEqual(["nextIds", "branch"]);
    state.showAll.value = true;
    expect(state.visibleDiffs.value).toHaveLength(12);
    state.compareDraft.value = true;
    expect(state.changed.value).toHaveLength(0);
  });
  it("loads a selected version and produces the stable old/new node diff", async () => {
    const old = definition();
    old.nodes[0].goal = "历史目标";
    const current = definition();
    current.nodes[0].goal = "当前目标";
    api.definitionVersions.mockResolvedValue({
      versions: [
        { version: 2, publishedAt: "2026-12-10T12:00:00Z" },
        { version: 1, publishedAt: "2026-12-09T12:00:00Z" },
      ],
    });
    api.definitionVersion.mockResolvedValue({
      version: 1,
      publishedAt: "2026-12-09T12:00:00Z",
      definition: old,
    });
    const state = mount("SopVersionHistory.vue", {
      template: {
        ...template(),
        version: 3,
        published: {
          version: 2,
          publishedAt: "2026-12-10T12:00:00Z",
          definition: current,
        },
      },
      configurationDirty: false,
    });
    await state.loadVersions();
    await state.selectVersion(1);
    expect(api.definitionVersion).toHaveBeenCalledWith(1);
    expect(state.diffs.value).toHaveLength(12);
    expect(state.diffs.value[0].changes[0]).toMatchObject({
      field: "goal",
      oldValue: "历史目标",
      newValue: "当前目标",
    });
  });

  it("restores a historical version to draft only after confirmation", async () => {
    api.definitionVersions.mockResolvedValue({
      versions: [{ version: 1, publishedAt: "2026-12-09T12:00:00Z" }],
    });
    api.definitionVersion.mockResolvedValue({
      version: 1,
      publishedAt: "2026-12-09T12:00:00Z",
      definition: definition(),
    });
    const restored = { ...template(), version: 4 };
    api.restoreDefinitionVersion.mockResolvedValue({ template: restored });
    const state = mount("SopVersionHistory.vue", {
      template: { ...template(), version: 3 },
      configurationDirty: false,
    });
    await state.loadVersions();
    await state.selectVersion(1);
    await state.restoreSelected();
    expect(confirm).toHaveBeenCalledOnce();
    expect(String(confirm.mock.calls[0][0])).toContain("不会自动发布");
    expect(api.restoreDefinitionVersion).toHaveBeenCalledExactlyOnceWith(1, 3);
    expect(api.publishDefinition).not.toHaveBeenCalled();
    expect(state.emitted).toContainEqual(["restored", restored]);
  });

  it("preserves unsaved editor work by preventing a restore over it", async () => {
    api.definitionVersions.mockResolvedValue({
      versions: [{ version: 1, publishedAt: "2026-12-09T12:00:00Z" }],
    });
    const state = mount("SopVersionHistory.vue", {
      template: { ...template(), version: 3 },
      configurationDirty: true,
    });
    await state.loadVersions();
    await state.selectVersion(1);
    await state.restoreSelected();
    expect(api.restoreDefinitionVersion).not.toHaveBeenCalled();
    expect(state.error.value).toContain("未保存修改");
  });

  it("explains a restore conflict and reloads the current server configuration", async () => {
    api.definitionVersions.mockResolvedValue({
      versions: [{ version: 1, publishedAt: "2026-12-09T12:00:00Z" }],
    });
    api.definitionVersion.mockResolvedValue({
      version: 1,
      publishedAt: "2026-12-09T12:00:00Z",
      definition: definition(),
    });
    api.restoreDefinitionVersion.mockRejectedValue(
      new ApiError("conflict", "VERSION_CONFLICT", 409),
    );
    const latest = { ...template(), version: 4 };
    api.overview.mockResolvedValue({ template: latest, skills, runs: [] });
    const state = mount("SopVersionHistory.vue", {
      template: { ...template(), version: 3 },
      configurationDirty: false,
    });
    await state.loadVersions();
    await state.selectVersion(1);
    await state.restoreSelected();
    expect(state.error.value).toContain("服务器草稿已更新");
    await state.reloadServer();
    expect(state.emitted).toContainEqual(["restored", latest]);
    expect(state.error.value).toBe("");
  });
});

describe("SOP run observation and Harness access", () => {
  it.each(["same-run", "other-run"])(
    "preserves newer manual feedback text after a pending submission for %s",
    async (change) => {
      api.feedback.mockResolvedValue({ items: [], counts: {} });
      api.getRun.mockImplementation(async (id) => ({
        ...run(),
        id,
        workflowId: "flow-a",
      }));
      const state = mount("SopFeedbackPanel.vue", { workflowId: "flow-a" });
      state.manual.value.runId = 7;
      await new Promise((resolve) => setTimeout(resolve, 0));
      state.manual.value.reason = "提交的原因";
      state.manual.value.context = "提交的上下文";
      let done!: (value: unknown) => void;
      api.createFeedback.mockReturnValueOnce(
        new Promise((resolve) => {
          done = resolve;
        }),
      );
      const pending = state.submitManual();
      if (change === "other-run") {
        state.manual.value.runId = 8;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      state.manual.value.reason = "下一条反馈原因";
      state.manual.value.context = "下一条反馈上下文";
      done({});
      await pending;
      expect(state.manual.value.reason).toBe("下一条反馈原因");
      expect(state.manual.value.context).toBe("下一条反馈上下文");
      expect(state.manual.value.runId).toBe(change === "other-run" ? 8 : 7);
    },
  );
  it.each(["unmount", "workflow-switch"])(
    "ignores a manual feedback response after %s",
    async (change) => {
      api.feedback.mockResolvedValue({ items: [], counts: {} });
      api.getRun.mockResolvedValue({ ...run(), workflowId: "flow-a" });
      const state = mount("SopFeedbackPanel.vue", { workflowId: "flow-a" });
      state.manual.value.runId = 7;
      await new Promise((resolve) => setTimeout(resolve, 0));
      state.manual.value.reason = "实际原因";
      state.manual.value.context = "实际上下文";
      let done!: (value: unknown) => void;
      api.createFeedback.mockReturnValueOnce(
        new Promise((resolve) => {
          done = resolve;
        }),
      );
      const pending = state.submitManual();
      if (change === "unmount") disposers.pop()!();
      else {
        state.updateProps({ workflowId: "flow-b" });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const requests = api.feedback.mock.calls.length;
      done({});
      await pending;
      expect(message.success).not.toHaveBeenCalled();
      expect(api.feedback).toHaveBeenCalledTimes(requests);
    },
  );
  it("discards old manual-node fetches when another run is selected", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    let done!: (value: unknown) => void;
    api.getRun.mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    const state = mount("SopFeedbackPanel.vue", { workflowId: "flow-a" });
    state.manual.value.runId = 7;
    await vue.nextTick();
    const next = {
      ...run(),
      id: 8,
      workflowId: "flow-a",
      definition: {
        ...definition(),
        nodes: [
          { ...definition().nodes[0], id: "new-node", name: "当前运行节点" },
        ],
      },
    };
    api.getRun.mockResolvedValueOnce(next);
    state.manual.value.runId = 8;
    await vue.nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    done({ ...run(), workflowId: "flow-a" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.manualNodes.value).toEqual([
      { id: "new-node", name: "当前运行节点" },
    ]);
    expect(state.manual.value.nodeId).toBe("new-node");
  });
  it("uses snapshot nodes for dynamic feedback options and scopes queries by workflow", async () => {
    const dynamic = run();
    dynamic.workflowId = "flow-a";
    dynamic.definition.nodes = [
      {
        ...dynamic.definition.nodes[0],
        id: "custom-node",
        name: "历史节点名称",
      },
    ];
    dynamic.currentNodeId = "custom-node";
    api.getRun.mockResolvedValue(dynamic);
    api.feedback.mockResolvedValue({
      items: [
        {
          id: 1,
          runId: 7,
          workflowId: "flow-a",
          workflowName: "历史工作流",
          nodeId: "custom-node",
          nodeName: "历史节点名称",
          type: "repeat",
          reason: "实际原因",
          context: "实际场景",
        },
      ],
      counts: { repeat: 1 },
    });
    api.createFeedback.mockResolvedValue({});
    const state = mount(
      "SopFeedbackPanel.vue",
      { workflowId: "flow-a", runs: [{ ...dynamic, definition: undefined }] },
      true,
    );
    await state.load();
    state.manual.value.runId = 7;
    await vue.nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.feedback).toHaveBeenLastCalledWith({ workflowId: "flow-a" });
    expect(state.manualNodes.value).toEqual([
      { id: "custom-node", name: "历史节点名称" },
    ]);
    expect(state.manual.value.nodeId).toBe("custom-node");
    expect(state.affectedNodes.value).toEqual([
      { id: "custom-node", name: "历史节点名称", count: 1 },
    ]);
    expect(renderedText(state.host)).toContain("历史节点名称");
    state.manual.value.reason = "实际原因";
    state.manual.value.context = "实际场景";
    await state.submitManual();
    expect(api.createFeedback).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ nodeId: "custom-node" }),
    );
  });

  it("shows dynamic run progress and execution-mode guidance from the frozen definition", async () => {
    const value = run();
    value.workflowName = "冻结工作流";
    value.definition.nodes = [
      {
        ...value.definition.nodes[0],
        id: "custom-human",
        name: "人工交付",
        executionMode: "human",
      },
    ];
    value.currentNodeId = "custom-human";
    value.steps = [
      { ...value.steps[0], nodeId: "custom-human", status: "waiting_external" },
    ];
    const state = mount("SopRunDetail.vue", { run: value }, true);
    await vue.nextTick();
    expect(renderedText(state.host)).toContain("冻结工作流");
    expect(renderedText(state.host)).toContain("0 / 1 步已处理");
    expect(renderedText(state.host)).toContain("等待用户提供实际结果");
    expect(renderedText(state.host)).not.toContain("/ 12");
  });
  it("omits cleared filters from both feedback loading and evidence export", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    api.exportFeedback.mockResolvedValue('{"items":[]}');
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    const state = mount("SopFeedbackPanel.vue", {});
    state.filters.value = {
      type: "",
      runId: "",
      nodeId: null,
      sopVersion: null,
      from: null,
      to: null,
    };
    await state.load();
    expect(api.feedback).toHaveBeenLastCalledWith({});
    await state.exportEvidence();
    expect(api.exportFeedback).toHaveBeenLastCalledWith({});
  });

  it("keeps the latest filtered feedback when an older response arrives last", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    const state = mount("SopFeedbackPanel.vue", {});
    await state.load();
    let resolveOld!: (value: {
      items: [];
      counts: Record<string, number>;
    }) => void;
    api.feedback.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
    );
    state.filters.value.nodeId = "intake";
    const oldLoad = state.load();
    const latest = { items: [], counts: { repeat: 2 } };
    api.feedback.mockResolvedValueOnce(latest);
    state.filters.value.nodeId = "scope";
    await state.load();
    resolveOld({ items: [], counts: { repeat: 9 } });
    await oldLoad;
    expect(api.feedback).toHaveBeenLastCalledWith({ nodeId: "scope" });
    expect(state.data.value).toEqual(latest);
    expect(state.error.value).toBe("");
    expect(state.loading.value).toBe(false);
  });

  it("lets only the latest feedback request finish loading or report an error", async () => {
    const initial = { items: [], counts: { repeat: 2 } };
    api.feedback.mockResolvedValue(initial);
    const state = mount("SopFeedbackPanel.vue", {});
    await state.load();
    let resolveOld!: (value: {
      items: [];
      counts: Record<string, number>;
    }) => void;
    let rejectLatest!: (cause: Error) => void;
    api.feedback.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
    );
    api.feedback.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectLatest = reject;
      }),
    );
    const oldLoad = state.load();
    const latestLoad = state.load();
    resolveOld({ items: [], counts: { repeat: 9 } });
    await oldLoad;
    expect(state.loading.value).toBe(true);
    expect(state.data.value).toEqual(initial);
    rejectLatest(new Error("当前筛选请求失败"));
    await latestLoad;
    expect(state.loading.value).toBe(false);
    expect(state.error.value).toBe("当前筛选请求失败");
    expect(state.data.value).toEqual(initial);
  });

  it("ignores an obsolete feedback error after a newer request succeeds", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    const state = mount("SopFeedbackPanel.vue", {});
    await state.load();
    let rejectOld!: (cause: Error) => void;
    api.feedback.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectOld = reject;
      }),
    );
    const oldLoad = state.load();
    const latest = { items: [], counts: { repeat: 2 } };
    api.feedback.mockResolvedValueOnce(latest);
    await state.load();
    rejectOld(new Error("已过期的筛选请求失败"));
    await oldLoad;
    expect(state.data.value).toEqual(latest);
    expect(state.error.value).toBe("");
    expect(state.loading.value).toBe(false);
  });

  it("reports unavailable clipboard access without claiming evidence was copied", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    api.exportFeedback.mockResolvedValue('{"items":[]}');
    vi.stubGlobal("navigator", {});
    const state = mount("SopFeedbackPanel.vue", {});
    await state.load();
    await state.exportEvidence();
    expect(state.error.value).toContain("剪贴板");
    expect(state.error.value).toContain("重试");
    expect(message.success).not.toHaveBeenCalled();
  });

  it("clears an earlier error after evidence is successfully copied on retry", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    api.exportFeedback.mockResolvedValue('{"items":[]}');
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error("剪贴板访问被拒绝"))
      .mockResolvedValueOnce(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const state = mount("SopFeedbackPanel.vue", {});
    await state.load();
    await state.exportEvidence();
    expect(state.error.value).toBe("剪贴板访问被拒绝");
    expect(message.success).not.toHaveBeenCalled();
    await state.exportEvidence();
    expect(writeText).toHaveBeenLastCalledWith('{"items":[]}');
    expect(state.error.value).toBe("");
    expect(message.success).toHaveBeenCalledExactlyOnceWith("反馈证据已复制");
  });

  it("summarizes affected nodes from the currently filtered feedback", async () => {
    const feedback = (
      id: number,
      nodeId: shared.SopFeedback["nodeId"],
    ): shared.SopFeedback => ({
      id,
      runId: 7,
      sopVersion: 1,
      nodeId,
      nodeName: shared.defaultSopNodes.find((node) => node.id === nodeId)?.name,
      type: "prompt_change",
      reason: "补充边界",
      context: "上下文不足",
      sourceEventType: null,
      sourceEventReason: null,
      sourceEventCreatedAt: null,
      createdAt: "2026-12-11T00:00:00Z",
    });
    api.feedback.mockResolvedValue({
      items: [
        feedback(1, "intake"),
        feedback(2, "scope"),
        feedback(3, "intake"),
      ],
      counts: { prompt_change: 3 },
    });
    const state = mount("SopFeedbackPanel.vue", {}, true);
    await state.load();
    await vue.nextTick();
    const summary = () =>
      renderedNodes(
        state.host,
        (node) => node.props["aria-label"] === "受影响节点统计",
      )[0];
    expect(summary()).toBeDefined();
    expect(renderedText(summary())).toContain("需求接收与澄清：2");
    expect(renderedText(summary())).toContain("排序、立项与范围确认：1");
    expect(
      state.affectedNodes.value.map((node: { id: string; count: number }) => [
        node.id,
        node.count,
      ]),
    ).toEqual([
      ["intake", 2],
      ["scope", 1],
    ]);

    api.feedback.mockResolvedValue({
      items: [feedback(2, "scope")],
      counts: { prompt_change: 1 },
    });
    state.filters.value.nodeId = "scope";
    await state.load();
    await vue.nextTick();
    expect(api.feedback).toHaveBeenLastCalledWith({ nodeId: "scope" });
    expect(renderedText(summary())).not.toContain("需求接收与澄清");
    expect(renderedText(summary())).toContain("排序、立项与范围确认：1");

    api.feedback.mockResolvedValue({ items: [], counts: {} });
    await state.load();
    await vue.nextTick();
    expect(state.affectedNodes.value).toEqual([]);
    expect(summary()).toBeUndefined();
  });

  it("opens the linked run from a feedback entry and renders its source event evidence", async () => {
    const sourceDate = "2026-12-10T08:30:00Z";
    api.feedback.mockResolvedValue({
      items: [
        {
          id: 1,
          runId: 7,
          sopVersion: 1,
          nodeId: "intake",
          type: "rejection",
          reason: "退回确认需求",
          context: "请补充目标用户",
          sourceEventType: "reject",
          sourceEventReason: "范围尚未确认",
          sourceEventCreatedAt: sourceDate,
          createdAt: "2026-12-11T00:00:00Z",
        },
      ],
      counts: { rejection: 1 },
    });
    const state = mount("SopFeedbackPanel.vue", {}, true);
    await state.load();
    await vue.nextTick();
    const entry = renderedNodes(state.host, (node) => node.type === "li")[0];
    const openRun = renderedNodes(
      entry,
      (node) => node.type === "button" && renderedText(node).includes("#7"),
    )[0];
    expect(openRun).toBeDefined();
    expect(openRun.props["aria-label"]).toBe("查看运行 #7");
    openRun.props.onClick();
    expect(state.emitted).toContainEqual(["open-run", 7]);
    expect(renderedText(entry)).toContain("退回确认需求");
    expect(renderedText(entry)).toContain("请补充目标用户");
    expect(renderedText(entry)).toContain("reject");
    expect(renderedText(entry)).toContain("范围尚未确认");
    expect(renderedText(entry)).toContain(model.formatSopDate(sourceDate));
    expect(renderedText(state.host)).not.toContain("手动记录。");
    state.toggleFilters();
    await vue.nextTick();
    expect(renderedText(state.host)).toContain("当前工作流内生效");
    state.beginFeedback();
    await vue.nextTick();
    expect(renderedText(state.host)).toContain(
      "重复执行、提示词调整和 Skill 调整由使用者手动记录",
    );
  });

  it("submits explicit feedback and applies SOP version and date filters before export", async () => {
    api.getRun.mockResolvedValue(run());
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    api.createFeedback.mockResolvedValue({});
    api.exportFeedback.mockResolvedValue('{"items":[]}');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const state = mount("SopFeedbackPanel.vue", {
      runs: [
        {
          id: 7,
          title: "运行",
          status: "active",
          currentNodeId: "intake",
          sopVersion: 3,
          updatedAt: "2026-12-11T00:00:00Z",
        },
      ],
    });
    state.manual.value.runId = 7;
    await vue.nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    state.manual.value.nodeId = "intake";
    state.manual.value.type = "skill_change";
    state.manual.value.reason = "替换不适用的 Skill";
    state.manual.value.context = "当前 Skill 不支持本机目录检查";
    await state.submitManual();
    expect(api.createFeedback).toHaveBeenCalledWith(7, {
      nodeId: "intake",
      type: "skill_change",
      reason: "替换不适用的 Skill",
      context: "当前 Skill 不支持本机目录检查",
    });
    state.filters.value.sopVersion = 3;
    state.filters.value.from = "2026-12-01";
    state.filters.value.to = "2026-12-11";
    await state.load();
    expect(api.feedback).toHaveBeenLastCalledWith({
      sopVersion: 3,
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-11T23:59:59.999Z",
    });
    await state.exportEvidence();
    expect(api.exportFeedback).toHaveBeenCalledWith({
      sopVersion: 3,
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-11T23:59:59.999Z",
    });
    expect(writeText).toHaveBeenCalledWith('{"items":[]}');
  });

  it("copies the applied query even after a filter edit or a failed search", async () => {
    api.feedback.mockResolvedValue({ items: [], counts: {} });
    api.exportFeedback.mockResolvedValue("{}");
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    const state = mount("SopFeedbackPanel.vue", { workflowId: "flow-a" });
    state.filters.value = { type: "repeat" };
    await state.load();
    state.filters.value.type = "skip";
    expect(state.pending.value).toBe(true);
    await state.exportEvidence();
    expect(api.exportFeedback).toHaveBeenLastCalledWith({
      workflowId: "flow-a",
      type: "repeat",
    });
    api.feedback.mockRejectedValueOnce(new Error("network"));
    await state.load();
    await state.exportEvidence();
    expect(api.exportFeedback).toHaveBeenLastCalledWith({
      workflowId: "flow-a",
      type: "repeat",
    });
  });
  it("loads structured intervention feedback and exports the filtered evidence", async () => {
    api.feedback.mockResolvedValueOnce({
      items: [
        {
          id: 1,
          runId: 7,
          sopVersion: 1,
          nodeId: "intake",
          type: "prompt_change",
          reason: "补充边界",
          context: "上下文不足",
          sourceEventType: null,
          sourceEventReason: null,
          sourceEventCreatedAt: null,
          createdAt: "2026-12-11T00:00:00Z",
        },
      ],
      counts: { prompt_change: 1 },
    });
    api.exportFeedback.mockResolvedValueOnce('{"items":[{"id":1}]}');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const state = mount("SopFeedbackPanel.vue", {});
    await state.load();
    // The component loads on mount; this test also requests an explicit refresh.
    expect(api.feedback).toHaveBeenCalledTimes(2);
    await state.exportEvidence();
    expect(api.exportFeedback).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith('{"items":[{"id":1}]}');
  });

  it("limits review to the current submission and prevents actions on historical revisions", () => {
    const state = mount("SopRunDetail.vue", { run: run() });
    expect(state.canApprove.value).toBe(true);
    expect(state.canReturn.value).toBe(true);
    state.selectedRevision.value = 1;
    expect(state.canApprove.value).toBe(false);
    expect(state.canReturn.value).toBe(false);
    state.selectStep("research-plan");
    expect(state.canApprove.value).toBe(false);
    expect(state.canReturn.value).toBe(false);
    const paused = mount("SopRunDetail.vue", {
      run: { ...run(), status: "paused" },
    });
    expect(paused.canApprove.value).toBe(false);
    expect(paused.canReturn.value).toBe(false);
  });
  it("shows credential-free Harness continuation guidance without lifecycle controls", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const state = mount("SopRunDetail.vue", { run: run() });
    expect(state.review).toBeTypeOf("function");
    expect(state.submitAction).toBeUndefined();
    expect(state.lifecycle).toBeUndefined();
    expect(state.addMaterial).toBeUndefined();
    await state.copyHarnessInstructions();
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain("runId: 7");
    expect(copied).toContain("本机安全配置");
    expect(copied).not.toMatch(/sop_[A-Za-z0-9_-]{20,}/);
    expect(api.getRun).not.toHaveBeenCalled();
  });

  it("does not offer continuation for a terminal run", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const state = mount("SopRunDetail.vue", {
      run: { ...run(), status: "completed", currentNodeId: null },
    });
    expect(state.canContinue.value).toBe(false);
    await state.copyHarnessInstructions();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reveals a Harness binding once and removes it after local handoff", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    api.harnessBindings.mockResolvedValue({
      bindings: [
        {
          id: 12,
          name: "Local Codex",
          createdAt: "2026-12-10T12:00:00Z",
          expiresAt: "2099-01-09T12:00:00Z",
          revokedAt: null,
          lastUsedAt: null,
        },
      ],
    });
    api.createHarnessBinding.mockResolvedValueOnce({
      id: 13,
      name: "Qoder",
      createdAt: "2026-12-10T12:00:00Z",
      expiresAt: "2099-01-09T12:00:00Z",
      revokedAt: null,
      lastUsedAt: null,
      harnessToken: "sop_harness_one_time_secret",
    });
    const state = mount("SopHarnessBindings.vue", {});
    await state.load();
    expect(state.bindings.value).toHaveLength(1);
    state.name.value = "Qoder";
    await state.create();
    expect(state.oneTimeToken.value).toBe("sop_harness_one_time_secret");
    await state.copyToken();
    expect(writeText).toHaveBeenCalledWith(
      "SUPERPM_SOP_HARNESS_TOKEN=sop_harness_one_time_secret",
    );
    state.dismissToken();
    expect(state.oneTimeToken.value).toBe("");
    expect(JSON.stringify(state.bindings.value)).not.toContain(
      "sop_harness_one_time_secret",
    );
    expect(localStorage.length ?? 0).toBe(0);
  });

  it("validates binding expiry before issuing a credential", async () => {
    api.harnessBindings.mockResolvedValue({ bindings: [] });
    const state = mount("SopHarnessBindings.vue", {});
    state.expiresInDays.value = 0;
    await state.create();
    expect(api.createHarnessBinding).not.toHaveBeenCalled();
    expect(state.error.value).toContain("1 到 365 天");
  });

  it("describes the full read scope and independently refreshes a changed permission", async () => {
    const permissions = {
      execute: true,
      requirementRead: false,
      memorySync: false,
    };
    const binding = {
      id: 12,
      name: "Local",
      createdAt: "2026-12-10T12:00:00Z",
      expiresAt: "2099-01-09T12:00:00Z",
      revokedAt: null,
      lastUsedAt: null,
      permissions,
    };
    api.harnessBindings.mockResolvedValue({ bindings: [binding] });
    api.updateHarnessBindingPermissions.mockResolvedValue({
      ...binding,
      permissions: { ...permissions, requirementRead: true },
    });
    const state = mount("SopHarnessBindings.vue", {}, true);
    await state.load();
    state.openForm(binding);
    await vue.nextTick();
    const text = renderedText(state.host);
    for (const label of ["SOP 执行", "需求读取", "需求记忆同步"])
      expect(text).toContain(label);
    expect(text).toContain("绑定账号当前有权读取的全部个人和项目需求");
    state.newPermissions.value.requirementRead = true;
    expect(api.updateHarnessBindingPermissions).not.toHaveBeenCalled();
    await state.save();
    expect(api.updateHarnessBindingPermissions).toHaveBeenCalledWith(12, {
      execute: true,
      requirementRead: true,
      memorySync: false,
    });
    expect(state.bindings.value[0].permissions.requirementRead).toBe(true);
  });

  it("keeps data privileges separate from presets and discards unsaved changes", async () => {
    const binding = {
      id: 40,
      name: "设计",
      expiresAt: "2099-12-31T00:00:00Z",
      revokedAt: null,
      permissions: { execute: true, requirementRead: true, memorySync: false },
    };
    api.harnessBindings.mockResolvedValue({ bindings: [binding] });
    const state = mount("SopHarnessBindings.vue", {});
    await state.load();
    state.openForm(binding);
    state.usePreset(state.presets[1]);
    expect(state.newPermissions.value).toMatchObject({
      workflowCreate: true,
      workflowEdit: true,
      execute: false,
      requirementRead: true,
      memorySync: false,
    });
    state.dismissToken();
    state.openForm(binding);
    expect(state.selectedPreset.value).toBe("只执行");
    expect(api.updateHarnessBindingPermissions).not.toHaveBeenCalled();
    confirm.mockRejectedValueOnce("cancel");
    await state.revoke();
    expect(api.revokeHarnessBinding).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce("confirm");
    api.revokeHarnessBinding.mockResolvedValueOnce(undefined);
    await state.revoke();
    expect(api.revokeHarnessBinding).toHaveBeenCalledWith(40);
    expect(state.validCount.value).toBe(0);
    state.history.value = true;
    expect(state.visible.value).toHaveLength(1);
  });
  it("only syncs the linked run's active binding and currently accepted nonempty revision", async () => {
    const value = run();
    value.requirement = { id: 42, requirementNo: "REQ-42", name: "目标需求" };
    value.steps[0].status = "approved";
    value.steps[0].acceptedRevision = 2;
    value.steps[0].submissions[1].status = "review";
    api.harnessBindings.mockResolvedValue({
      bindings: [
        {
          id: 12,
          name: "本机绑定",
          createdAt: "2026-12-10T12:00:00Z",
          expiresAt: "2099-01-09T12:00:00Z",
          revokedAt: null,
          lastUsedAt: null,
          permissions: {
            execute: true,
            requirementRead: false,
            memorySync: true,
          },
        },
      ],
    });
    api.previewRequirementSync.mockResolvedValue({
      operationId: "operation-123",
      runId: 7,
      bindingId: 12,
      requirementId: 42,
      nodeId: "intake",
      revision: 2,
      target: value.requirement,
      memoryExists: true,
      expectedVersion: "sha256-version",
      appendBlock: "追加完整结论",
      expiresAt: "2099-12-14T14:00:00Z",
    });
    api.confirmRequirementSync.mockResolvedValue({
      operationId: "operation-123",
      requirementId: 42,
      version: "next-version",
      created: false,
    });
    const state = mount("SopRunDetail.vue", { run: value }, true);
    await state.loadSyncBindings();
    expect(renderedText(state.host)).toContain("REQ-42 · 目标需求");
    expect(renderedText(state.host)).toContain("预览同步已确认结论");
    expect(api.previewRequirementSync).not.toHaveBeenCalled();
    expect(api.confirmRequirementSync).not.toHaveBeenCalled();
    state.openMemorySync();
    state.syncBindingId.value = 12;
    await state.previewMemorySync();
    expect(api.previewRequirementSync).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        bindingId: 12,
        requirementId: 42,
        nodeId: "intake",
        revision: 2,
        content: "new",
      }),
    );
    expect(renderedText(state.host)).toContain("追加完整结论");
    expect(renderedText(state.host)).toContain("sha256-version");
    expect(renderedText(state.host)).toContain("预览有效期至");
    expect(
      renderedNodes(state.host, (node) => node.type === "time")[0].props
        .datetime,
    ).toBe("2099-12-14T14:00:00Z");
    api.confirmRequirementSync.mockRejectedValueOnce(
      new ApiError("网络中断", "CONNECTION_ERROR", 0),
    );
    await state.confirmMemorySync();
    expect(state.syncPreview.value?.operationId).toBe("operation-123");
    expect(state.syncError.value).toContain("重试");
    await Promise.all([state.confirmMemorySync(), state.confirmMemorySync()]);
    expect(api.confirmRequirementSync).toHaveBeenCalledTimes(2);
    for (const call of api.confirmRequirementSync.mock.calls)
      expect(call).toEqual([7, { operationId: "operation-123" }]);
    expect(state.syncPreview.value).toBeNull();
  });

  it("invalidates a stale preview when edited content changes and asks for a new preview after conflict", async () => {
    const value = run();
    value.requirement = { id: 42, requirementNo: "REQ-42", name: "目标需求" };
    value.steps[0].status = "approved";
    value.steps[0].acceptedRevision = 2;
    let resolve!: (preview: unknown) => void;
    api.previewRequirementSync.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    api.confirmRequirementSync.mockRejectedValueOnce(
      new ApiError("版本冲突", "VERSION_CONFLICT", 409),
    );
    api.harnessBindings.mockResolvedValue({
      bindings: [
        {
          id: 12,
          revokedAt: null,
          expiresAt: "2099-01-01T00:00:00Z",
          permissions: { memorySync: true },
        },
      ],
    });
    const state = mount("SopRunDetail.vue", { run: value });
    await state.loadSyncBindings();
    state.openMemorySync();
    state.syncBindingId.value = 12;
    const pending = state.previewMemorySync();
    expect(api.previewRequirementSync).toHaveBeenCalledOnce();
    state.syncContent.value = "用户编辑的结论";
    await vue.nextTick();
    resolve({
      operationId: "stale-operation",
      runId: 7,
      bindingId: 12,
      requirementId: 42,
      nodeId: "intake",
      revision: 2,
      target: value.requirement,
      memoryExists: true,
      expectedVersion: "old-version",
      appendBlock: "过期预览",
      expiresAt: "2099-12-14T14:00:00Z",
    });
    await pending;
    expect(state.syncPreview.value).toBeNull();
    api.previewRequirementSync.mockResolvedValueOnce({
      operationId: "fresh-operation",
      runId: 7,
      bindingId: 12,
      requirementId: 42,
      nodeId: "intake",
      revision: 2,
      target: value.requirement,
      memoryExists: true,
      expectedVersion: "fresh-version",
      appendBlock: "新版本完整预览",
      expiresAt: "2099-12-14T14:05:00Z",
    });
    await state.previewMemorySync();
    await state.confirmMemorySync();
    expect(state.syncPreview.value).toBeNull();
    expect(state.syncError.value).toContain("重新预览");
    expect(state.syncConfirming.value).toBe(false);
  });

  it.each(["node", "account", "revision"])(
    "discards the edited conclusion and preview on a change of %s",
    async (change) => {
      const value = run();
      value.requirement = { id: 42, requirementNo: "REQ-42", name: "目标需求" };
      value.steps[0].status = "approved";
      value.steps[0].acceptedRevision = 2;
      api.harnessBindings.mockResolvedValue({
        bindings: [
          {
            id: 12,
            revokedAt: null,
            expiresAt: "2099-01-01T00:00:00Z",
            permissions: { memorySync: true },
          },
        ],
      });
      api.previewRequirementSync.mockResolvedValueOnce({
        operationId: "discard-preview",
        runId: 7,
        bindingId: 12,
        requirementId: 42,
        nodeId: "intake",
        revision: 2,
        target: value.requirement,
        memoryExists: false,
        expectedVersion: null,
        appendBlock: "旧节点的内容",
        expiresAt: "2099-12-14T14:00:00Z",
      });
      const state = mount("SopRunDetail.vue", { run: value });
      await state.loadSyncBindings();
      state.openMemorySync();
      state.syncBindingId.value = 12;
      state.syncContent.value = "旧节点的内容";
      await state.previewMemorySync();
      expect(state.syncPreview.value?.operationId).toBe("discard-preview");
      if (change === "node") state.selectStep("research-plan");
      if (change === "account") auth.clearAuthUser();
      if (change === "revision") state.selectedRevision.value = 1;
      await vue.nextTick();
      expect(state.syncPreview.value).toBeNull();
      expect(state.syncDialogOpen.value).toBe(false);
      expect(state.syncContent.value).toBe("");
      expect(state.syncBindingId.value).toBeUndefined();
      await state.confirmMemorySync();
      expect(api.confirmRequirementSync).not.toHaveBeenCalled();
    },
  );

  it("offers sync only for the accepted revision, not an older revision or unconfirmed output", async () => {
    const value = run();
    value.requirement = { id: 42, requirementNo: "REQ-42", name: "目标需求" };
    value.steps[0].status = "approved";
    value.steps[0].acceptedRevision = 2;
    const state = mount("SopRunDetail.vue", { run: value });
    expect(state.syncEligible.value).toBe(true);
    state.selectedRevision.value = 1;
    expect(state.syncEligible.value).toBe(false);
    state.selectedRevision.value = 0;
    const returned = structuredClone(value);
    returned.steps[0].acceptedRevision = null;
    state.updateProps({ run: returned });
    await vue.nextTick();
    expect(state.syncEligible.value).toBe(false);
  });

  it("shows only safe linked-run summary fields and navigates by run deep link", async () => {
    api.listRunsForRequirement.mockResolvedValue({
      runs: [
        {
          id: 7,
          requirement: { id: 42, requirementNo: "REQ-42", name: "目标需求" },
          title: "验收运行",
          status: "completed",
          currentNodeId: null,
          sopVersion: 3,
          updatedAt: "2026-12-14T12:00:00Z",
        },
      ],
    });
    const state = mount("SopRequirementRuns.vue", { requirementId: 42 }, true);
    await state.load();
    const text = renderedText(state.host);
    for (const value of [
      "关联 SOP 运行",
      "运行 #7",
      "验收运行",
      "已完成",
      "2026",
    ])
      expect(text).toContain(value);
    expect(text).not.toContain("真实需求");
    const link = renderedNodes(state.host, (node) => node.type === "a")[0];
    expect(link.props.href).toBe("/sop?run=7");
    link.props.onClick({ preventDefault() {} });
    expect(routerPush).toHaveBeenCalledWith("/sop?run=7");
    api.listRunsForRequirement.mockRejectedValueOnce(
      new ApiError("不可见", "NOT_FOUND", 404),
    );
    await state.load();
    expect(state.error.value).toBe("不可见");
    expect(state.runs.value).toEqual([]);
  });
});
