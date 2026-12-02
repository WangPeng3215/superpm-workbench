import { readFileSync } from "node:fs";
import { compileScript, parse } from "@vue/compiler-sfc";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import * as vue from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as shared from "@superpm/shared";
import type {
  OptimizationPoint,
  OptimizationPointStatus,
} from "@superpm/shared";
import * as format from "../src/features/optimization-points/format";

const renderer = vue.createRenderer<any, any>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  insert: () => {},
  remove: () => {},
  setText: () => {},
  setElementText: () => {},
  parentNode: () => null,
  nextSibling: () => null,
  patchProp: () => {},
});
const disposers: Array<() => void> = [];
const requirement = {
  id: 31,
  requirementNo: "REQ-0031",
  name: "批量操作优化",
  exists: true,
};
const point: OptimizationPoint = {
  id: 17,
  name: "批量操作入口",
  module: "需求管理",
  description: "逐行操作繁琐",
  descriptionHtml: "<p>逐行操作繁琐</p>",
  summary: "逐行操作繁琐",
  remark: "",
  status: "pending",
  requirement: null,
  createdAt: "2026-12-02T01:00:00.000Z",
  updatedAt: "2026-12-02T01:00:00.000Z",
};

function mountSource(file: string, props: Record<string, unknown> = {}) {
  const { descriptor } = parse(
    readFileSync(new URL("../src/" + file, import.meta.url), "utf8"),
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
    if (name === "@superpm/shared") return shared;
    if (name === "vue-router")
      return {
        useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
        useRoute: () => ({
          params: { id: String(point.id) },
          path: `/optimization-points/${point.id}`,
          query: {},
        }),
        onBeforeRouteLeave: vi.fn(),
        onBeforeRouteUpdate: vi.fn(),
      };
    if (name === "element-plus") return { ElMessage: {}, ElMessageBox: {} };
    if (name.endsWith("/api/optimization-points"))
      return {
        optimizationPointApi: {
          list: async () => [],
          get: async () => ({ ...point }),
        },
      };
    if (name.endsWith("/api/client"))
      return { errorMessage: (error: Error) => error.message };
    if (name.endsWith("/stores/tabs"))
      return { setTabLabel: vi.fn(), removeTab: vi.fn() };
    if (name.endsWith("/components/decorativeIcon"))
      return { decorative: () => ({}) };
    if (name.endsWith("/format")) return format;
    return {};
  };
  new Function("require", "module", "exports", code)(
    require,
    module,
    module.exports,
  );
  const component = module.exports.default;
  const setup = component.setup;
  let state: any;
  component.setup = (values: any, context: any) => {
    state = setup(values, context);
    return state;
  };
  component.render = () => null;
  const values = vue.shallowRef(props);
  const root = {};
  renderer.render(
    vue.h({ render: () => vue.h(component, values.value) }),
    root,
  );
  disposers.push(() => renderer.render(null, root));
  return {
    state,
    setProps: async (next: Record<string, unknown>) => {
      values.value = { ...values.value, ...next };
      await vue.nextTick();
    },
  };
}

afterEach(() => disposers.splice(0).forEach((dispose) => dispose()));

describe("优化点五种状态", () => {
  it("用一致的顺序和配色展示五种状态", () => {
    expect(shared.editableOptimizationPointStatuses).toEqual(
      shared.optimizationPointStatuses,
    );
    expect(
      shared.optimizationPointStatuses.map((status) => [
        shared.optimizationPointStatusLabels[status],
        format.optimizationStatusTone[status],
      ]),
    ).toEqual([
      ["待评估", "tone-slate"],
      ["不采纳", "tone-red"],
      ["处理中", "tone-blue"],
      ["已完成", "tone-green"],
      ["暂缓", "tone-amber"],
    ]);
  });

  for (const status of [
    "pending",
    "rejected",
    "in_progress",
    "completed",
    "postponed",
  ] as OptimizationPointStatus[]) {
    it(`关联正式需求后仍可保存 ${status} 状态`, () => {
      const { state } = mountSource(
        "features/optimization-points/OptimizationPointForm.vue",
        { point: { ...point, requirement }, showStatus: true },
      );
      state.status.value = status;
      expect(state.validate()).toMatchObject({ status });
      expect(state.isDirty()).toBe(status !== point.status);
    });

    it(`${status} 的列表转换入口只取决于有效需求关联`, () => {
      const { state } = mountSource("pages/OptimizationPointsPage.vue");
      expect(state.canConvert({ ...point, status, requirement })).toBe(false);
      expect(
        state.canConvert({
          ...point,
          status,
          requirement: { ...requirement, exists: false },
        }),
      ).toBe(true);
      expect(state.canConvert({ ...point, status, requirement: null })).toBe(
        true,
      );
    });

    it(`${status} 的详情转换入口只取决于有效需求关联`, async () => {
      const { state } = mountSource("pages/OptimizationPointDetailPage.vue");
      await vue.nextTick();
      state.point.value = { ...point, status, requirement };
      expect(state.convertBlocked.value).toBe(true);
      expect(state.linkedRequirement.value).toEqual(requirement);
      state.point.value = {
        ...point,
        status,
        requirement: { ...requirement, exists: false },
      };
      expect(state.convertBlocked.value).toBe(false);
      expect(state.linkedRequirement.value).toBeNull();
      state.point.value = { ...point, status, requirement: null };
      expect(state.convertBlocked.value).toBe(false);
    });
  }
});

describe("转换弹窗名称预填", () => {
  const file = "features/optimization-points/ConvertToRequirementDialog.vue";

  it("列表入口首次挂载即打开时预填名称", () => {
    const { state } = mountSource(file, { modelValue: true, point });
    expect(state.name.value).toBe(point.name);
  });

  it("打开后优化点才加载完成时预填名称", async () => {
    const { state, setProps } = mountSource(file, {
      modelValue: true,
      point: null,
    });
    await setProps({ point });
    expect(state.name.value).toBe(point.name);
  });

  it("保留同一优化点的名称草稿，重新打开或切换优化点时重新预填", async () => {
    const { state, setProps } = mountSource(file, {
      modelValue: false,
      point,
    });
    await setProps({ modelValue: true });
    state.name.value = "弹窗里确认的新名称";
    await setProps({ point: { ...point, name: "后台刷新的名称" } });
    expect(state.name.value).toBe("弹窗里确认的新名称");

    await setProps({ modelValue: false });
    await setProps({ modelValue: true });
    expect(state.name.value).toBe("后台刷新的名称");

    await setProps({
      point: { ...point, id: point.id + 1, name: "另一个优化点" },
    });
    expect(state.name.value).toBe("另一个优化点");
  });
});
