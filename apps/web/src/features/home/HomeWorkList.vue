<script setup lang="ts">
import type { HomeDailyTaskItem } from "@superpm/shared";
import { CheckOutlined, RightOutlined } from "@ant-design/icons-vue";
import { formatEstimate } from "../daily-tasks/format";

defineProps<{ items: HomeDailyTaskItem[] }>();
</script>

<template>
  <ul class="home-work-list">
    <li
      v-for="item in items"
      :key="item.key"
      class="daily-row"
      :data-status="item.status"
    >
      <RouterLink :to="item.link" class="daily-link" :aria-label="item.title">
        <div class="task-time">
          <strong>{{ item.plannedStartAt || "待安排" }}</strong>
          <span>{{
            item.plannedEndAt ? `至 ${item.plannedEndAt}` : "灵活安排"
          }}</span>
        </div>
        <span class="task-marker" aria-hidden="true"
          ><CheckOutlined v-if="item.status === 'completed'"
        /></span>
        <div class="task-content">
          <span class="task-title">{{ item.title }}</span>
          <span class="task-estimate"
            >预计 {{ formatEstimate(item.estimatedMinutes) }}</span
          >
        </div>
        <span class="task-state">{{ item.statusLabel }}</span>
        <RightOutlined class="task-chevron" aria-hidden="true" />
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
.home-work-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.daily-row + .daily-row {
  border-top: 1px solid var(--home-border);
}
.daily-link {
  --time-width: 68px;
  --marker-width: 18px;
  --row-gap: 12px;
  position: relative;
  display: grid;
  grid-template-columns:
    var(--time-width) var(--marker-width) minmax(0, 1fr)
    auto 10px;
  align-items: center;
  gap: var(--row-gap);
  min-height: 44px;
  margin: 0 -10px;
  padding: 16px 10px;
  border-radius: var(--radius-sm);
  transition: background var(--home-motion-fast) var(--home-ease);
}
.daily-link::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(
    10px + var(--time-width) + var(--row-gap) + var(--marker-width) / 2
  );
  width: 1px;
  background: var(--home-blue-bd);
  pointer-events: none;
}
.daily-row:first-child .daily-link::before {
  top: 50%;
}
.daily-row:last-child .daily-link::before {
  bottom: 50%;
}
.daily-link:hover,
.daily-link:focus-visible {
  background: color-mix(
    in srgb,
    var(--home-blue-soft) 50%,
    var(--home-surface)
  );
}
.daily-link:focus-visible {
  outline: 2px solid var(--home-accent);
  outline-offset: 2px;
}
.task-time {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-variant-numeric: tabular-nums;
}
.task-time strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--home-blue-fg);
}
.task-time span {
  font-size: 12px;
  line-height: 1.5;
  color: var(--home-secondary);
}
.task-marker {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: var(--marker-width);
  height: var(--marker-width);
  border: 1.5px solid var(--home-blue-bd);
  border-radius: 50%;
  background: var(--home-surface);
  color: var(--home-blue-fg);
  font-size: 10px;
}
.task-marker::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}
.task-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.task-title {
  color: var(--home-text);
  font-size: 14px;
  line-height: 1.65;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.daily-link:hover .task-title,
.daily-link:focus-visible .task-title {
  color: var(--home-blue-fg);
}
.task-estimate {
  color: var(--home-secondary);
  font-size: 12px;
  line-height: 1.5;
}
.task-state {
  padding: 3px 8px;
  border: 1px solid var(--home-blue-bd);
  border-radius: 999px;
  color: var(--home-secondary);
  background: color-mix(
    in srgb,
    var(--home-blue-soft) 50%,
    var(--home-surface)
  );
  font-size: 12px;
  font-weight: 550;
  line-height: 1.5;
  white-space: nowrap;
}
.task-chevron {
  color: var(--home-blue-fg);
  font-size: 10px;
  transition: transform var(--home-motion-fast) var(--home-ease);
}
.daily-link:hover .task-chevron,
.daily-link:focus-visible .task-chevron {
  transform: translateX(2px);
}
.daily-row[data-status="in_progress"] .task-marker {
  border-color: var(--home-blue-fg);
  background: var(--home-blue-soft);
}
.daily-row[data-status="in_progress"] .task-state {
  color: var(--home-blue-fg);
  background: var(--home-blue-soft);
}
.daily-row[data-status="completed"] .task-marker {
  border-color: var(--home-teal-bd);
  background: var(--home-teal-soft);
  color: var(--home-teal-fg);
}
.daily-row[data-status="completed"] .task-marker::before {
  display: none;
}
.daily-row[data-status="completed"] .task-title {
  color: var(--home-secondary);
}
.daily-row[data-status="completed"] .task-state {
  border-color: var(--home-teal-bd);
  color: var(--home-teal-fg);
  background: var(--home-teal-soft);
}
.daily-row[data-status="cancelled"] .task-marker,
.daily-row[data-status="cancelled"] .task-state {
  border-color: var(--home-neutral-bd);
  color: var(--home-neutral-fg);
  background: var(--home-neutral-soft);
}
.daily-row[data-status="cancelled"] .task-marker::before {
  width: 6px;
  height: 2px;
  border-radius: 1px;
}
@media (max-width: 600px) {
  .daily-link {
    --time-width: 57px;
    --marker-width: 16px;
    --row-gap: 10px;
    grid-template-columns:
      var(--time-width) var(--marker-width) minmax(0, 1fr)
      auto;
    padding-block: 16px;
  }
  .task-time strong {
    font-size: 13px;
  }
  .task-title {
    font-size: 15px;
  }
  .task-chevron {
    display: none;
  }
  .task-state {
    align-self: start;
    margin-top: 5px;
    padding-inline: 6px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .daily-link,
  .task-chevron {
    transition: none;
  }
  .daily-link:hover .task-chevron,
  .daily-link:focus-visible .task-chevron {
    transform: none;
  }
}
</style>
