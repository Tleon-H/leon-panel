<script setup lang="ts">
import { NButton, NCheckbox, NForm, NFormItem, NInput, NSelect, useMessage } from 'naive-ui'
import { onMounted, ref } from 'vue'
import { login } from '@/api'
import { useAppStore, useAuthStore, usePanelState } from '@/store'
import { SvgIcon } from '@/components/common'
import { router } from '@/router'
import { t } from '@/locales'
import { languageOptions } from '@/utils/defaultData'
import type { Language } from '@/store/modules/app/helper'
import { type AccountSession, rememberAccount } from '@/utils/account/sessions'
import { buildLoginPayload, shouldPersistAccountSession } from '@/utils/auth/sessionStorage'
import { validNewPasswordLength } from '@/utils/auth/password'
import { setTitle } from '@/utils/cmn'
import { loadAccountSessions, saveAccountSessions } from '@/utils/account/storage'
import brandLogoSvg from '@/assets/logo.svg'

const authStore = useAuthStore()
const appStore = useAppStore()
const panelState = usePanelState()
const ms = useMessage()
const loading = ref(false)
const languageValue = ref<Language>(appStore.language)
const savedAccounts = ref<AccountSession[]>(loadAccountSessions())
const appVersion = import.meta.env.VITE_APP_VERSION || '0.7.9'

const form = ref<Login.LoginReqest>({
  username: '',
  password: '',
  remember: true,
})

const setup = ref(false)
const newPassword = ref('')
const confirmation = ref('')

function cancelSetup() {
  setup.value = false
  form.value.password = ''
  newPassword.value = ''
  confirmation.value = ''
}

const loginPost = async () => {
  if (loading.value)
    return
  if (setup.value && !validNewPasswordLength(newPassword.value)) {
    ms.warning(t('adminSettingUsers.formRules.passwordLimit'))
    return
  }
  if (setup.value && newPassword.value !== confirmation.value) {
    ms.warning(t('settingUserInfo.confirmPasswordInconsistentMsg'))
    return
  }
  loading.value = true
  try {
    const payload = buildLoginPayload(form.value)
    const res = await login<Login.LoginResponse>(setup.value ? { ...payload, newPassword: newPassword.value } : payload)
    if (res.code === 1008) {
      setup.value = true
      loading.value = false
      return
    }
    if (res.code === 0) {
      cancelSetup()
      if (shouldPersistAccountSession(payload.remember)) {
        const next = rememberAccount(savedAccounts.value, res.data)
        saveAccountSessions(next)
        savedAccounts.value = next
      }
      panelState.removeState()
      authStore.setToken(res.data.token, payload.remember)
      authStore.setUserInfo(res.data)

      setTimeout(() => {
        ms.success(`Hi ${res.data.name},${t('login.welcomeMessage')}`)
        loading.value = false
        router.push({ path: '/' })
      }, 500)
    }
    else {
      loading.value = false
    }
  }
  catch {
    loading.value = false
  }
}

function resume(session: AccountSession) {
  panelState.removeState()
  authStore.setToken(session.token, true)
  authStore.setUserInfo({
    id: session.id,
    username: session.username,
    name: session.name,
    role: session.role,
  })
  router.push({ path: '/' })
}

function handleSubmit() {
  loginPost()
}

function handleChangeLanguage(value: Language) {
  languageValue.value = value
  appStore.setLanguage(value)
  setTitle(t('common.appName'))
}

onMounted(() => {
  setTitle(t('common.appName'))
})
</script>

<template>
  <main class="login-page">
    <div class="login-lang">
      <NSelect
        v-model:value="languageValue"
        size="small"
        :options="languageOptions"
        :consistent-menu-width="false"
        @update:value="handleChangeLanguage"
      />
    </div>

    <div class="login-stage">
      <section class="login-card" :aria-label="$t('login.loginButton')">
        <span class="lp-glass-rim" aria-hidden="true" />
        <header class="login-header">
          <img
            :src="brandLogoSvg"
            width="40"
            height="40"
            :alt="$t('common.appName')"
            class="login-logo"
          >
          <h1 class="login-title">
            {{ $t('common.appName') }}
          </h1>
        </header>

        <NForm class="login-form" :model="form" :show-label="false" @keydown.enter="handleSubmit">
          <NFormItem :show-feedback="false" class="login-field">
            <NInput
              v-model:value="form.username"
              :disabled="loading || setup"
              size="large"
              :placeholder="$t('login.usernamePlaceholder')"
              :input-props="{ autocomplete: 'username' }"
            >
              <template #prefix>
                <SvgIcon icon="lucide:user" class="login-field-icon" />
              </template>
            </NInput>
          </NFormItem>

          <NFormItem v-if="!setup" :show-feedback="false" class="login-field">
            <NInput
              v-model:value="form.password"
              :disabled="loading"
              size="large"
              type="password"
              show-password-on="click"
              :placeholder="$t('login.passwordPlaceholder')"
              :input-props="{ autocomplete: 'current-password' }"
            >
              <template #prefix>
                <SvgIcon icon="lucide:lock" class="login-field-icon" />
              </template>
            </NInput>
          </NFormItem>

          <template v-if="setup">
            <p role="status" class="text-sm">
              {{ $t('login.setup') }}
            </p>
            <NInput
              v-model:value="newPassword" size="large" type="password" show-password-on="click"
              :input-props="{ autocomplete: 'new-password' }"
              :placeholder="$t('settingUserInfo.newPassword')"
            />
            <NInput
              v-model:value="confirmation" size="large" type="password" show-password-on="click"
              :input-props="{ autocomplete: 'new-password' }"
              :placeholder="$t('settingUserInfo.confirmPassword')"
            />
          </template>

          <div class="login-options">
            <NCheckbox v-model:checked="form.remember">
              {{ $t('login.rememberLogin') }}
            </NCheckbox>
          </div>

          <NButton
            type="primary"
            size="large"
            block
            class="login-submit lp-glass-prominent"
            :loading="loading"
            @click="handleSubmit"
          >
            {{ setup ? $t('login.setupButton') : $t('login.loginButton') }}
          </NButton>
          <NButton v-if="setup" text :disabled="loading" @click="cancelSetup">
            {{ $t('common.cancel') }}
          </NButton>
        </NForm>

        <div v-if="savedAccounts.length" class="saved-accounts">
          <div class="saved-accounts-label">
            {{ $t('apps.accountSwitch.savedOnThisBrowser') }}
          </div>
          <div class="saved-accounts-list">
            <button
              v-for="item in savedAccounts"
              :key="item.id"
              type="button"
              class="saved-account-item"
              :data-username="item.username"
              @click="resume(item)"
            >
              <span class="saved-account-name">{{ item.name }}</span>
              <span class="saved-account-user">{{ item.username }}</span>
            </button>
          </div>
        </div>
      </section>

      <footer class="login-meta">
        <span>v{{ appVersion }}</span>
        <span aria-hidden="true">·</span>
        <a
          href="https://github.com/Tleon-H/leon-panel"
          target="_blank"
          rel="noopener noreferrer"
          class="login-meta-link"
        >
          GitHub
        </a>
      </footer>
    </div>
  </main>
</template>

<style scoped>
.login-page {
  position: relative;
  min-height: 100vh;
  padding: 24px 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: #e3effc;
  background-image:
    radial-gradient(ellipse 68% 55% at 18% 12%, rgba(255, 255, 255, 0.92), transparent 64%),
    radial-gradient(ellipse 64% 52% at 84% 84%, rgba(56, 189, 248, 0.36), transparent 64%),
    linear-gradient(135deg, #f3f8ff 0%, #e1eefc 52%, #cfe5fc 100%);
}

.login-lang {
  position: fixed;
  top: 18px;
  right: 20px;
  width: 104px;
  z-index: 10;
}

.login-stage {
  width: 100%;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
}

.login-card {
  position: relative;
  overflow: hidden;
  width: 100%;
  padding: 32px 28px 28px;
  background-color: rgba(255, 255, 255, 0.56);
  background-image: var(--lp-glass-contrast-scrim);
  color: var(--leon-ui-text, #0f172a);
  border: 1px solid rgba(255, 255, 255, 0.72);
  border-radius: 24px;
  backdrop-filter: blur(22px) saturate(185%) brightness(1.04);
  -webkit-backdrop-filter: blur(22px) saturate(185%) brightness(1.04);
  box-shadow:
    0 18px 54px rgba(0, 0, 0, 0.18),
    0 4px 14px rgba(0, 0, 0, 0.06),
    inset 0 1px 1px rgba(255, 255, 255, 0.85),
    inset 0 -1px 2px rgba(0, 0, 0, 0.06);
}

.login-card .lp-glass-rim {
  display: block;
}

.login-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}

.login-logo {
  display: block;
  border-radius: 10px;
}

.login-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.25;
  color: var(--leon-ui-text, #0f172a);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.login-field {
  margin-bottom: 0;
}

.login-field-icon {
  font-size: 16px;
  opacity: 0.58;
}

.login-options {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: -2px;
}

.login-submit {
  margin-top: 2px;
  height: 42px;
  font-weight: 500;
}

.saved-accounts {
  margin-top: 22px;
  padding-top: 18px;
  border-top: 1px solid var(--lp-separator-nonopaque, rgba(0, 0, 0, 0.12));
}

.saved-accounts-label {
  font-size: 12px;
  color: var(--lp-label-secondary, rgba(0, 0, 0, 0.50));
  margin-bottom: 10px;
}

.saved-accounts-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.saved-account-item {
  width: 100%;
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--lp-separator-nonopaque, rgba(0, 0, 0, 0.10));
  background: var(--lp-fill-quaternary, rgba(116, 116, 128, 0.08));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  text-align: left;
  color: inherit;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.saved-account-item:hover {
  background: var(--lp-fill-nested, rgba(118, 118, 128, 0.14));
  border-color: var(--leon-ui-border, rgba(15, 23, 42, 0.16));
}

.saved-account-name {
  font-size: 13.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.saved-account-user {
  font-size: 12px;
  color: #64748b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.login-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--leon-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  color: #94a3b8;
}

.login-meta-link {
  color: inherit;
  text-decoration: none;
  transition: color 0.15s ease;
}

.login-meta-link:hover {
  color: var(--leon-ui-primary, #0ea5e9);
}

@media (max-width: 480px) {
  .login-lang {
    top: 14px;
    right: 14px;
  }

  .login-card {
    padding: 26px 20px 22px;
  }
}
</style>

<style>
.dark .login-page {
  background-color: #050b18;
  background-image:
    radial-gradient(ellipse 72% 54% at 80% 16%, rgba(14, 165, 233, 0.28), transparent 65%),
    radial-gradient(ellipse 62% 52% at 18% 84%, rgba(79, 70, 229, 0.24), transparent 65%),
    linear-gradient(135deg, #030712 0%, #071226 52%, #0a1b38 100%);
}

.dark .login-card {
  background-color: rgba(14, 23, 42, 0.56);
  background-image: var(--lp-glass-contrast-scrim);
  color: #f8fafc;
  border-color: rgba(186, 230, 253, 0.26);
  box-shadow:
    0 24px 64px rgba(2, 6, 23, 0.58),
    inset 0 1px 1px rgba(255, 255, 255, 0.30),
    inset 0 -1px 2px rgba(0, 0, 0, 0.48);
}

.dark .login-title {
  color: #f8fafc;
}

.dark .saved-accounts {
  border-top-color: rgba(255, 255, 255, 0.08);
}

.dark .saved-accounts-label,
.dark .saved-account-user,
.dark .login-meta {
  color: #94a3b8;
}

.dark .saved-account-item {
  border-color: rgba(255, 255, 255, 0.08);
}

.dark .saved-account-item:hover {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.16);
}
</style>
