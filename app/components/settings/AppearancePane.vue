<script setup lang="ts">
import { readingDensities } from '~/composables/useUiPreferences'

defineProps<{ activeTab: string }>()

const { t } = useI18n()
const {
  themeMode, setThemeMode, readingDensity, setReadingDensity,
  accent, setAccent, locale, localeOptions, switchLocale,
} = useUiPreferences()

const selectedTheme = computed({ get: () => themeMode.value, set: setThemeMode })
const selectedDensity = computed({ get: () => readingDensity.value, set: setReadingDensity })
const selectedLocale = computed({ get: () => locale.value, set: switchLocale })

const colorPresets = [
  { key: 'ink', value: null, swatch: 'var(--accent-default)', label: 'settings.accentInk' },
  { key: 'amber', value: '#c9963f', swatch: '#c9963f', label: 'settings.accentStone' },
  { key: 'moss', value: '#44615a', swatch: '#44615a', label: 'settings.accentMoss' },
  { key: 'slate', value: '#3f6094', swatch: '#3f6094', label: 'settings.accentSlate' },
  { key: 'plum', value: '#6b5aa0', swatch: '#6b5aa0', label: 'settings.accentPlum' },
  { key: 'clay', value: '#9c5744', swatch: '#9c5744', label: 'settings.accentClay' },
] as const
</script>

<template>
  <div
    v-show="activeTab === 'appearance'"
    class="appearance"
  >
    <h2 class="section-title">
      {{ t('settings.theme') }}
    </h2>
    <p class="section-desc">
      {{ t('settings.appearanceDesc') }}
    </p>

    <section aria-labelledby="settings-display-heading">
      <h3
        id="settings-display-heading"
        class="appearance-heading"
      >
        {{ t('settings.displayHeading') }}
      </h3>

      <div class="appearance-row">
        <div class="appearance-copy">
          <label
            class="appearance-label"
            for="settings-theme"
          >{{ t('header.theme') }}</label>
          <p
            id="settings-theme-desc"
            class="appearance-help"
          >
            {{ t('settings.darkDesc') }}
          </p>
        </div>
        <select
          id="settings-theme"
          v-model="selectedTheme"
          class="preference-select"
          aria-describedby="settings-theme-desc"
        >
          <option value="light">
            {{ t('common.light') }}
          </option>
          <option value="dark">
            {{ t('common.dark') }}
          </option>
        </select>
      </div>

      <div class="appearance-row">
        <div class="appearance-copy">
          <label
            class="appearance-label"
            for="settings-density"
          >{{ t('settings.readingDensity.title') }}</label>
          <p
            id="settings-density-desc"
            class="appearance-help"
          >
            {{ t('settings.readingDensity.description') }}
          </p>
        </div>
        <div class="density-control">
          <div
            class="density-preview"
            aria-hidden="true"
          >
            <span />
            <span />
          </div>
          <select
            id="settings-density"
            v-model="selectedDensity"
            class="preference-select"
            aria-describedby="settings-density-desc"
          >
            <option
              v-for="option in readingDensities"
              :key="option"
              :value="option"
            >
              {{ t(`settings.readingDensity.${option}`) }}
            </option>
          </select>
        </div>
      </div>

      <div class="accent-row">
        <fieldset
          class="accent-field"
          aria-describedby="settings-accent-desc"
        >
          <legend class="appearance-label">
            {{ t('settings.primaryColor') }}
          </legend>
          <p
            id="settings-accent-desc"
            class="appearance-help"
          >
            {{ t('settings.accentDesc') }}
          </p>
          <div class="color-swatches">
            <label
              v-for="color in colorPresets"
              :key="color.key"
              class="swatch-option"
            >
              <input
                type="radio"
                name="settings-accent"
                class="sr-only"
                :value="color.key"
                :checked="accent?.toLowerCase() === color.value?.toLowerCase()"
                @change="setAccent(color.value)"
              >
              <span
                class="swatch"
                :style="{ '--swatch-color': color.swatch }"
              >
                <span
                  class="swatch-dot"
                  aria-hidden="true"
                />
                <span>{{ t(color.label) }}</span>
                <span
                  class="i-tabler-check swatch-check"
                  aria-hidden="true"
                />
              </span>
            </label>
          </div>
        </fieldset>
      </div>
    </section>

    <section aria-labelledby="settings-language-heading">
      <h3
        id="settings-language-heading"
        class="appearance-heading"
      >
        {{ t('header.language') }}
      </h3>
      <div class="appearance-row">
        <div class="appearance-copy">
          <label
            class="appearance-label"
            for="settings-locale"
          >{{ t('settings.interfaceLanguage') }}</label>
          <p
            id="settings-language-desc"
            class="appearance-help"
          >
            {{ t('settings.languageDesc') }}
          </p>
        </div>
        <select
          id="settings-locale"
          v-model="selectedLocale"
          class="preference-select"
          aria-describedby="settings-language-desc"
        >
          <option
            v-for="option in localeOptions"
            :key="option.value"
            :value="option.value"
            :lang="option.value"
          >
            {{ option.label }}
          </option>
        </select>
      </div>
    </section>
  </div>
</template>

<style scoped>
.appearance { max-inline-size: 760px; }
.section-title { margin: 0 0 6px; font: 650 22px/1.2 var(--font-body); letter-spacing: -0.025em; color: var(--ink); }
.section-desc { margin: 0 0 28px; font-size: 14px; line-height: 1.55; color: var(--ink-soft); }
.appearance section + section { margin-block-start: 26px; }
.appearance-heading { margin: 0; padding-block-end: 9px; border-block-end: 1px solid var(--line); font-size: 16px; font-weight: 650; color: var(--ink); }

.appearance-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 20px;
  padding-block: 15px;
  border-block-end: 1px solid var(--line);
}
.appearance-copy { flex: 1 1 min(100%, 16rem); min-inline-size: 0; }
.appearance-label { display: block; padding: 0; font-size: 14px; font-weight: 600; color: var(--ink); }
.appearance-help { max-inline-size: 51ch; margin: 3px 0 0; color: var(--ink-soft); font-size: 13px; line-height: 1.5; }

.preference-select {
  min-inline-size: 9rem;
  max-inline-size: 100%;
  min-block-size: 44px;
  padding-inline: 10px;
  color: var(--ink);
  font: 500 14px/1.3 var(--font-body);
  cursor: pointer;
  background: var(--paper-raised);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.preference-select:hover { background: var(--hover-tint); }
.preference-select:focus-visible, .swatch-option input:focus-visible + .swatch { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.density-control { display: flex; align-items: center; gap: 10px; max-inline-size: 100%; }
.density-preview {
  display: grid;
  align-content: center;
  flex: none;
  gap: var(--aw-reading-gap);
  box-sizing: border-box;
  inline-size: 44px;
  block-size: 44px;
  padding-inline: 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface-sunken);
}
.density-preview span { height: 3px; border-radius: var(--radius-pill); background: var(--ink-soft); }
.density-preview span + span { inline-size: 70%; }

.accent-row { padding-block: 15px; border-block-end: 1px solid var(--line); }
.accent-field { min-inline-size: 0; margin: 0; padding: 0; border: 0; }
.accent-field legend { float: none; width: auto; margin: 0; }
.color-swatches { display: flex; flex-wrap: wrap; gap: 8px; margin-block-start: 12px; }
.swatch-option { position: relative; cursor: pointer; }
.swatch {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 44px;
  padding-inline: 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink-soft);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.swatch-option:hover .swatch { background: var(--hover-tint); }
.swatch-option input:checked + .swatch { color: var(--ink); border-color: var(--ink-soft); background: var(--surface-sunken); }
.swatch-dot { inline-size: 12px; block-size: 12px; border-radius: 50%; background: var(--swatch-color); }
.swatch-check { visibility: hidden; font-size: 14px; }
.swatch-option input:checked + .swatch .swatch-check { visibility: visible; }
</style>
