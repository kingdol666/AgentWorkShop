<script setup lang="ts">
import { computed, ref } from 'vue'
import { useData, withBase } from 'vitepress'
import { homeCopy } from './home-copy'
import './home.css'

const { lang } = useData()
const isEnglish = computed(() => lang.value.startsWith('en'))
const copy = computed(() => isEnglish.value ? homeCopy.en : homeCopy.zh)
const mode = ref<'task' | 'message'>('task')
const record = computed(() => copy.value.cases[mode.value])
const repo = 'https://github.com/kingdol666/AgentWorkShop'
const release = `${repo}/releases/latest`
const capture = (file: string) => withBase(`/workbench/${file}`)
const local = (path: string) => withBase(`${isEnglish.value ? '/en' : ''}${path}${path.endsWith('/') ? '' : '.html'}`)
const media = (file: string) => withBase(`/demo/${file}`)
</script>

<template>
  <div class="aw-home">
    <section
      class="aw-hero"
      aria-labelledby="aw-hero-title"
    >
      <div class="aw-wrap aw-hero-grid">
        <div class="aw-hero-copy">
          <p class="aw-category">
            {{ copy.category }}
          </p>
          <h1 id="aw-hero-title">
            AgentWorkShop
          </h1>
          <p class="aw-hero-intro">
            {{ copy.intro }}
          </p>
          <div class="aw-actions">
            <a
              class="aw-button aw-button-primary"
              :href="local('/guide/getting-started')"
            >{{ copy.start }} <span aria-hidden="true">↗</span></a>
            <a
              class="aw-button aw-button-secondary"
              href="#workflow"
            >{{ copy.workbench }}</a>
          </div>
          <p class="aw-first-run">
            {{ copy.firstRun }}
          </p>
          <a
            class="aw-version-link"
            href="#release"
          ><span
            class="aw-version-dot"
            aria-hidden="true"
          />{{ copy.versionLink }}<span aria-hidden="true">↘</span></a>
        </div>
        <figure class="aw-hero-visual">
          <a
            class="aw-capture"
            :href="local('/guide/harness-ui')"
            :aria-label="copy.captureLink"
          >
            <img
              :src="capture('workbench-0382.webp')"
              :alt="copy.heroAlt"
              width="1280"
              height="720"
              fetchpriority="high"
              decoding="async"
            >
          </a>
          <figcaption>{{ copy.heroCaption }}</figcaption>
        </figure>
      </div>
    </section>

    <section
      id="workflow"
      class="aw-workflow"
      aria-labelledby="aw-workflow-title"
    >
      <div class="aw-wrap">
        <div class="aw-section-head">
          <h2 id="aw-workflow-title">
            {{ copy.workflows }}
          </h2><p>{{ copy.workflowIntro }}</p>
        </div>
        <ol
          class="aw-workflow-path"
          role="list"
        >
          <li
            v-for="(stage, index) in copy.workspacePath"
            :key="stage"
          >
            <span
              v-if="index > 0"
              aria-hidden="true"
            >→</span>{{ stage }}
          </li>
        </ol>
        <p class="aw-workflow-note">
          {{ copy.workspaceNote }}
        </p>
        <div class="aw-workflow-grid">
          <ol class="aw-workflow-list">
            <li
              v-for="item in copy.routes"
              :key="item.link"
            >
              <span
                class="aw-step"
                aria-hidden="true"
              >{{ item.mark }}</span>
              <div><h3>{{ item.title }}</h3><p>{{ item.detail }}</p><a :href="local(item.link)">{{ item.action }} <span aria-hidden="true">↗</span></a></div>
            </li>
          </ol>
          <figure class="aw-product-visual">
            <a
              class="aw-capture"
              :href="local('/guide/harness-ui')"
              :aria-label="copy.captureLink"
            >
              <img
                :src="capture('session-console-0382.webp')"
                :alt="copy.captureAlt"
                width="1280"
                height="720"
                loading="lazy"
                decoding="async"
              >
            </a>
            <figcaption>{{ copy.captureCaption }}</figcaption>
          </figure>
        </div>
      </div>
    </section>

    <section
      id="docs"
      class="aw-directory"
      aria-labelledby="aw-docs-title"
    >
      <div class="aw-wrap aw-directory-grid">
        <div class="aw-section-head">
          <h2 id="aw-docs-title">
            {{ copy.docTitle }}
          </h2><p>{{ copy.docIntro }}</p>
          <nav
            class="aw-reference"
            :aria-label="copy.reference"
          >
            <span>{{ copy.reference }}</span><a
              v-for="item in copy.references"
              :key="item.link"
              :href="local(item.link)"
            >{{ item.title }}</a>
          </nav>
        </div>
        <ul class="aw-doc-list">
          <li
            v-for="item in copy.docs"
            :key="item.link"
          >
            <a :href="local(item.link)"><span><strong>{{ item.title }}</strong><small>{{ item.detail }}</small></span><span
              class="aw-route-arrow"
              aria-hidden="true"
            >↗</span></a>
          </li>
        </ul>
      </div>
    </section>

    <section
      id="release"
      class="aw-release"
      aria-labelledby="aw-release-title"
    >
      <div class="aw-wrap aw-release-grid">
        <div class="aw-section-head">
          <slot name="release-label" />
          <h2 id="aw-release-title">
            {{ copy.releaseTitle }}
          </h2>
          <p>{{ copy.distribution }}</p>
          <div class="aw-actions">
            <a
              class="aw-button aw-button-primary"
              :href="release"
            >{{ copy.releaseAssets }} <span aria-hidden="true">↗</span></a><a
              class="aw-button aw-button-secondary"
              :href="local('/guide/changelog')"
            >{{ copy.releaseNotes }}</a>
          </div>
        </div>
        <div class="aw-release-details">
          <ol class="aw-release-list">
            <li
              v-for="entry in copy.releases"
              :key="entry.version"
            >
              <p class="aw-release-head">
                <span class="aw-release-version">{{ entry.version }}</span><time>{{ entry.date }}</time>
              </p>
              <h3>{{ entry.title }}</h3>
              <ul>
                <li
                  v-for="point in entry.points"
                  :key="point"
                >
                  {{ point }}
                </li>
              </ul>
            </li>
          </ol>
          <dl class="aw-release-principles">
            <template
              v-for="item in copy.releasePrinciples"
              :key="item.title"
            >
              <dt>{{ item.title }}</dt><dd>{{ item.detail }}</dd>
            </template>
          </dl>
        </div>
      </div>
    </section>

    <!-- This replay is derived from the dated report and never connects to a device. -->
    <section
      class="aw-history"
      aria-labelledby="aw-history-title"
    >
      <div class="aw-wrap aw-history-grid">
        <div class="aw-section-head">
          <h2 id="aw-history-title">
            {{ copy.evidenceTitle }}
          </h2>
          <div class="aw-evidence">
            <slot name="evidence-boundary" />
            <p>{{ copy.evidenceLatest }}</p>
            <ul class="aw-evidence-links">
              <li
                v-for="item in copy.evidenceLinks"
                :key="item.href"
              >
                <a :href="item.href">{{ item.title }} <span aria-hidden="true">↗</span></a>
              </li>
            </ul>
            <p>{{ copy.evidenceContext }}</p>
          </div>
        </div>
        <div
          class="aw-instrument"
        >
          <div class="aw-board-heading">
            <div><span class="aw-board-meta">{{ copy.replay }}</span><h2>{{ copy.example }}</h2></div>
            <span
              class="aw-board-symbol"
              aria-hidden="true"
            >
              <svg
                viewBox="0 0 52 34"
                width="52"
                height="34"
                fill="none"
              >
                <path
                  d="M2 17h11l6-10 8 20 7-14 4 4h12"
                  stroke="currentColor"
                  stroke-width="1.5"
                />
                <circle
                  cx="2"
                  cy="17"
                  r="1.5"
                  fill="currentColor"
                /><circle
                  cx="50"
                  cy="17"
                  r="1.5"
                  fill="currentColor"
                />
              </svg>
            </span>
          </div>
          <ol
            class="aw-board-flow"
            :aria-label="copy.flowLabel"
          >
            <li
              v-for="step in copy.flow"
              :key="step"
            >
              <span aria-hidden="true" />{{ step }}
            </li>
          </ol>
          <div class="aw-replay">
            <div class="aw-replay-bar">
              <span
                class="aw-replay-icon"
                aria-hidden="true"
              >▤</span><strong>{{ copy.console }}</strong><span class="aw-replay-badge">{{ copy.readOnly }}</span>
            </div>
            <div class="aw-replay-body">
              <div
                class="aw-mode"
                role="group"
                :aria-label="copy.console"
              >
                <button
                  type="button"
                  :aria-pressed="mode === 'task'"
                  aria-controls="aw-replay-result"
                  @click="mode = 'task'"
                >
                  {{ copy.task }}
                </button>
                <button
                  type="button"
                  :aria-pressed="mode === 'message'"
                  aria-controls="aw-replay-result"
                  @click="mode = 'message'"
                >
                  {{ copy.message }}
                </button>
              </div>
              <div
                id="aw-replay-result"
                class="aw-result"
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                <p class="aw-request">
                  {{ record.request }}
                </p>
                <div class="aw-measure">
                  <div><p>{{ record.label }}</p><strong>{{ record.value }}<small>{{ record.unit }}</small></strong></div>
                  <div class="aw-measure-status">
                    <span>{{ record.result }}</span><p>{{ record.source }}</p>
                  </div>
                </div>
                <p class="aw-record-note">
                  <span aria-hidden="true" />{{ record.boundary }}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section
      id="film"
      class="aw-film"
      aria-labelledby="aw-film-title"
    >
      <div class="aw-wrap aw-film-grid">
        <div class="aw-section-head">
          <h2 id="aw-film-title">
            {{ copy.filmTitle }}
          </h2><p>{{ copy.filmIntro }}</p><a :href="local('/demo')">{{ copy.filmIndex }} <span aria-hidden="true">↗</span></a>
        </div>
        <video
          controls
          playsinline
          preload="none"
          width="1920"
          height="1080"
          :poster="media('agentworkshop-0.20.1-promo-poster.jpg')"
          :aria-label="copy.filmLabel"
        >
          <source
            :src="media('agentworkshop-0.20.1-promo.mp4')"
            type="video/mp4"
          >
          <a :href="media('agentworkshop-0.20.1-promo.mp4')">{{ copy.watch }}</a>
        </video>
      </div>
    </section>
  </div>
</template>
