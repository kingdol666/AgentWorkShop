<script setup lang="ts">
import { useComposerBus } from '@/app/composables/workshop/useComposerBus'

const { draftText } = useComposerBus()
const { t } = useI18n()

const suggestions = [
  { key: 'plan', icon: 'i-tabler-route' },
  { key: 'verify', icon: 'i-tabler-file-search' },
  { key: 'handoff', icon: 'i-tabler-users-group' },
] as const
</script>

<template>
  <section class="sw">
    <div class="sw-card">
      <div class="sw-intro">
        <h1 class="sw-title">
          {{ t('sessionWelcome.title') }}
        </h1>
        <p class="sw-sub">
          {{ t('sessionWelcome.description') }}
        </p>
        <p class="sw-private">
          <span
            class="i-tabler-lock"
            aria-hidden="true"
          />
          {{ t('sessionWelcome.privateByDefault') }}
        </p>
      </div>
      <ul class="sw-suggestions">
        <li
          v-for="item in suggestions"
          :key="item.key"
        >
          <button
            type="button"
            class="sw-sug"
            @click="draftText = t(`sessionWelcome.${item.key}.prompt`)"
          >
            <span
              class="sw-sug-icon"
              :class="item.icon"
              aria-hidden="true"
            />
            {{ t(`sessionWelcome.${item.key}.title`) }}
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.sw {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  padding-inline: var(--ws-gutter, 16px);
  overflow-y: auto;
  background: var(--chat-canvas);
}
.sw-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(196px, 0.88fr);
  gap: clamp(24px, 6vw, 78px);
  align-items: start;
  width: min(var(--chat-column), 100%);
  padding-block: clamp(26px, 10vh, 96px);
  margin: auto;
}
.sw-title {
  margin: 0 0 12px;
  font-size: clamp(24px, 3vw, 36px);
  font-weight: 650;
  line-height: 1.2;
  letter-spacing: -0.035em;
  color: var(--chat-ink);
  text-wrap: balance;
}
.sw-sub {
  max-width: 32ch;
  margin: 0;
  font-size: 15px;
  line-height: 1.65;
  color: var(--chat-ink-soft);
}
.sw-private {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 14px 0 0;
  font-size: 12px;
  color: var(--chat-ink-faint);
}
.sw-suggestions {
  padding: 0;
  margin: 0;
  list-style: none;
  border-block: 1px solid var(--chat-line);
}
.sw-suggestions li + li { border-block-start: 1px solid var(--chat-line); }
.sw-sug {
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  min-height: 46px;
  padding: 8px 10px;
  font: 500 14px/1.4 var(--font-body);
  color: var(--chat-ink);
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--radius-control);
  transition: color var(--transition-fast), background-color var(--transition-fast);
}
.sw-sug-icon { flex: none; font-size: 18px; color: var(--chat-accent); }
.sw-sug:is(:hover, :focus-visible) { color: var(--chat-accent); background: var(--chat-accent-soft); }
.sw-sug:focus-visible { outline-offset: -2px; }
@media (max-width: 1200px) {
  .sw-card {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .sw-card { animation: welcome-in 220ms var(--ease-out) both; }
  @keyframes welcome-in {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }
}
</style>
