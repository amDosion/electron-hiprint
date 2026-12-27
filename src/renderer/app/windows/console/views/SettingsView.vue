<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ElButton,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElOption,
  ElRadio,
  ElRadioGroup,
  ElSelect,
  ElSwitch,
} from 'element-plus'
import { QuestionFilled } from '@element-plus/icons-vue'
import type { FormInstance } from 'element-plus'
import { requireBridge } from '@/shared/bridge'
import {
  DEFAULTS,
  SETTING_TABS,
  inflateFormData,
  serializeFormData,
} from './settings-form-model'
import type { FormItem, SetFormData } from './settings-form-model'

// Electron preload 桥接（src/preload/console.js，合并桥）。缺失即在窗口初始化期抛错（说明未经正确 preload 加载）。
const ipc = requireBridge(window.hiprintSet, 'hiprintSet', 'preload/console.js')

const router = useRouter()
const route = useRoute()

const formRef = ref<FormInstance>()
const printerList = ref<Array<Record<string, unknown>>>([])
const formData = reactive<SetFormData>({
  ...DEFAULTS,
  ...inflateFormData(ipc.store),
})

const tabs = SETTING_TABS
const setTab = computed(() => String(route.meta.settingsTab || 'basicSet'))
const activeTab = computed(() => tabs.find((tab) => tab.name === setTab.value) || tabs[0])

// 配置驱动的 <component :is> 不会被模板解析器自动转换；必须传入真实组件引用。
// 集中维护这张表，既保留设置视图的懒加载，也避免恢复全量 Element Plus 注册。
const FIELD_COMPONENTS = {
  button: ElButton,
  input: ElInput,
  inputNumber: ElInputNumber,
  option: ElOption,
  radio: ElRadio,
  radioGroup: ElRadioGroup,
  select: ElSelect,
  switch: ElSwitch,
} as const

function handleTest(): void {
  formRef.value?.validate((valid) => {
    if (valid) {
      ipc.send('testTransit', {
        url: formData.transitUrl,
        token: formData.transitToken,
      })
    }
  })
}

let cancelDirectory: (() => void) | undefined
function chooseDirectory(type: string): void {
  if (cancelDirectory) return
  const title = {
    pdfPath: '选择 PDF 缓存路径',
    exportDirectoryPath: '选择共享导出目录',
  }[type]
  cancelDirectory = ipc.once('openDialog', (_event, result) => {
    cancelDirectory = undefined
    const r = (result ?? {}) as { canceled?: boolean; filePaths?: string[] }
    if (!r.canceled && r.filePaths && r.filePaths[0]) {
      formData[type] = r.filePaths[0]
    }
  })
  ipc.send('showOpenDialog', {
    title,
    defaultPath: formData[type],
    properties: ['openDirectory'],
  })
}

function openDirectory(type: string): void {
  if (formData[type]) {
    ipc.send('openDirectory', formData[type])
  }
}

function submit(): void {
  formRef.value?.validate((valid) => {
    if (valid) {
      ipc.send('setConfig', serializeFormData(formData))
    }
  })
}

function close(): void {
  // 统一窗口内：返回上一路由，不再关闭独立设置窗口
  router.back()
}

function getPrintersList(): void {
  ipc.send('getPrintersList')
}

const formItems = computed<FormItem[]>(() => [
    {
      label: '端口设置',
      span: 12,
      prop: 'port',
      is: FIELD_COMPONENTS.inputNumber,
      attrs: {
        min: 10000,
        max: 65535,
        controls: false,
        placeholder: '请输入10000-65535之间的端口号(17521)',
      },
      display: setTab.value === 'basicSet',
      rules: [{ required: true, message: '端口号不能为空', trigger: 'blur' }],
    },
    {
      label: 'TOKEN 设置',
      span: 12,
      prop: 'token',
      is: FIELD_COMPONENTS.input,
      attrs: { type: 'password', showPassword: true, minlength: 5, maxlength: 32, placeholder: '请输入5-32个字符作为TOKEN' },
      display: setTab.value === 'basicSet',
      rules: [{ min: 5, max: 32, message: '只能输入5-32个字符作为TOKEN', trigger: 'blur' }],
    },
    {
      label: '别名',
      prop: 'nickName',
      is: FIELD_COMPONENTS.input,
      attrs: { placeholder: '请输入便于识别的别名' },
      tips: '方便识别的友好名称',
      display: setTab.value === 'basicSet',
    },
    {
      label: 'PDF 缓存路径',
      prop: 'pdfPath',
      is: FIELD_COMPONENTS.input,
      tips: '系统运行过程中的临时 PDF 存储路径',
      attrs: { readonly: true },
      event: { click: () => openDirectory('pdfPath') },
      span: 18,
      display: setTab.value === 'basicSet',
    },
    {
      label: '　',
      is: FIELD_COMPONENTS.button,
      event: { click: () => chooseDirectory('pdfPath') },
      content: '选择',
      span: 6,
      display: setTab.value === 'basicSet',
    },
    {
      label: '连接中转代理服务(node-hiprint-transit)',
      prop: 'connectTransit',
      is: FIELD_COMPONENTS.switch,
      tips: '通过中转代理可以实现云打印，摆脱局域网限制',
      display: setTab.value === 'transitSet',
    },
    {
      label: '服务器地址',
      prop: 'transitUrl',
      is: FIELD_COMPONENTS.input,
      attrs: { placeholder: '请输入中转服务地址' },
      display: setTab.value === 'transitSet' && formData.connectTransit,
      rules: [{ required: true, message: '中转服务器地址不能为空', trigger: 'blur' }],
    },
    {
      label: '服务器 TOKEN',
      prop: 'transitToken',
      is: FIELD_COMPONENTS.input,
      attrs: { type: 'password', showPassword: true, minlength: 5, maxlength: 32, placeholder: '请输入中转服务 TOKEN' },
      span: 18,
      display: setTab.value === 'transitSet' && formData.connectTransit,
      rules: [{ required: true, message: '中转服务 Token 不能为空', trigger: 'blur' }],
    },
    {
      label: '　',
      is: FIELD_COMPONENTS.button,
      event: { click: handleTest },
      content: '测试连接',
      span: 6,
      display: setTab.value === 'transitSet' && formData.connectTransit,
    },
    {
      section: '启动与运行',
      label: '开机启动',
      prop: 'openAtLogin',
      is: FIELD_COMPONENTS.switch,
      tips: '请注意杀毒软件拦截',
      span: 12,
      display: setTab.value === 'advancedSet',
    },
    {
      label: '静默启动',
      prop: 'openAsHidden',
      is: FIELD_COMPONENTS.switch,
      tips: '启动后不显示主窗口，收起到托盘',
      span: 12,
      display: setTab.value === 'advancedSet',
    },
    {
      section: '打印设置',
      label: '默认打印机',
      prop: 'defaultPrinter',
      is: FIELD_COMPONENTS.select,
      tips: '打印任务未指定打印机时将优先使用该打印机',
      optionIs: FIELD_COMPONENTS.option,
      attrs: { clearable: true },
      options: printerList.value,
      display: setTab.value === 'advancedSet',
    },
    {
      label: '允许远程查询本会话打印状态',
      prop: 'allowRemotePrintStatus',
      is: FIELD_COMPONENTS.switch,
      tips: '默认关闭；开启后中转端也只能查询当前授权连接自己下发的新版任务，不包含本机历史',
      display: setTab.value === 'advancedSet',
    },
    {
      section: '共享导出',
      label: '启用共享导出目录',
      prop: 'exportDirectoryEnabled',
      is: FIELD_COMPONENTS.switch,
      tips: '允许 Web 端通过中转把文件导出到本机授权目录',
      span: 12,
      display: setTab.value === 'advancedSet',
    },
    {
      label: '导出目录名称',
      prop: 'exportDirectoryDisplayName',
      is: FIELD_COMPONENTS.input,
      tips: '仅向 Web 端显示这个名称，不暴露真实路径',
      attrs: { placeholder: '例如：仓库导出目录' },
      span: 12,
      display: setTab.value === 'advancedSet' && formData.exportDirectoryEnabled,
    },
    {
      label: '共享导出目录',
      prop: 'exportDirectoryPath',
      is: FIELD_COMPONENTS.input,
      tips: '文件只允许写入这个目录下，不能由 Web 端指定其他路径',
      attrs: { readonly: true },
      event: { click: () => openDirectory('exportDirectoryPath') },
      span: 18,
      display: setTab.value === 'advancedSet' && formData.exportDirectoryEnabled,
      rules: [{ required: true, message: '共享导出目录不能为空', trigger: 'blur' }],
    },
    {
      label: '　',
      is: FIELD_COMPONENTS.button,
      event: { click: () => chooseDirectory('exportDirectoryPath') },
      content: '选择',
      span: 6,
      display: setTab.value === 'advancedSet' && formData.exportDirectoryEnabled,
    },
    {
      label: '单文件上限(MB)',
      prop: 'exportDirectoryMaxMb',
      is: FIELD_COMPONENTS.inputNumber,
      attrs: { min: 1, max: 200, controls: false },
      span: 12,
      display: setTab.value === 'advancedSet' && formData.exportDirectoryEnabled,
    },
    {
      label: '允许扩展名',
      prop: 'exportDirectoryAllowedExtensions',
      is: FIELD_COMPONENTS.input,
      tips: '逗号分隔，例如 .pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.png,.zip',
      attrs: { placeholder: '.pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.png,.zip' },
      span: 12,
      display: setTab.value === 'advancedSet' && formData.exportDirectoryEnabled,
    },
    {
      label: '重名处理',
      prop: 'exportDirectoryConflictPolicy',
      is: FIELD_COMPONENTS.select,
      optionIs: FIELD_COMPONENTS.option,
      options: [
        { label: '自动重命名', value: 'rename' },
        { label: '直接失败', value: 'fail' },
        { label: '覆盖原文件', value: 'overwrite' },
      ],
      display: setTab.value === 'advancedSet' && formData.exportDirectoryEnabled,
    },
    {
      section: '系统与窗口',
      label: '禁用 GPU',
      prop: 'disabledGpu',
      is: FIELD_COMPONENTS.switch,
      tips: '可能优化字体模糊问题',
      span: 12,
      display: setTab.value === 'advancedSet',
    },
    {
      label: '允许通知',
      prop: 'allowNotify',
      is: FIELD_COMPONENTS.switch,
      span: 12,
      display: setTab.value === 'advancedSet',
    },
    {
      label: '关闭主窗口动作',
      prop: 'closeType',
      is: FIELD_COMPONENTS.radioGroup,
      optionIs: FIELD_COMPONENTS.radio,
      options: [
        { value: 'tray', border: true, content: '最小化到托盘' },
        { value: 'quit', border: true, content: '退出程序' },
      ],
      display: setTab.value === 'advancedSet',
    },
])

const rules = computed<Record<string, unknown[]>>(() => {
  const obj: Record<string, unknown[]> = {}
  formItems.value.forEach(({ prop, rules: itemRules }) => {
    if (prop && Array.isArray(itemRules)) {
      obj[prop] = itemRules
    }
  })
  return obj
})

// 等价于原 created：注册事件 + 初始化（formData 已在上方用快照初始化）+ 拉取打印机列表
const stopPrinters = ipc.on('getPrintersList', (_event, printers) => {
  printerList.value = Array.isArray(printers) ? (printers as Array<Record<string, unknown>>) : []
})

// 测试连接结果：主进程回传后用应用内统一风格的 ElMessage 提示（替代 OS 原生对话框）。
// 顶层注册一次，避免每次点击「测试连接」叠加监听器。
const stopTransit = ipc.on('testTransitResult', (_event, result) => {
  const r = (result ?? {}) as { type?: string; message?: string }
  const isSuccess = r.type === 'success'
  ElMessage({
    type: isSuccess ? 'success' : 'error',
    message: r.message || (isSuccess ? '连接成功！' : '连接失败'),
    duration: 3000,
  })
})

getPrintersList()

onBeforeUnmount(() => {
  stopPrinters()
  stopTransit()
  cancelDirectory?.()
})
</script>

<template>
  <div class="cv-settings">
    <section class="settings-content">
      <header class="settings-header">
        <h1 class="page-title">{{ activeTab.label }}</h1>
        <p>{{ activeTab.description }}</p>
      </header>
      <el-form ref="formRef" :model="formData" :rules="rules" class="panel" label-position="top">
        <div :key="setTab" class="settings-fields">
        <el-row :gutter="20">
          <template v-for="(item, index) in formItems" :key="item.prop || index">
            <el-col v-if="item.section && item.display" :span="24"><h2>{{ item.section }}</h2></el-col>
            <el-col v-if="item.display !== false" :span="item.span || 24" :class="{ paired: item.span === 18, action: !item.prop }">
              <el-form-item :label="item.label" :prop="item.prop" :class="{ toggle: item.is === FIELD_COMPONENTS.switch }">
                <template #label>
                  <el-tooltip v-if="item.tips" :content="item.tips" placement="top-start">
                    <span tabindex="0">{{ item.label }} <el-icon class="el-icon-question"><QuestionFilled /></el-icon></span>
                  </el-tooltip>
                  <span v-else>{{ item.label }}</span>
                </template>
                <component
                  v-if="item.optionIs"
                  :is="item.is"
                  v-model="formData[item.prop as string]"
                  v-bind="item.attrs"
                  v-on="item.event"
                >
                  <component
                    v-for="(option, oi) in item.options"
                    :is="item.optionIs"
                    :key="oi"
                    v-bind="option"
                  >
                    {{ option.content || option.label || option.value }}
                  </component>
                </component>
                <component
                  v-else-if="item.prop"
                  :is="item.is"
                  v-model="formData[item.prop as string]"
                  v-bind="item.attrs"
                  v-on="item.event"
                >
                  {{ item.content }}
                </component>
                <component v-else :is="item.is" v-bind="item.attrs" v-on="item.event">
                  {{ item.content }}
                </component>
              </el-form-item>
            </el-col>
          </template>
        </el-row>
        </div>
        <footer class="settings-actions">
          <el-button @click="close">关闭</el-button>
          <el-button type="primary" @click="submit">应用</el-button>
        </footer>
      </el-form>
    </section>
  </div>
</template>

<style>
.cv-settings, .settings-content { height: 100%; }
.settings-content, .cv-settings .el-form { display: flex; flex-direction: column; min-height: 0; }
.settings-header { display: flex; align-items: baseline; gap: 14px; }
.settings-header p { margin: 0; color: var(--c-text-2); font-size: 13px; }
.cv-settings .el-form {
  --el-color-primary: var(--c-brand);
  --el-border-radius-base: var(--r-ctrl);
  --el-border-color: var(--control-edge);
  --el-text-color-placeholder: var(--c-text-3);
  --el-component-size: var(--control-height);
}
.settings-fields { padding: 18px 20px 0; overflow: auto; }
.settings-fields h2 { margin: 0 0 12px; font-size: 14px; color: var(--c-brand); }
.settings-fields .el-col:not(:first-child) h2 { padding-top: 14px; border-top: 1px solid var(--c-border); }
.settings-fields .paired { flex: 0 0 calc(100% - 124px); max-width: none; }
.cv-settings .el-button { height: var(--control-height); }
.settings-fields .el-input__wrapper:has(input[readonly]) { background: #f6f8fc; }
.settings-fields .action { flex: 0 0 124px; max-width: none; }
.settings-fields .action .el-button { width: 100%; color: var(--c-brand); border-color: #b6c7f7; background: var(--c-brand-soft); }
.settings-fields .action .el-button:hover { border-color: var(--c-brand); }
.settings-fields .el-form-item .el-form-item__label { margin: 0 0 6px; padding: 0; font-size: 13px; color: var(--c-text); }
.settings-fields .el-icon-question { vertical-align: middle; color: var(--c-text-3); }
.settings-fields .toggle { display: flex; align-items: center; justify-content: space-between; }
.settings-fields .toggle .el-form-item__label { margin: 0; }
.settings-fields .toggle .el-form-item__content { flex: none; }
.settings-fields .el-input-number { width: 100%; }
.settings-fields .el-input-number .el-input__inner { text-align: left; }
.settings-fields .el-input__inner[readonly] { font-family: var(--font-mono); cursor: pointer; }
.settings-fields :is(.el-input__wrapper, .el-select__wrapper) {
  min-height: var(--control-height);
  box-sizing: border-box;
  border-radius: var(--r-ctrl);
  box-shadow: var(--control-ring);
}
.settings-fields :is(.el-input__wrapper, .el-select__wrapper):hover { box-shadow: 0 0 0 1px #8193ad inset; }
.settings-fields :is(.el-input__wrapper, .el-select__wrapper):is(.is-focus,.is-focused,:focus-within) { box-shadow: var(--focus-ring); }
.settings-fields .is-error .el-input__wrapper { box-shadow: 0 0 0 1px var(--c-danger) inset; }
.settings-fields .el-radio-group { gap: 10px; }
.settings-fields .el-radio.is-bordered { margin: 0; }
.settings-fields .el-radio.is-checked { background: var(--c-brand-soft); }
.settings-actions { display: flex; justify-content: flex-end; padding: 12px 20px; border-top: 1px solid var(--c-border); }
.settings-actions .el-button { min-width: 92px; }
</style>
