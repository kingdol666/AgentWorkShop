<script setup lang="ts">
/**
 * 新对话欢迎态（替代旧「群聊」空态）：所有对话必须由 session 承载，
 * 发送第一条消息即创建会话；建议卡只填入草稿，不自动发送。
 */
import { computed } from 'vue'
import { useComposerBus } from '@/app/composables/workshop/useComposerBus'

defineProps<{ channelName?: string }>()
const { draftText } = useComposerBus()

const suggestions = computed(() => [
  {
    key: 'plan',
    icon: 'i-tabler-route',
    title: '拆解一个交付计划',
    desc: '从目标到交付物、工作项与验收标准',
    prompt: '请把这个目标拆解成可执行的交付计划：\n\n目标：\n交付物：\n验收标准：',
  },
  {
    key: 'analyze',
    icon: 'i-tabler-chart-dots',
    title: '分析一段产线数据',
    desc: '定位异常、给出证据与下一步',
    prompt: '请分析最近一段产线数据，找出异常点并给出证据链与下一步建议：\n\n',
  },
  {
    key: 'invite',
    icon: 'i-tabler-users-group',
    title: '和同事一起讨论',
    desc: '先建会话，再邀请同事加入',
    prompt: '我们开一个协作会话，先对齐一下当前目标和分工：\n\n',
  },
])

function pick(prompt: string): void {
  draftText.value = prompt
}
</script>

<template>
  <div class="sw">
    <div class="sw-card">
      <span class="sw-mark"><span class="i-tabler-sparkles" /></span>
      <h1 class="sw-title">
        开始新对话
      </h1>
      <p class="sw-sub">
        {{ channelName ? `在「${channelName}」里` : '在这里' }}发送第一条消息即可，系统会自动创建会话；无 @ 默认发给 Leader 并触发执行，@ 其他 Agent 可指定执行者。
      </p>

      <div class="sw-grid">
        <button
          v-for="item in suggestions"
          :key="item.key"
          type="button"
          class="sw-sug"
          @click="pick(item.prompt)"
        >
          <span class="sw-sug-icon">
            <span :class="item.icon" />
          </span>
          <span class="sw-sug-text">
            <strong>{{ item.title }}</strong>
            <span>{{ item.desc }}</span>
          </span>
          <span class="i-tabler-arrow-up-right sw-sug-arrow" />
        </button>
      </div>

      <p class="sw-foot">
        <span class="i-tabler-lock" />
        会话默认私有，创建后可在标题栏公开给频道或邀请成员；无 @ 默认发给 Leader，@ 成员可指定执行者。
      </p>
    </div>
  </div>
</template>

<style scoped>
.sw {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  background: var(--chat-canvas);
}
.sw-card {
  width: min(720px, calc(100% - 2 * var(--ws-gutter)));
  padding: clamp(40px, 12vh, 120px) 0 40px;
  margin: 0 auto;
  text-align: center;
}
.sw-mark {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin-bottom: 16px;
  font-size: 18px;
  color: var(--chat-ink-soft);
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--chat-ink) 5%, transparent);
}
.sw-title {
  margin: 0 0 8px;
  font-family: var(--font-body);
  font-size: clamp(22px, 2.2vw, 26px);
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--chat-ink);
}
.sw-sub {
  max-width: 480px;
  margin: 0 auto 28px;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--chat-ink-soft);
}
.sw-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  text-align: left;
}
.sw-sug {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 12px 13px;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 10px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}
.sw-sug:hover {
  border-color: var(--chat-line-strong);
  box-shadow: 0 4px 14px color-mix(in srgb, var(--chat-ink) 6%, transparent);
  transform: translateY(-1px);
}
.sw-sug:focus-visible {
  outline: 2px solid var(--ws-focus);
  outline-offset: 2px;
}
.sw-sug-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 26px;
  height: 26px;
  font-size: 14px;
  color: var(--chat-ink-soft);
  background: var(--chat-surface-raised);
  border-radius: 7px;
}
.sw-sug-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sw-sug-text strong { font-size: 12.5px; font-weight: 600; color: var(--chat-ink); }
.sw-sug-text span { font-size: 11.5px; line-height: 1.5; color: var(--chat-ink-faint); }
.sw-sug-arrow {
  flex: 0 0 auto;
  margin: 4px 0 0 auto;
  font-size: 12px;
  color: var(--chat-ink-faint);
  opacity: 0;
  transition: opacity 0.15s ease;
}
.sw-sug:hover .sw-sug-arrow { opacity: 1; }
.sw-foot {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  margin: 22px 0 0;
  font-size: 11px;
  color: var(--chat-ink-faint);
}
@media (max-width: 900px) {
  .sw-grid { grid-template-columns: 1fr; }
  .sw-card { padding-top: clamp(28px, 8vh, 64px); }
}
@media (prefers-reduced-motion: reduce) {
  .sw-sug { transition: none; }
  .sw-sug:hover { transform: none; }
}
</style>
