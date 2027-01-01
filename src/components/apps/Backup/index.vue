<script setup lang="ts">
import { NAlert, NButton, NInput, useMessage } from 'naive-ui'
import { computed, nextTick, ref } from 'vue'
import { backupMessages } from './messages'
import { RestoreStatusUnknown, canVerifyBackupPassword, downloadBackup, restoreBackup, verifyBackup } from '@/api/system/backup'
import i18n, { t } from '@/locales'

const downloading = ref(false)
const restoring = ref(false)
const showConfirm = ref(false)
const acknowledged = ref(false)
const file = ref<File | null>(null)
const ms = useMessage()
const copy = computed(() => backupMessages[i18n.global.locale === 'en-US' ? 'en-US' : 'zh-CN'])
const secure = canVerifyBackupPassword()
const allowHttp = ref(false)
const needPassword = ref(false)
const verifying = ref(false)
const password = ref('')
const verificationPanel = ref<HTMLElement>()
const resultPanel = ref<HTMLElement>()
const unknown = ref(false)
const restored = ref<Awaited<ReturnType<typeof restoreBackup>>>()
const busy = computed(() => downloading.value || restoring.value || verifying.value || unknown.value || !!restored.value)
const canTransfer = computed(() => !busy.value && !needPassword.value && (secure || allowHttp.value))

async function checkRecent() {
  if (await verifyBackup())
    return true
  needPassword.value = true
  await nextTick()
  verificationPanel.value?.scrollIntoView({ block: 'nearest' })
  return false
}

function cancelVerification() {
  password.value = ''
  needPassword.value = false
}

async function onVerify() {
  if (busy.value || !password.value || !secure)
    return
  verifying.value = true
  try {
    const result = verifyBackup(password.value)
    password.value = ''
    if (await result) {
      cancelVerification()
      ms.success(copy.value.verified)
    }
  }
  catch (error) {
    ms.error(error instanceof Error ? error.message : t('common.failed'))
  }
  finally {
    verifying.value = false
  }
}

function reload() {
  window.location.reload()
}

async function onDownload() {
  if (!canTransfer.value)
    return
  downloading.value = true
  try {
    if (!await checkRecent())
      return
    await downloadBackup()
    ms.success(t('apps.backup.started'))
  }
  catch (error) {
    const message = error instanceof Error ? error.message : ''
    ms.error(message || t('common.failed'))
  }
  finally {
    downloading.value = false
    allowHttp.value = false
  }
}

function onFile(event: Event) {
  const input = event.target as HTMLInputElement
  file.value = input.files?.item(0) ?? null
  acknowledged.value = false
  showConfirm.value = false
}

function openConfirm() {
  if (!file.value || busy.value)
    return
  acknowledged.value = false
  showConfirm.value = true
}

function closeConfirm() {
  if (restoring.value)
    return
  showConfirm.value = false
  acknowledged.value = false
}

async function onRestore() {
  if (!file.value || !acknowledged.value || !canTransfer.value)
    return
  restoring.value = true
  try {
    if (!await checkRecent())
      return
    const result = await restoreBackup(file.value)
    showConfirm.value = false
    if (result.sessionCleanupPending || result.fileCleanupPending || result.settingsCleanupPending) {
      restored.value = result
      await nextTick()
      resultPanel.value?.scrollIntoView({ block: 'nearest' })
      return
    }
    ms.success(t('apps.backup.restored'))
    reload()
  }
  catch (error) {
    if (error instanceof RestoreStatusUnknown) {
      unknown.value = true
      showConfirm.value = false
      await nextTick()
      resultPanel.value?.scrollIntoView({ block: 'nearest' })
      return
    }
    const message = error instanceof Error ? error.message : ''
    ms.error(message || t('common.failed'))
  }
  finally {
    restoring.value = false
    allowHttp.value = false
  }
}
</script>

<template>
  <div class="p-3">
    <NAlert type="warning" :bordered="false" :title="$t('apps.backup.appName')">
      {{ $t('apps.backup.warning') }}
      <p class="mt-2">
        {{ copy.storage }}
      </p>
    </NAlert>
    <NAlert v-if="unknown || restored" class="mt-3" type="error" data-testid="backup-result" role="alert">
      <p ref="resultPanel">
        {{ unknown ? copy.unknown : copy.cleanup }}
      </p>
      <p v-if="restored?.sessionCleanupPending" class="mt-2">
        {{ copy.sessions }}
      </p>
      <p v-if="restored?.settingsCleanupPending" class="mt-2">
        {{ copy.settings }}
      </p>
      <p v-if="restored?.fileCleanupPending" class="mt-2">
        {{ copy.files }}
      </p>
      <NButton class="mt-3" @click="reload">
        {{ copy.reload }}
      </NButton>
    </NAlert>
    <NAlert v-else-if="!secure" class="mt-3" type="warning" data-testid="backup-transport-warning">
      {{ copy.insecure }}
      <label class="mt-2 flex items-center gap-2">
        <input v-model="allowHttp" type="checkbox" :disabled="busy">
        <span>{{ copy.allowHttp }}</span>
      </label>
    </NAlert>
    <div v-if="needPassword" ref="verificationPanel" class="mt-3" data-testid="backup-verification">
      <NAlert v-if="!secure" type="error">
        <p>{{ copy.secureRequired }}</p>
        <NButton class="mt-2" @click="cancelVerification">
          {{ $t('apps.backup.cancel') }}
        </NButton>
      </NAlert>
      <form v-else @submit.prevent="onVerify">
        <label for="backup-password">{{ copy.verify }}</label>
        <p class="my-2 text-sm">
          {{ copy.verifyHint }}
        </p>
        <NInput
          v-model:value="password"
          type="password"
          :disabled="verifying"
          :input-props="{ id: 'backup-password', autocomplete: 'current-password' }"
        />
        <div class="mt-2 flex flex-wrap gap-2">
          <NButton type="primary" attr-type="submit" :loading="verifying" :disabled="!password || busy">
            {{ copy.verify }}
          </NButton>
          <NButton :disabled="verifying" @click="cancelVerification">
            {{ $t('apps.backup.cancel') }}
          </NButton>
        </div>
      </form>
    </div>
    <div class="mt-3">
      <NButton
        type="primary"
        data-testid="backup-download"
        :loading="downloading"
        :disabled="!canTransfer"
        @click="onDownload"
      >
        {{ downloading ? $t('apps.backup.downloading') : $t('apps.backup.download') }}
      </NButton>
    </div>

    <NAlert class="mt-4" type="error" :bordered="false" :title="$t('apps.backup.restoreTitle')" data-testid="backup-restore-risk">
      {{ $t('apps.backup.restoreRisk') }}
    </NAlert>
    <div class="mt-3">
      <label class="block text-sm" for="backup-restore-file">{{ $t('apps.backup.choose') }}</label>
      <input
        id="backup-restore-file"
        class="mt-2 block w-full text-sm"
        data-testid="backup-restore-file"
        type="file"
        accept=".zip,application/zip"
        :disabled="busy"
        @change="onFile"
      >
      <p v-if="file" class="mt-2 text-sm break-all" data-testid="backup-restore-filename">
        {{ file.name }}
      </p>
      <NButton
        class="mt-3"
        type="error"
        data-testid="backup-restore-open"
        :disabled="!file || busy"
        @click="openConfirm"
      >
        {{ $t('apps.backup.restore') }}
      </NButton>
    </div>

    <div v-if="showConfirm" class="mt-3 rounded-lg border border-red-300 p-3" data-testid="backup-restore-confirm-panel">
      <p class="font-bold" data-testid="backup-restore-confirm-title">
        {{ $t('apps.backup.restoreConfirmTitle') }}
      </p>
      <p class="mt-2" data-testid="backup-restore-confirm-body">
        {{ $t('apps.backup.restoreConfirmBody') }}
      </p>
      <p v-if="file" class="mt-2 text-sm break-all">
        {{ file.name }}
      </p>
      <label class="mt-3 flex items-center gap-2" data-testid="backup-restore-ack">
        <input v-model="acknowledged" type="checkbox" :disabled="busy">
        <span>{{ $t('apps.backup.acknowledge') }}</span>
      </label>
      <div class="mt-3 flex gap-2">
        <NButton data-testid="backup-restore-cancel" :disabled="restoring" @click="closeConfirm">
          {{ $t('apps.backup.cancel') }}
        </NButton>
        <NButton
          type="error"
          data-testid="backup-restore-confirm"
          :disabled="!acknowledged || !canTransfer"
          :loading="restoring"
          @click="onRestore"
        >
          {{ restoring ? $t('apps.backup.restoring') : $t('apps.backup.confirmRestore') }}
        </NButton>
      </div>
    </div>
  </div>
</template>
