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
      </div>
      <slot />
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
      <p class="sw-private">
        <span
          class="i-tabler-lock"
          aria-hidden="true"
        />
        {{ t('sessionWelcome.privateByDefault') }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.sw {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable both-edges;
  background: var(--chat-canvas);
}
.sw-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: min(var(--chat-column), 100%);
  min-width: 0;
  padding-block: clamp(18px, 5vh, 50px);
  margin: auto;
}
.sw-intro { padding-inline: var(--ws-gutter, 16px); text-align: center; }
.sw-title {
  margin: 0 0 8px;
  font-size: clamp(24px, 3.2vw, 34px);
  font-weight: 650;
  line-height: 1.2;
  letter-spacing: -0.035em;
  color: var(--chat-ink);
  text-wrap: balance;
}
.sw-sub {
  max-width: 54ch;
  margin: 0 auto;
  font-size: 14px;
  line-height: 1.6;
  color: var(--chat-ink-soft);
}
.sw-private {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  padding-inline: var(--ws-gutter, 16px);
  margin: 0;
  font-size: 12px;
  color: var(--chat-ink-faint);
}
.sw-suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
  padding: 0 var(--ws-gutter, 16px);
  margin: 0;
  list-style: none;
}
.sw-sug {
  display: flex;
  gap: 7px;
  align-items: center;
  min-height: 36px;
  padding: 6px 12px;
  font: 500 13px/1.4 var(--font-body);
  color: var(--chat-ink-soft);
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--chat-line);
  border-radius: var(--radius-pill);
  transition: color var(--transition-fast), background-color var(--transition-fast);
}
.sw-sug-icon { flex: none; font-size: 15px; }
.sw-sug:is(:hover, :focus-visible) { color: var(--chat-accent); background: var(--chat-accent-soft); }
.sw-sug:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
@media (pointer: coarse) {
  .sw-sug { min-height: 44px; }
}
@media (max-height: 480px) {
  .sw-card { gap: 6px; padding-block: 8px; }
  .sw-title { margin: 0; font-size: 22px; }
  .sw-sub { display: none; }
}
@media (prefers-reduced-motion: no-preference) {
  .sw-card { animation: welcome-in 220ms var(--ease-out) both; }
  @keyframes welcome-in {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }
}
</style>
