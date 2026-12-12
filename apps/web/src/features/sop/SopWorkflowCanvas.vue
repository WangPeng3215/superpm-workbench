<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import type { SopNode } from "@superpm/shared";
import {
  CANVAS_NODE_WIDTH,
  CANVAS_NODE_HEIGHT,
  clampCanvasPoint,
  connectLinearNodes,
  fitCanvas,
  readCanvasLayout,
  reconcileCanvasPositions,
  saveCanvasLayout,
  zoomCanvasAt,
  type CanvasPoint,
  type CanvasViewport,
} from "./canvas-model";
import "./sop-canvas.css";

const props = defineProps<{
  nodes: SopNode[];
  selectedId?: string;
  workflowId?: string;
  accountId?: number | string;
  disabled?: boolean;
  invalidNodeIds?: string[];
}>();
const emit = defineEmits<{
  select: [id: string, openInspector?: boolean];
  add: [];
  reorder: [ids: string[]];
}>();
const viewportElement = ref<HTMLElement>();
const positions = ref<Record<string, CanvasPoint>>({});
const viewport = ref<CanvasViewport>({ x: 32, y: 32, zoom: 0.9 });
const storageFailed = ref(false);
const connecting = ref<string>();
const pointerWorld = ref<CanvasPoint>();
const spaceHeld = ref(false);
const panning = ref(false);
const draggingId = ref<string>();
const status = ref("");
const helpOpen = ref(false);
const surfaceSize = ref({ width: 800, height: 560 });
const ids = computed(() => props.nodes.map((node) => node.id));
const selectedNode = computed(() =>
  props.nodes.find((node) => node.id === props.selectedId),
);
const firstPosition = computed(() => positions.value[ids.value[0] ?? ""]);
const lastPosition = computed(() => positions.value[ids.value.at(-1) ?? ""]);
const start = computed(() => ({
  x: (firstPosition.value?.x ?? 240) - 200,
  y: (firstPosition.value?.y ?? 180) + 46,
}));
const finish = computed(() => ({
  x: (lastPosition.value?.x ?? 240) + 312,
  y: (lastPosition.value?.y ?? 180) + 46,
}));
const transform = computed(
  () =>
    `translate(${viewport.value.x}px, ${viewport.value.y}px) scale(${viewport.value.zoom})`,
);
const modes: Record<string, string> = {
  ai_auto: "AI 自动执行",
  ai_review: "AI + 人工确认",
  human: "人工执行",
};
const name = (node: SopNode) => node.name || "未命名节点";
const pointStyle = (point?: CanvasPoint) => ({
  transform: `translate(${point?.x ?? 0}px, ${point?.y ?? 0}px)`,
});
const curve = (from: CanvasPoint, to: CanvasPoint) => {
  const bend = Math.max(60, Math.abs(to.x - from.x) * 0.45);
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
};
const paths = computed(() => {
  if (!ids.value.length) return [];
  const result: { id: string; path: string; selected: boolean }[] = [];
  const first = firstPosition.value;
  if (first)
    result.push({
      id: "__start",
      path: curve(
        { x: start.value.x + 128, y: start.value.y + 28 },
        { x: first.x, y: first.y + 74 },
      ),
      selected: props.selectedId === ids.value[0],
    });
  ids.value.forEach((id, index) => {
    const from = positions.value[id];
    const next = ids.value[index + 1];
    const to = next
      ? positions.value[next]
      : { x: finish.value.x, y: finish.value.y - 46 };
    if (from && to)
      result.push({
        id,
        path: curve(
          { x: from.x + CANVAS_NODE_WIDTH, y: from.y + 74 },
          { x: to.x, y: to.y + 74 },
        ),
        selected: props.selectedId === id || props.selectedId === next,
      });
  });
  return result;
});
const previewPath = computed(() => {
  const source = connecting.value && positions.value[connecting.value];
  return source && pointerWorld.value
    ? curve(
        { x: source.x + CANVAS_NODE_WIDTH, y: source.y + 74 },
        pointerWorld.value,
      )
    : "";
});
let mounted = false;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let observer: ResizeObserver | undefined;
let suppressNodeClick = false;
let interaction:
  | {
      type: "pan" | "node";
      pointer: number;
      origin: CanvasPoint;
      initial: CanvasPoint;
      nodeId?: string;
      moved: boolean;
    }
  | undefined;

function persist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = undefined;
  if (!mounted || props.accountId == null || !props.workflowId) return;
  try {
    storageFailed.value = !saveCanvasLayout(
      localStorage,
      props.accountId,
      props.workflowId,
      { positions: positions.value, viewport: viewport.value },
    );
  } catch {
    storageFailed.value = true;
  }
}
function schedulePersist() {
  if (!mounted) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(persist, 160);
}
function loadLayout() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = undefined;
  connecting.value = undefined;
  interaction = undefined;
  storageFailed.value = false;
  let saved = null;
  if (props.accountId != null && props.workflowId) {
    try {
      saved = readCanvasLayout(
        localStorage,
        props.accountId,
        props.workflowId,
        ids.value,
      );
    } catch {
      storageFailed.value = true;
    }
  }
  positions.value = reconcileCanvasPositions(ids.value, saved?.positions);
  viewport.value = saved?.viewport ?? { x: 32, y: 32, zoom: 0.9 };
}
watch(
  () => [props.workflowId, props.accountId] as const,
  () => {
    if (mounted) loadLayout();
  },
);
watch(
  ids,
  (next) => {
    positions.value = reconcileCanvasPositions(next, positions.value);
    if (connecting.value && !next.includes(connecting.value))
      connecting.value = undefined;
  },
  { immediate: true },
);
watch([positions, viewport], schedulePersist, { deep: true });

function localPoint(event: { clientX: number; clientY: number }): CanvasPoint {
  const bounds = viewportElement.value?.getBoundingClientRect();
  return {
    x: event.clientX - (bounds?.left ?? 0),
    y: event.clientY - (bounds?.top ?? 0),
  };
}
function worldPoint(event: { clientX: number; clientY: number }): CanvasPoint {
  const point = localPoint(event);
  return {
    x: (point.x - viewport.value.x) / viewport.value.zoom,
    y: (point.y - viewport.value.y) / viewport.value.zoom,
  };
}
function capture(event: PointerEvent) {
  try {
    viewportElement.value?.setPointerCapture(event.pointerId);
  } catch {
    /* Pointer may have ended. */
  }
}
function beginPan(event: PointerEvent) {
  if (event.button !== 0 && event.button !== 1) return;
  if (
    event.button === 0 &&
    !spaceHeld.value &&
    (event.target as HTMLElement).closest("button, a, input, select, textarea")
  )
    return;
  event.preventDefault();
  viewportElement.value?.focus({ preventScroll: true });
  interaction = {
    type: "pan",
    pointer: event.pointerId,
    origin: { x: event.clientX, y: event.clientY },
    initial: { x: viewport.value.x, y: viewport.value.y },
    moved: false,
  };
  panning.value = true;
  capture(event);
}
function beginNode(event: PointerEvent, node: SopNode) {
  if (event.button === 1 || spaceHeld.value) {
    beginPan(event);
    return;
  }
  if (event.button !== 0) return;
  suppressNodeClick = false;
  emit("select", node.id, false);
  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
  if (props.disabled || connecting.value) return;
  const initial = positions.value[node.id];
  if (!initial) return;
  interaction = {
    type: "node",
    pointer: event.pointerId,
    origin: { x: event.clientX, y: event.clientY },
    initial: { ...initial },
    nodeId: node.id,
    moved: false,
  };
  capture(event);
}
function pointerMove(event: PointerEvent) {
  if (connecting.value) pointerWorld.value = worldPoint(event);
  if (!interaction || interaction.pointer !== event.pointerId) return;
  const delta = {
    x: event.clientX - interaction.origin.x,
    y: event.clientY - interaction.origin.y,
  };
  if (!interaction.moved && Math.hypot(delta.x, delta.y) < 4) return;
  interaction.moved = true;
  if (interaction.type === "pan")
    viewport.value = {
      ...viewport.value,
      x: interaction.initial.x + delta.x,
      y: interaction.initial.y + delta.y,
    };
  else if (interaction.nodeId && !props.disabled) {
    draggingId.value = interaction.nodeId;
    positions.value[interaction.nodeId] = clampCanvasPoint({
      x: interaction.initial.x + delta.x / viewport.value.zoom,
      y: interaction.initial.y + delta.y / viewport.value.zoom,
    });
  }
}
function endPointer(event: PointerEvent) {
  if (!interaction || interaction.pointer !== event.pointerId) return;
  if (interaction.type === "node") {
    suppressNodeClick = interaction.moved;
    if (
      !interaction.moved &&
      event.type !== "pointercancel" &&
      interaction.nodeId
    )
      emit("select", interaction.nodeId);
  }
  interaction = undefined;
  panning.value = false;
  draggingId.value = undefined;
  try {
    viewportElement.value?.releasePointerCapture(event.pointerId);
  } catch {
    /* Already released. */
  }
  persist();
}
function activateNode(id: string, event: MouseEvent) {
  if (!suppressNodeClick || event.detail === 0) emit("select", id);
  suppressNodeClick = false;
}
function wheel(event: WheelEvent) {
  event.preventDefault();
  if (event.ctrlKey || event.metaKey)
    viewport.value = zoomCanvasAt(
      viewport.value,
      viewport.value.zoom * Math.exp(-event.deltaY * 0.005),
      localPoint(event),
    );
  else
    viewport.value = {
      ...viewport.value,
      x: viewport.value.x - event.deltaX,
      y: viewport.value.y - event.deltaY,
    };
}
function zoomBy(factor: number) {
  viewport.value = zoomCanvasAt(viewport.value, viewport.value.zoom * factor, {
    x: surfaceSize.value.width / 2,
    y: surfaceSize.value.height / 2,
  });
  status.value = `画布缩放为 ${Math.round(viewport.value.zoom * 100)}%`;
}
function fit() {
  viewport.value = fitCanvas(
    positions.value,
    surfaceSize.value.width,
    surfaceSize.value.height,
  );
  status.value = "已显示全部节点";
}
function autoLayout() {
  if (props.disabled) return;
  positions.value = reconcileCanvasPositions(ids.value);
  fit();
  status.value = "已按执行顺序排列节点，执行顺序未改变";
}
function panBy(x: number, y: number) {
  viewport.value = {
    ...viewport.value,
    x: viewport.value.x + x,
    y: viewport.value.y + y,
  };
}
function nudgeSelected(x: number, y: number) {
  if (!props.selectedId || props.disabled) return;
  const point = positions.value[props.selectedId];
  if (point)
    positions.value[props.selectedId] = clampCanvasPoint({
      x: point.x + x,
      y: point.y + y,
    });
}
function connectFrom(node: SopNode) {
  connecting.value = connecting.value === node.id ? undefined : node.id;
  const point = positions.value[node.id];
  pointerWorld.value = point
    ? { x: point.x + 320, y: point.y + 74 }
    : undefined;
  status.value = connecting.value
    ? `请选择目标节点的输入，将“${name(node)}”移到目标之前；按 Escape 取消`
    : "已取消连线";
}
function connectTo(node: SopNode) {
  if (!connecting.value || props.disabled) return;
  const source = connecting.value;
  const next = connectLinearNodes(ids.value, source, node.id);
  connecting.value = undefined;
  if (next.join("\0") === ids.value.join("\0")) {
    status.value = "执行顺序未改变";
    return;
  }
  emit("reorder", next);
  status.value = "已更新连线与执行顺序，请保存草稿";
}
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    connecting.value = undefined;
    spaceHeld.value = false;
    helpOpen.value = false;
    status.value = "已取消画布操作";
    return;
  }
  const target = event.target as HTMLElement;
  if (target.matches("input, textarea, select")) return;
  if (event.code === "Space" && target === viewportElement.value) {
    event.preventDefault();
    spaceHeld.value = true;
  }
  const directions: Record<string, CanvasPoint> = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
  };
  const direction = directions[event.key];
  if (direction) {
    if (
      target.closest(".sop-canvas-node-select") &&
      props.selectedId &&
      !props.disabled
    ) {
      event.preventDefault();
      const current = positions.value[props.selectedId];
      if (current)
        positions.value[props.selectedId] = clampCanvasPoint({
          x: current.x + direction.x * (event.shiftKey ? 48 : 16),
          y: current.y + direction.y * (event.shiftKey ? 48 : 16),
        });
    } else if (target === viewportElement.value) {
      event.preventDefault();
      panBy(-direction.x * 64, -direction.y * 64);
    }
  }
  if (
    target === viewportElement.value &&
    ["+", "=", "-", "0"].includes(event.key)
  ) {
    event.preventDefault();
    if (event.key === "0") fit();
    else zoomBy(event.key === "-" ? 1 / 1.2 : 1.2);
  }
}
function keyup(event: KeyboardEvent) {
  if (event.code === "Space") spaceHeld.value = false;
}
function resetSpace() {
  spaceHeld.value = false;
}
function focusSelected() {
  const point = props.selectedId && positions.value[props.selectedId];
  if (!point) return;
  viewport.value = {
    x: surfaceSize.value.width / 2 - (point.x + 120) * viewport.value.zoom,
    y: surfaceSize.value.height / 2 - (point.y + 74) * viewport.value.zoom,
    zoom: viewport.value.zoom,
  };
}
watch(
  () => props.selectedId,
  async () => {
    if (!mounted || interaction) return;
    await nextTick();
    const point = props.selectedId && positions.value[props.selectedId];
    if (!point) return;
    const { x, y, zoom } = viewport.value;
    if (
      point.x * zoom + x < 0 ||
      (point.x + CANVAS_NODE_WIDTH) * zoom + x > surfaceSize.value.width ||
      point.y * zoom + y < 0 ||
      (point.y + CANVAS_NODE_HEIGHT) * zoom + y > surfaceSize.value.height - 70
    )
      focusSelected();
  },
);
onMounted(() => {
  mounted = true;
  loadLayout();
  const resize = () => {
    const bounds = viewportElement.value?.getBoundingClientRect();
    if (bounds)
      surfaceSize.value = { width: bounds.width, height: bounds.height };
  };
  resize();
  observer = new ResizeObserver(resize);
  if (viewportElement.value) observer.observe(viewportElement.value);
  window.addEventListener("keyup", keyup);
  window.addEventListener("blur", resetSpace);
});
onBeforeUnmount(() => {
  persist();
  mounted = false;
  observer?.disconnect();
  window.removeEventListener("keyup", keyup);
  window.removeEventListener("blur", resetSpace);
});
</script>

<template>
  <section class="sop-workflow-canvas" aria-label="工作流编排画布">
    <div
      ref="viewportElement"
      class="sop-canvas-viewport"
      :class="{
        'is-panning': panning || spaceHeld,
        'is-connecting': connecting,
      }"
      tabindex="0"
      aria-label="画布操作区，方向键平移，加减号缩放，0 显示全部"
      :data-zoom="viewport.zoom"
      :style="{
        backgroundSize: `${22 * viewport.zoom}px ${22 * viewport.zoom}px`,
        backgroundPosition: `${viewport.x}px ${viewport.y}px`,
      }"
      @pointerdown="beginPan"
      @pointermove="pointerMove"
      @pointerup="endPointer"
      @pointercancel="endPointer"
      @wheel="wheel"
      @keydown="keydown"
      @keyup="keyup"
      @contextmenu.prevent
    >
      <div class="sop-canvas-world" :style="{ transform }">
        <svg v-if="nodes.length" class="sop-canvas-edges" aria-hidden="true">
          <path
            v-for="edge in paths"
            :key="edge.id"
            :d="edge.path"
            :class="{ 'is-selected': edge.selected }"
          />
          <path v-if="previewPath" :d="previewPath" class="is-preview" />
        </svg>
        <div
          v-if="nodes.length"
          class="sop-canvas-terminal is-start"
          :style="pointStyle(start)"
        >
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="m7 4 8 6-8 6V4Z" fill="currentColor" /></svg
          ><span>开始</span>
        </div>
        <article
          v-for="(item, index) in nodes"
          :key="item.id"
          class="sop-canvas-node"
          :data-node-id="item.id"
          :class="{
            'is-selected': selectedId === item.id,
            'is-dragging': draggingId === item.id,
            'is-invalid': invalidNodeIds?.includes(item.id),
            'is-source': connecting === item.id,
          }"
          :style="pointStyle(positions[item.id])"
        >
          <button
            type="button"
            class="sop-canvas-port is-input"
            :class="{ 'is-target': connecting && connecting !== item.id }"
            :aria-label="`连接到 ${name(item)} 的输入`"
            :disabled="disabled || !connecting || connecting === item.id"
            @pointerdown.stop
            @click.stop="connectTo(item)"
          >
            <span />
          </button>
          <button
            type="button"
            class="sop-canvas-node-select"
            :aria-label="`配置节点 ${index + 1} ${name(item)}`"
            :aria-pressed="selectedId === item.id"
            @focus="emit('select', item.id, false)"
            @pointerdown.stop="beginNode($event, item)"
            @click="activateNode(item.id, $event)"
          >
            <span class="sop-canvas-node-top">
              <span
                class="sop-canvas-node-icon"
                :class="{ 'is-human': item.executionMode === 'human' }"
              >
                <svg
                  v-if="item.executionMode === 'human'"
                  viewBox="0 0 20 20"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    cx="10"
                    cy="6.5"
                    r="3"
                    stroke="currentColor"
                    stroke-width="1.5"
                  />
                  <path
                    d="M4.5 17v-2a5.5 5.5 0 0 1 11 0v2"
                    stroke="currentColor"
                    stroke-width="1.5"
                  />
                </svg>
                <svg v-else viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <rect
                    x="4"
                    y="4.5"
                    width="12"
                    height="12"
                    rx="3"
                    stroke="currentColor"
                    stroke-width="1.5"
                  />
                  <path
                    d="M10 2v2.5M7 9h.01M13 9h.01M7.5 13h5"
                    stroke="currentColor"
                    stroke-width="1.8"
                    stroke-linecap="round"
                  />
                </svg>
              </span>
              <strong :title="name(item)">{{ name(item) }}</strong>
              <span class="sop-canvas-node-index">{{
                String(index + 1).padStart(2, "0")
              }}</span>
            </span>
            <span
              class="sop-canvas-node-goal"
              :title="item.goal || '点击配置节点目标与执行要求'"
              >{{ item.goal || "点击配置节点目标与执行要求" }}</span
            >
            <span class="sop-canvas-node-meta"
              ><span>{{ modes[item.executionMode] }}</span
              ><span>{{
                item.skillIds.length
                  ? `${item.skillIds.length} 个 Skill`
                  : "未绑定 Skill"
              }}</span></span
            >
          </button>
          <span
            v-if="invalidNodeIds?.includes(item.id)"
            class="sop-canvas-validation"
            title="配置待完善"
            aria-label="配置待完善"
            >!</span
          >
          <button
            type="button"
            class="sop-canvas-port is-output"
            :class="{ 'is-active': connecting === item.id }"
            :aria-label="`连接 ${name(item)} 的输出`"
            :aria-pressed="connecting === item.id"
            :disabled="disabled"
            @pointerdown.stop
            @click.stop="connectFrom(item)"
          >
            <span />
          </button>
        </article>
        <div
          v-if="nodes.length"
          class="sop-canvas-terminal is-finish"
          :style="pointStyle(finish)"
        >
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <rect
              x="5"
              y="5"
              width="10"
              height="10"
              rx="2"
              fill="currentColor"
            /></svg
          ><span>结束</span>
        </div>
      </div>
      <div v-if="!nodes.length" class="sop-canvas-empty" @pointerdown.stop>
        <span class="sop-canvas-empty-icon" aria-hidden="true"
          ><svg viewBox="0 0 32 32" fill="none">
            <rect x="3" y="3" width="10" height="10" rx="3" />
            <rect x="19" y="19" width="10" height="10" rx="3" />
            <path d="M13 8h7a4 4 0 0 1 4 4v7" /></svg
        ></span>
        <strong>从一个节点开始</strong>
        <p>把执行步骤放到画布，连接成你的工作流。</p>
        <button
          type="button"
          class="sop-canvas-primary"
          :disabled="disabled"
          @click="emit('add')"
        >
          添加第一个节点
        </button>
      </div>
    </div>
    <div v-if="connecting" class="sop-canvas-connect-banner" role="status">
      <span>选择目标节点左侧输入，调整执行顺序</span
      ><button
        type="button"
        @click="
          connecting = undefined;
          status = '已取消连线';
        "
      >
        取消
      </button>
    </div>
    <div v-if="storageFailed" class="sop-canvas-storage-warning" role="status">
      画布位置暂未保存在本机；工作流内容仍可正常保存。
    </div>
    <div class="sop-canvas-caption" aria-hidden="true">
      <span class="sop-canvas-caption-dot" />{{ nodes.length }}
      个节点<span>·</span>线性工作流
    </div>
    <div class="sop-canvas-controls" aria-label="画布工具" @pointerdown.stop>
      <button
        type="button"
        aria-label="缩小画布"
        title="缩小画布"
        @click="zoomBy(1 / 1.2)"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12" /></svg>
      </button>
      <button
        type="button"
        class="sop-canvas-zoom"
        aria-label="重置为百分之百缩放"
        title="重置缩放"
        @click="
          viewport = zoomCanvasAt(viewport, 1, {
            x: surfaceSize.width / 2,
            y: surfaceSize.height / 2,
          })
        "
      >
        {{ Math.round(viewport.zoom * 100) }}%
      </button>
      <button
        type="button"
        aria-label="放大画布"
        title="放大画布"
        @click="zoomBy(1.2)"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M4 10h12M10 4v12" />
        </svg>
      </button>
      <span class="sop-canvas-control-separator" />
      <button
        type="button"
        aria-label="适应画布"
        title="显示全部节点"
        @click="fit"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4" />
        </svg>
      </button>
      <button
        type="button"
        aria-label="自动排列节点"
        title="按执行顺序自动排列"
        :disabled="disabled || !nodes.length"
        @click="autoLayout"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <rect x="2.5" y="6" width="5" height="8" rx="1.5" />
          <rect x="12.5" y="6" width="5" height="8" rx="1.5" />
          <path d="M8 10h4" />
        </svg>
      </button>
      <button
        type="button"
        aria-label="画布操作说明"
        title="操作说明"
        :aria-expanded="helpOpen"
        @click="helpOpen = !helpOpen"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" />
          <path d="M8 7a2.1 2.1 0 0 1 4 1c0 1.5-2 1.5-2 3M10 14h.01" />
        </svg>
      </button>
    </div>
    <aside v-if="helpOpen" class="sop-canvas-help" aria-label="画布操作说明">
      <strong>画布操作</strong>
      <p>拖动空白处平移 · 拖动节点调整位置</p>
      <p>Ctrl + 滚轮缩放 · 点击输出再点击输入连接</p>
      <p>Tab 选中节点后，方向键移动节点位置。右侧上移、下移可调整执行顺序。</p>
      <div class="sop-canvas-pan-tools" aria-label="平移画布">
        <button type="button" aria-label="向左平移画布" @click="panBy(80, 0)">
          ←</button
        ><button type="button" aria-label="向上平移画布" @click="panBy(0, 80)">
          ↑</button
        ><button type="button" aria-label="向下平移画布" @click="panBy(0, -80)">
          ↓</button
        ><button type="button" aria-label="向右平移画布" @click="panBy(-80, 0)">
          →</button
        ><button type="button" :disabled="!selectedNode" @click="focusSelected">
          定位选中节点
        </button>
      </div>
      <template v-if="selectedNode">
        <p class="sop-canvas-help-node-label">移动选中节点（仅位置）</p>
        <div class="sop-canvas-pan-tools" aria-label="移动选中节点">
          <button
            type="button"
            aria-label="向左移动节点"
            :disabled="disabled"
            @click="nudgeSelected(-32, 0)"
          >
            ←
          </button>
          <button
            type="button"
            aria-label="向上移动节点"
            :disabled="disabled"
            @click="nudgeSelected(0, -32)"
          >
            ↑
          </button>
          <button
            type="button"
            aria-label="向下移动节点"
            :disabled="disabled"
            @click="nudgeSelected(0, 32)"
          >
            ↓
          </button>
          <button
            type="button"
            aria-label="向右移动节点"
            :disabled="disabled"
            @click="nudgeSelected(32, 0)"
          >
            →
          </button>
        </div>
      </template>
    </aside>
    <span class="sop-canvas-sr-status" role="status" aria-live="polite">{{
      status
    }}</span>
  </section>
</template>
