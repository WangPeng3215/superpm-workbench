<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from "vue";
import {
  ApiOutlined,
  CheckCircleOutlined,
  DisconnectOutlined,
  FullscreenOutlined,
  HistoryOutlined,
  ReloadOutlined,
  MinusOutlined,
  PartitionOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  RobotOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons-vue";
import {
  sopGraph,
  type SopNode,
  type SopRun,
  sopStepStatusLabels,
} from "@superpm/shared";
import {
  CANVAS_NODE_WIDTH,
  CANVAS_NODE_HEIGHT,
  clampCanvasPoint,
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
  run?: SopRun;
  selectedId?: string;
  workflowId?: string;
  accountId?: number | string;
  disabled?: boolean;
  focused?: boolean;
  inspecting?: boolean;
  invalidNodeIds?: string[];
}>();
const emit = defineEmits<{
  select: [id: string, openInspector?: boolean];
  add: [];
  clear: [];
  "exit-focus": [];
  "toggle-focus": [];
  check: [];
  records: [];
  refresh: [];
  "insert-after": [id: string];
  duplicate: [id: string];
  remove: [id: string];
  connect: [from: string, to: string];
  disconnect: [from: string, to: string];
}>();
const edgeMarkerId = `sop-canvas-arrow-${useId()}`;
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
const surfaceSize = ref({ width: 800, height: 560 });
const steps = computed(
  () => new Map(props.run?.steps.map((step) => [step.nodeId, step])),
);
function stepLabel(id: string) {
  const step = steps.value.get(id);
  return step?.branchExcluded
    ? "未命中"
    : sopStepStatusLabels[step?.status ?? "pending"];
}
const ids = computed(() => props.nodes.map((node) => node.id));
const graph = computed(() => sopGraph(props.nodes));
const root = computed(() =>
  graph.value.roots.length === 1 ? graph.value.roots[0] : undefined,
);
const firstPosition = computed(
  () => root.value && positions.value[root.value.id],
);
function arrangedPositions() {
  const { order, incoming } = graph.value;
  const depth = new Map<string, number>();
  const columns: SopNode[][] = [];
  for (const n of order) {
    const level = (incoming.get(n.id) ?? []).reduce(
      (max, id) => Math.max(max, (depth.get(id) ?? 0) + 1),
      0,
    );
    depth.set(n.id, level);
    (columns[level] ??= []).push(n);
  }
  const points: Record<string, CanvasPoint> = Object.create(null);
  columns.forEach((col, i) =>
    col.forEach((n, j) => {
      points[n.id] = clampCanvasPoint({
        x: 240 + 328 * i,
        y: 180 + 224 * (j - (col.length - 1) / 2),
      });
    }),
  );
  return reconcileCanvasPositions(ids.value, points);
}
const start = computed(() => ({
  x: (firstPosition.value?.x ?? 240) - 200,
  y: (firstPosition.value?.y ?? 180) + 46,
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
const paths = computed(() =>
  props.nodes.flatMap((n) => {
    const from = positions.value[n.id];
    if (!from) return [];
    return (graph.value.outgoing.get(n.id) ?? []).flatMap((target) => {
      const to = positions.value[target];
      if (!to) return [];
      const x = from.x + CANVAS_NODE_WIDTH;
      const y = from.y + 74;
      const backwards =
        to.x <= x ||
        (to.x - x > CANVAS_NODE_WIDTH &&
          Math.abs(from.y - to.y) < CANVAS_NODE_HEIGHT);
      const midY = backwards
        ? Math.min(from.y, to.y) - 60
        : (from.y + to.y) / 2 + 74;
      const midX = (x + to.x) / 2;
      return [
        {
          id: JSON.stringify([n.id, target]),
          from: n.id,
          to: target,
          path: backwards
            ? `M ${x} ${y} C ${x + 80} ${y}, ${x + 80} ${midY}, ${midX} ${midY} S ${to.x - 80} ${to.y + 74}, ${to.x} ${to.y + 74}`
            : curve({ x, y }, { x: to.x, y: to.y + 74 }),
          selected: props.selectedId === n.id || props.selectedId === target,
          label: n.branch
            ? target === n.branch.otherwiseId
              ? "否则"
              : "成立"
            : "",
          x: midX,
          y: midY,
        },
      ];
    });
  }),
);
const selectedEdge = ref<{ from: string; to: string; x: number; y: number }>();
const dropTarget = ref<string>();
let wire: { pointer: number; x: number; y: number } | undefined;
function targetAt(event: PointerEvent) {
  const card = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>("[data-node-id]");
  return card && viewportElement.value?.contains(card)
    ? card.dataset.nodeId
    : undefined;
}
function beginWire(event: PointerEvent, node: SopNode) {
  if (props.disabled || event.button !== 0) return;
  selectedEdge.value = undefined;
  connecting.value = node.id;
  pointerWorld.value = worldPoint(event);
  wire = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
  capture(event);
}
function cancelWire() {
  connecting.value = undefined;
  dropTarget.value = undefined;
  wire = undefined;
}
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
  cancelWire();
  selectedEdge.value = undefined;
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
  positions.value = saved
    ? reconcileCanvasPositions(ids.value, saved.positions)
    : arrangedPositions();
  viewport.value = saved?.viewport ?? { x: 32, y: 32, zoom: 0.9 };
  if (
    !saved &&
    props.nodes.length &&
    surfaceSize.value.width > 0 &&
    surfaceSize.value.width < 650
  ) {
    focusNode(props.nodes[0]!.id);
  }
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
  selectedEdge.value = undefined;
  if (![0, 1, 2].includes(event.button)) return;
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
  if (event.button === 1 || event.button === 2 || spaceHeld.value) {
    beginPan(event);
    return;
  }
  if (event.button !== 0) return;
  suppressNodeClick = false;
  emit("select", node.id, false);
  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
  selectedEdge.value = undefined;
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
  if (connecting.value) {
    pointerWorld.value = worldPoint(event);
    dropTarget.value = targetAt(event);
  }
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
  if (wire?.pointer === event.pointerId) {
    const moved =
      Math.hypot(event.clientX - wire.x, event.clientY - wire.y) > 4;
    wire = undefined;
    if (event.type !== "pointerup") {
      cancelWire();
      return;
    }
    if (moved) {
      const target = targetAt(event);
      if (target && connecting.value && !props.disabled)
        emit("connect", connecting.value, target);
      cancelWire();
    }
    return;
  }
  if (!interaction || interaction.pointer !== event.pointerId) return;
  if (
    interaction.type === "pan" &&
    !interaction.moved &&
    event.type === "pointerup" &&
    event.button === 0 &&
    !spaceHeld.value
  ) {
    cancelWire();
    emit("clear");
  }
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
  if (!event.deltaY) {
    panBy(-event.deltaX, 0);
    return;
  }
  const unit =
    event.deltaMode === 1
      ? 16
      : event.deltaMode === 2
        ? surfaceSize.value.height
        : 1;
  const step = Math.max(-0.4, Math.min(0.4, event.deltaY * unit * 0.0016));
  viewport.value = zoomCanvasAt(
    viewport.value,
    viewport.value.zoom * Math.exp(-step),
    localPoint(event),
  );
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
  positions.value = arrangedPositions();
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
function connectTo(node: SopNode) {
  if (connecting.value && !props.disabled)
    emit("connect", connecting.value, node.id);
  cancelWire();
}
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    if (!connecting.value) emit("exit-focus");
    cancelWire();
    selectedEdge.value = undefined;
    spaceHeld.value = false;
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
  cancelWire();
  spaceHeld.value = false;
}
function measureSurface() {
  const bounds = viewportElement.value?.getBoundingClientRect();
  if (bounds)
    surfaceSize.value = { width: bounds.width, height: bounds.height };
}
function focusNode(id: string, bottomInset = 0) {
  const point = positions.value[id];
  if (!point) return;
  measureSurface();
  const availableHeight = Math.max(64, surfaceSize.value.height - bottomInset);
  const zoom = Math.min(
    viewport.value.zoom,
    1,
    Math.max(0.2, (surfaceSize.value.width - 48) / CANVAS_NODE_WIDTH),
    Math.max(0.2, (availableHeight - 32) / CANVAS_NODE_HEIGHT),
  );
  viewport.value = {
    x: surfaceSize.value.width / 2 - (point.x + CANVAS_NODE_WIDTH / 2) * zoom,
    y: availableHeight / 2 - (point.y + CANVAS_NODE_HEIGHT / 2) * zoom,
    zoom,
  };
}
defineExpose({ focusNode });
function focusSelected() {
  if (props.selectedId) focusNode(props.selectedId, props.run ? 60 : 0);
}
watch([() => props.selectedId, () => props.inspecting], async () => {
  if (!mounted || interaction) return;
  await nextTick();
  measureSurface();
  const point = props.selectedId && positions.value[props.selectedId];
  if (!point) return;
  const { x, y, zoom } = viewport.value;
  if (
    point.x * zoom + x < 0 ||
    (point.x + CANVAS_NODE_WIDTH + (props.inspecting ? 18 : 0)) * zoom + x >
      surfaceSize.value.width ||
    point.y * zoom + y < 0 ||
    (point.y + CANVAS_NODE_HEIGHT) * zoom + y > surfaceSize.value.height - 70
  )
    focusSelected();
});
onMounted(() => {
  mounted = true;
  measureSurface();
  loadLayout();
  if (props.run) focusSelected();
  observer = new ResizeObserver(() => {
    measureSurface();
    if (
      props.run &&
      surfaceSize.value.width > 0 &&
      surfaceSize.value.height > 0
    )
      focusSelected();
  });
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
      aria-label="画布操作区，滚轮缩放，右键拖动平移，方向键平移，加减号缩放，0 显示全部"
      :data-zoom="viewport.zoom"
      :style="{
        backgroundSize: `${22 * viewport.zoom}px ${22 * viewport.zoom}px`,
        backgroundPosition: `${viewport.x}px ${viewport.y}px`,
      }"
      @pointerdown="beginPan"
      @pointermove="pointerMove"
      @pointerup="endPointer"
      @pointercancel="endPointer"
      @lostpointercapture="wire && cancelWire()"
      @wheel="wheel"
      @keydown="keydown"
      @keyup="keyup"
      @contextmenu.prevent
    >
      <div class="sop-canvas-world" :style="{ transform }">
        <svg v-if="nodes.length" class="sop-canvas-edges" aria-hidden="true">
          <defs>
            <marker
              :id="edgeMarkerId"
              viewBox="0 0 10 10"
              refX="14"
              refY="5"
              markerWidth="12"
              markerHeight="12"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path class="sop-canvas-arrow" d="M 1 1 L 9 5 L 1 9 Z" />
            </marker>
          </defs>
          <path
            v-if="firstPosition"
            :d="
              curve(
                { x: start.x + 128, y: start.y + 28 },
                { x: firstPosition.x, y: firstPosition.y + 74 },
              )
            "
            :marker-end="`url(#${edgeMarkerId})`"
          />
          <path
            v-for="edge in paths"
            :key="'hit-' + edge.id"
            class="sop-wire-hit"
            :data-from="edge.from"
            :data-to="edge.to"
            :d="edge.path"
            @pointerdown.stop="
              !disabled &&
              !connecting &&
              $event.button === 0 &&
              (selectedEdge = {
                from: edge.from,
                to: edge.to,
                ...worldPoint($event),
              })
            "
          />
          <path
            v-for="edge in paths"
            :key="edge.id"
            :d="edge.path"
            :class="{ 'is-selected': edge.selected }"
            :marker-end="`url(#${edgeMarkerId})`"
          />
          <path
            v-if="previewPath"
            :d="previewPath"
            class="is-preview"
            :marker-end="`url(#${edgeMarkerId})`"
          />
          <g
            v-for="edge in paths.filter((e) => e.label)"
            :key="'branch-' + edge.id"
            class="sop-branch-edge"
            :transform="'translate(' + edge.x + ',' + edge.y + ')'"
          >
            <rect x="-21" y="-12" width="42" height="24" rx="8" />
            <text text-anchor="middle" y="4">{{ edge.label }}</text>
          </g>
        </svg>
        <div
          v-if="firstPosition"
          class="sop-canvas-terminal is-start"
          :style="pointStyle(start)"
        >
          <PlayCircleOutlined aria-hidden="true" /><span>开始</span>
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
            'is-running': run?.currentNodeId === item.id,
            'is-complete': steps.get(item.id)?.status === 'approved',
            'is-excluded': steps.get(item.id)?.branchExcluded,
            'is-drop-target':
              connecting && dropTarget === item.id && connecting !== item.id,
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
            :aria-label="
              run
                ? `查看节点 ${name(item)} ${stepLabel(item.id)}`
                : `配置节点 ${index + 1} ${name(item)}`
            "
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
                <UserOutlined
                  v-if="item.executionMode === 'human'"
                  aria-hidden="true"
                />
                <RobotOutlined v-else aria-hidden="true" />
              </span>
              <strong :title="name(item)">{{ name(item) }}</strong>
              <span class="sop-canvas-node-index">{{
                String(index + 1).padStart(2, "0")
              }}</span>
            </span>
            <span
              class="sop-canvas-node-goal"
              :title="item.goal || '点击配置节点目标与执行要求'"
              ><b v-if="item.branch" class="sop-branch-badge"
                >条件分支 ·
                {{ item.branch.source === "brief" ? "任务描述" : "产物"
                }}{{
                  { equals: "等于", contains: "包含", excludes: "不包含" }[
                    item.branch.operator
                  ]
                }}「{{ item.branch.value || "待填写" }}」</b
              >{{ item.goal || "点击配置节点目标与执行要求" }}</span
            >
            <span class="sop-canvas-node-meta" v-if="run"
              ><strong
                >{{ run.currentNodeId === item.id ? "当前 · " : ""
                }}{{ stepLabel(item.id) }}</strong
              ><span v-if="steps.get(item.id)?.revision"
                >产物 r{{ steps.get(item.id)?.revision }}</span
              ></span
            >
            <span class="sop-canvas-node-meta" v-else>
              <span>
                <UserOutlined
                  v-if="item.executionMode === 'human'"
                  aria-hidden="true"
                />
                <TeamOutlined
                  v-else-if="item.executionMode === 'ai_review'"
                  aria-hidden="true"
                />
                <RobotOutlined v-else aria-hidden="true" />
                {{ modes[item.executionMode] }}
              </span>
              <span>
                <ApiOutlined v-if="item.skillIds.length" aria-hidden="true" />
                <DisconnectOutlined v-else aria-hidden="true" />
                {{
                  item.skillIds.length
                    ? `${item.skillIds.length} 个 Skill`
                    : "未绑定 Skill"
                }}
              </span>
            </span>
          </button>
          <button
            v-if="
              inspecting && item.id === selectedId && !disabled && !connecting
            "
            type="button"
            class="sop-insert-after"
            :aria-label="'在「' + name(item) + '」后添加节点'"
            title="在此节点后添加"
            @pointerdown.stop
            @click.stop="emit('insert-after', item.id)"
          >
            <PlusOutlined aria-hidden="true" />
          </button>
          <div
            v-if="!disabled && !connecting"
            class="sop-node-tools"
            @pointerdown.stop
          >
            <button
              type="button"
              :aria-label="'复制节点 ' + name(item)"
              title="复制节点"
              @click.stop="emit('duplicate', item.id)"
            >
              <svg viewBox="0 0 24 24">
                <rect x="8" y="8" width="12" height="13" rx="2" />
                <path d="M15 5V3H4v13h2" />
              </svg>
            </button>
            <button
              type="button"
              :aria-label="'删除节点 ' + name(item)"
              title="删除节点"
              @click.stop="emit('remove', item.id)"
            >
              <svg viewBox="0 0 24 24">
                <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" />
              </svg>
            </button>
          </div>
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
            title="拖到目标节点，或点击后选择输入端口"
            @pointerdown.stop="beginWire($event, item)"
            @click.stop="
              if ($event.detail === 0) {
                connecting = item.id;
                pointerWorld = positions[item.id];
              }
            "
          >
            <span />
          </button>
        </article>
        <button
          v-if="
            selectedEdge &&
            !disabled &&
            paths.some(
              (p) => p.from === selectedEdge?.from && p.to === selectedEdge?.to,
            )
          "
          type="button"
          class="sop-cut-edge"
          :style="pointStyle(selectedEdge)"
          aria-label="删除连线"
          title="删除连线"
          @pointerdown.stop
          @click.stop="
            emit('disconnect', selectedEdge.from, selectedEdge.to);
            selectedEdge = undefined;
          "
        >
          <DisconnectOutlined />
        </button>
      </div>
      <div v-if="!nodes.length" class="sop-canvas-empty" @pointerdown.stop>
        <span class="sop-canvas-empty-icon" aria-hidden="true">
          <PartitionOutlined />
        </span>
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
      <span>拖到目标节点，或点击左侧输入端口</span
      ><button
        type="button"
        @click="
          cancelWire();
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
      <span class="sop-canvas-caption-dot" />{{ nodes.length }} 个节点<span
        >·</span
      >{{ paths.length + " 条连线" }}
    </div>
    <div class="sop-canvas-controls" aria-label="画布工具" @pointerdown.stop>
      <button
        type="button"
        aria-label="缩小画布"
        title="缩小画布"
        @click="zoomBy(1 / 1.2)"
      >
        <MinusOutlined aria-hidden="true" />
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
        <PlusOutlined aria-hidden="true" />
      </button>
      <span class="sop-canvas-control-separator" />
      <button
        type="button"
        aria-label="适应画布"
        title="显示全部节点"
        @click="fit"
      >
        <FullscreenOutlined aria-hidden="true" />
      </button>
      <button
        type="button"
        v-if="!run"
        aria-label="自动排列节点"
        title="按执行顺序自动排列"
        :disabled="disabled || !nodes.length"
        @click="autoLayout"
      >
        <PartitionOutlined aria-hidden="true" />
      </button>
      <button
        type="button"
        v-if="!run"
        aria-label="校验配置"
        title="校验配置"
        :disabled="disabled"
        @click="emit('check')"
      >
        <CheckCircleOutlined aria-hidden="true" />
      </button>
      <button
        type="button"
        title="运行记录"
        aria-label="运行记录"
        @click="emit('records')"
      >
        <HistoryOutlined aria-hidden="true" />
      </button>
      <button
        v-if="run"
        type="button"
        title="刷新运行"
        aria-label="刷新运行"
        @click="emit('refresh')"
      >
        <ReloadOutlined aria-hidden="true" />
      </button>
      <button
        type="button"
        :aria-label="focused ? '退出专注模式' : '专注模式'"
        :aria-pressed="focused"
        :title="focused ? '退出专注模式' : '专注模式'"
        @click="emit('toggle-focus')"
      >
        <svg
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="1.8"
          aria-hidden="true"
        >
          <path v-if="focused" d="M3 9h6V3M15 3v6h6M3 15h6v6M21 15h-6v6" />
          <path
            v-else
            d="M4 10 4 4h6M14 4h6v6M4 14v6h6M20 14v6h-6M5 5l5 5M19 5l-5 5M5 19l5-5M19 19l-5-5"
          />
        </svg>
      </button>
      <RouterLink
        class="sop-guide-link"
        to="/sop/tutorial?from=canvas"
        target="_blank"
        rel="noopener"
        aria-label="SOP 实用教程"
        title="SOP 实用教程（新标签页）"
      >
        <QuestionCircleOutlined aria-hidden="true" />
      </RouterLink>
    </div>
    <span class="sop-canvas-sr-status" role="status" aria-live="polite">{{
      status
    }}</span>
  </section>
</template>
