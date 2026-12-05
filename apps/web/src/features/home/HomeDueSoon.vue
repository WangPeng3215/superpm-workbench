<script setup lang="ts">
import type { HomeRequirementItem } from "@superpm/shared";
import { dateParts } from "../daily-tasks/format";
import { deadlineState } from "./format";

defineProps<{ items: HomeRequirementItem[]; today: string }>();
</script>

<template>
  <ol class="deadline-list">
    <li
      v-for="item in items"
      :key="item.key"
      :data-tone="deadlineState(item.date, today).tone"
    >
      <RouterLink
        :to="item.link"
        :aria-label="item.title"
        class="deadline-link"
      >
        <time
          v-if="item.date"
          class="deadline-date"
          :datetime="item.date"
          :title="item.date"
        >
          <span>{{ dateParts(item.date).month }}月</span>
          <strong>{{
            String(dateParts(item.date).day).padStart(2, "0")
          }}</strong>
        </time>
        <div class="deadline-content">
          <span class="deadline-title" :title="item.title">{{
            item.title
          }}</span>
          <div class="deadline-meta">
            <span class="requirement-no">{{ item.requirementNo }}</span>
            <span class="deadline-state">{{
              deadlineState(item.date, today).label
            }}</span>
          </div>
        </div>
      </RouterLink>
    </li>
  </ol>
</template>

<style scoped>
.deadline-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.deadline-list > li + li {
  border-top: 1px solid var(--home-border);
}
.deadline-list > li {
  --deadline-fg: var(--home-orange-fg);
  --deadline-soft: var(--home-orange-soft);
  --deadline-bd: var(--home-orange-bd);
}
.deadline-link {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  min-height: 44px;
  margin: 0 -8px;
  padding: 16px 8px;
  border-radius: var(--radius-sm);
  transition: background var(--home-motion-fast) var(--home-ease);
}
.deadline-link:hover,
.deadline-link:focus-visible {
  background: color-mix(in srgb, var(--deadline-soft) 45%, var(--home-surface));
}
.deadline-link:focus-visible {
  outline: 2px solid var(--home-accent);
  outline-offset: 2px;
}
.deadline-date {
  flex: 0 0 44px;
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow: hidden;
  border: 1px solid var(--deadline-bd);
  border-radius: 9px;
  color: var(--deadline-fg);
  background: var(--deadline-soft);
  font-variant-numeric: tabular-nums;
  transition: transform var(--home-motion-fast) var(--home-ease);
}
.deadline-date span {
  align-self: stretch;
  padding: 3px 4px;
  background: color-mix(in srgb, var(--deadline-fg) 10%, var(--deadline-soft));
  font-size: 12px;
  line-height: 1.4;
  text-align: center;
}
.deadline-date strong {
  padding: 3px 4px 5px;
  font-size: 23px;
  line-height: 1.15;
  font-weight: 650;
  letter-spacing: -1px;
}
.deadline-link:hover .deadline-date,
.deadline-link:focus-visible .deadline-date {
  transform: translateY(-1px);
}
.deadline-content {
  flex: 1;
  min-width: 0;
}
.deadline-title {
  display: block;
  color: var(--home-text);
  font-size: 14px;
  line-height: 1.65;
  font-weight: 550;
  overflow-wrap: anywhere;
}
.deadline-link:hover .deadline-title,
.deadline-link:focus-visible .deadline-title {
  color: var(--deadline-fg);
}
.deadline-meta {
  display: grid;
  grid-template-columns: minmax(0, 1fr) max-content;
  align-items: center;
  gap: 5px 12px;
  margin-top: 7px;
  font-size: 12px;
  line-height: 1.5;
}
.requirement-no {
  color: var(--home-secondary);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.deadline-state {
  padding: 2px 7px;
  border: 1px solid var(--deadline-bd);
  border-radius: 999px;
  color: var(--deadline-fg);
  background: var(--deadline-soft);
  font-weight: 550;
  white-space: nowrap;
}
.deadline-list > li[data-tone="overdue"] {
  --deadline-fg: var(--home-danger-fg);
  --deadline-soft: var(--home-danger-soft);
  --deadline-bd: var(--home-danger-bd);
}
.deadline-list > li[data-tone="today"] {
  --deadline-fg: var(--home-amber-fg);
  --deadline-soft: var(--home-amber-soft);
  --deadline-bd: var(--home-amber-bd);
}
.deadline-list > li[data-tone="none"] {
  --deadline-fg: var(--home-neutral-fg);
  --deadline-soft: var(--home-neutral-soft);
  --deadline-bd: var(--home-neutral-bd);
}
@media (max-width: 600px) {
  .deadline-title {
    font-size: 15px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .deadline-link,
  .deadline-date {
    transition: none;
  }
  .deadline-link:hover .deadline-date,
  .deadline-link:focus-visible .deadline-date {
    transform: none;
  }
}
</style>
