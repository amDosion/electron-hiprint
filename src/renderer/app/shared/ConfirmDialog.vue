<script setup lang="ts">
// Shared destructive-action dialog. The Electron Chromium native modal makes the
// background inert; parents still own visibility, deletion and database receipts.
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'

const props = withDefaults(defineProps<{
  visible: boolean
  title?: string
  message?: string
  confirmText?: string
  cancelText?: string
  busy?: boolean
  destructive?: boolean
}>(), {
  title: '提示',
  message: '',
  confirmText: '确定',
  cancelText: '取消',
  busy: false,
  destructive: false,
})
const emit = defineEmits<{ confirm: []; cancel: [] }>()
const dialog = ref<HTMLDialogElement>()
const panel = ref<HTMLDivElement>()
const cancelButton = ref<HTMLButtonElement>()
const confirmButton = ref<HTMLButtonElement>()
const labelId = useId()
const messageId = useId()
let opener: HTMLElement | null = null
let alive = true
let submitted = false

function restoreFocus() {
  const target = opener
  opener = null
  if (target?.isConnected && !target.matches(':disabled')) target.focus({ preventScroll: true })
}
watch(() => props.visible, async visible => {
  submitted = false
  if (!visible) {
    dialog.value?.close()
    await nextTick()
    if (alive && !props.visible) restoreFocus()
    return
  }
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  await nextTick()
  if (!alive || !props.visible || !dialog.value) return
  if (!dialog.value.open) dialog.value.showModal()
  ;(props.busy ? panel.value : cancelButton.value)?.focus({ preventScroll: true })
}, { immediate: true })

watch(() => props.busy, async busy => {
  if (!busy) submitted = false
  await nextTick()
  if (!alive || !props.visible || !dialog.value?.open) return
  ;(busy ? panel.value : cancelButton.value)?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  alive = false
  if (dialog.value?.open) dialog.value.close()
  restoreFocus()
})
function cancel() {
  if (props.visible && !props.busy && !submitted) emit('cancel')
}
async function confirm() {
  if (!props.visible || props.busy || submitted) return
  submitted = true
  emit('confirm')
  // Double clicks in the same turn must not beat a parent's reactive busy prop.
  await nextTick()
  if (alive && !props.busy) submitted = false
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancel()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    const next = props.busy ? panel.value :
      document.activeElement === cancelButton.value ? confirmButton.value : cancelButton.value
    next?.focus({ preventScroll: true })
  }
}
</script>

<template>
  <dialog v-if="visible" ref="dialog" class="cd-mask" role="dialog" aria-modal="true"
    :aria-labelledby="labelId" :aria-describedby="messageId" :aria-busy="busy"
    @keydown="keydown" @cancel.prevent="cancel" @click.self="cancel">
    <div ref="panel" class="cd-box" tabindex="-1">
      <div :id="labelId" class="cd-title">{{ title }}</div>
      <div :id="messageId" class="cd-body">{{ message }}</div>
      <div class="cd-actions">
        <button ref="cancelButton" class="cd-btn" type="button" :disabled="busy" autofocus @click="cancel">{{ cancelText }}</button>
        <button ref="confirmButton" class="cd-btn cd-btn-primary" :class="{ 'cd-btn-danger': destructive }" type="button" :disabled="busy" @click="confirm">
          {{ confirmText }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
/* 自包含调色板（不依赖宿主窗口的 --pl-* / --sl-* token），与两窗确认浮层观感一致。 */
.cd-mask {
  padding: 0; margin: 0; border: 0;
  width: 100vw; height: 100vh; max-width: none; max-height: none;
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  z-index: 100;
}

.cd-mask:not([open]) { display: none; }
.cd-mask::backdrop { background: rgba(26, 34, 51, 0.32); }
.cd-box {
  width: 320px;
  max-width: calc(100vw - 48px);
  background: #ffffff;
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(26, 34, 51, 0.22);
  padding: 18px 20px 16px;
  box-sizing: border-box;
  font-family: 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif;
}

.cd-title {
  font-size: 15px;
  font-weight: 700;
  color: #1a2233;
  text-align: center;
  margin-bottom: 12px;
}

.cd-body {
  font-size: 13px;
  color: #5b6472;
  text-align: center;
  margin-bottom: 18px;
}

.cd-actions {
  display: flex;
  justify-content: center;
  gap: 12px;
}

.cd-btn {
  height: 30px;
  padding: 0 16px;
  border-radius: 8px;
  border: 1px solid #e6e9f0;
  background: #ffffff;
  color: #5b6472;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, filter 0.15s ease;
}

.cd-btn:focus-visible, .cd-box:focus-visible { outline: 2px solid #3358e0; outline-offset: 2px; }
.cd-btn:disabled { opacity: .6; cursor: wait; }
.cd-btn:hover {
  border-color: #c5cbd8;
}

.cd-btn-primary {
  background: linear-gradient(135deg, #4f7bff 0%, #3358e0 100%);
  border: none;
  color: #fff;
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(51, 88, 224, 0.25);
}

.cd-btn-primary:hover {
  filter: brightness(1.06);
}

.cd-btn-primary:active {
  filter: brightness(0.96);
}
/* Do not make deletion look like the recommended primary action. */
.cd-btn-danger {
  background: #fff7f7;
  border: 1px solid #b42335;
  color: #a61b2d;
  box-shadow: none;
}
.cd-btn-danger:hover:not(:disabled) { background: #ffeaed; filter: none; }
</style>
