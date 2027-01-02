import { BrainCircuit, Check, ChevronDown, LoaderCircle, ShieldAlert, ShieldCheck } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { getState, saveSettings, setState, useStore } from '@/lib/store';
import { modelSelection, useModelOptions } from '@/lib/model-options';
import { effortLabel, permissionLabel } from '@/lib/providers';
import { persist, setHint } from '@/lib/sessions';
import { cn } from '@/lib/utils';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from './ui/select';

const trigger = 'composer-option flex items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent data-[state=open]:bg-accent data-[state=open]:text-foreground focus-visible:outline-2 focus-visible:outline-ring';
const item = 'flex items-center gap-2 rounded-lg px-3 py-2 min-h-10 text-sm outline-none data-highlighted:bg-accent';

// 只在展开菜单时读取当前 CLI 的能力，和设置页共用模型选择规则。
type Choice = 'model' | 'effort';

function ChoiceItems({ kind }: { kind: Choice }) {
  const provider = useStore(s => s.provider);
  const { model, effort } = useStore(s => s.settings);
  const { options, failed, retry } = useModelOptions();
  const { defaultModel, selectedModel, efforts } = modelSelection(options, model);
  const isModel = kind === 'model';
  const recommended = provider === 'antigravity' && (isModel ? defaultModel?.label
    : selectedModel?.defaultEffort && effortLabel(selectedModel.defaultEffort));
  const choices = isModel ? [...(options?.models ?? [])]
    : efforts.map(e => ({ id: e.id, label: effortLabel(e.id) === e.id ? e.label : effortLabel(e.id) }));
  if (isModel && model && !selectedModel && options) choices.push({ id: model, label: model });
  const choose = (value: string) => {
    const s = getState();
    if (s.provider !== provider || s.settings.model !== model || value === s.settings[kind]) return;
    const settings = isModel
      ? { ...s.settings, model: value, modelLabel: options?.models.find(m => m.id === value)?.label, effort: '' }
      : { ...s.settings, effort: value };
    const saved = saveSettings(s.boot, provider, settings);
    setState({ settings });
    persist();
    const hint = isModel ? '模型从下一条消息生效' + (effort ? '，思考强度已重置为默认' : '') : '思考强度从下一条消息生效';
    setHint(saved ? hint : '无法保存偏好，本次选择仅在当前页面生效。', !saved);
  };
  return <>
    <DropdownMenu.Label className="px-3 py-2 text-xs text-muted-foreground">
      <div className="font-medium text-foreground">{isModel ? '选择模型' : '思考强度'}</div>
      {!isModel && <div className="mt-1 truncate">{selectedModel?.label || model || 'CLI 默认模型'}</div>}
    </DropdownMenu.Label>
    <DropdownMenu.Separator className="my-1 h-px bg-border" />
    <DropdownMenu.RadioGroup value={(isModel ? model : effort) || ''} onValueChange={choose}>
      {[{ id: '', label: 'CLI 默认' + (recommended ? '（' + recommended + '）' : '') }, ...choices].map(e => (
        <DropdownMenu.RadioItem key={e.id} value={e.id} data-model={isModel ? e.id : undefined} data-effort={isModel ? undefined : e.id}
          className={cn(item, 'cursor-pointer justify-between data-[state=checked]:text-primary')}>
          <span className="break-all">{e.label}</span>
          <DropdownMenu.ItemIndicator><Check size={16} /></DropdownMenu.ItemIndicator>
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
    {failed ? <DropdownMenu.Item className={cn(item, 'text-primary')} onSelect={event => {
      event.preventDefault();
      retry();
    }}>读取失败，点此重试</DropdownMenu.Item>
      : !options ? <div role="status" className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />正在读取{isModel ? '模型' : '可选档位'}…
      </div> : !choices.length && <p className="px-3 py-2 text-xs text-muted-foreground">
        {isModel ? '当前 CLI 未返回模型列表。' : '当前模型没有可选的思考强度。'}
      </p>}
    {isModel && <>
      <DropdownMenu.Separator className="my-1 h-px bg-border" />
      <DropdownMenu.Item className={cn(item, 'cursor-pointer text-muted-foreground')}
        onSelect={() => setState({ settingsOpen: true })}>手动输入模型 ID…</DropdownMenu.Item>
    </>}
  </>;
}

function ChoiceMenu({ kind, label }: { kind: Choice; label: string }) {
  const isModel = kind === 'model';
  const title = (isModel ? '选择模型 · ' : '思考强度 · ') + label;
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger type="button" className={cn(trigger, isModel ? 'min-w-0 text-foreground' : 'shrink-0')}
      data-model-trigger={isModel || undefined} data-effort-trigger={!isModel || undefined} title={title} aria-label={title}>
      {!isModel && <BrainCircuit className="option-icon size-4 shrink-0" />}
      <span className="truncate">{!isModel && <span className="effort-title">思考 </span>}{label}</span>
      <ChevronDown className="option-chevron size-3 opacity-60 shrink-0" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content side="top" align="start" sideOffset={6} collisionPadding={8}
        className={cn('z-50 max-w-[calc(100vw-1rem)] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 shadow-lg text-popover-foreground', isModel ? 'w-72' : 'w-56')}>
        <ChoiceItems kind={kind} />
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}

export function ComposerOptions() {
  const provider = useStore(s => s.provider);
  const boot = useStore(s => s.boot);
  const mode = useStore(s => s.mode);
  const { model, modelLabel, effort } = useStore(s => s.settings);
  const modes = boot?.providers?.find(p => p.id === provider)?.permissionModes ?? boot?.permissionModes ?? [];
  const full = mode === 'bypassPermissions' || mode === 'projectFull';
  const Shield = full ? ShieldAlert : ShieldCheck;
  return (
    <div className="composer-options flex items-center min-w-0 gap-0.5">
      {boot?.modelOptions && <>
        <ChoiceMenu key={'model:' + provider} kind="model" label={model ? modelLabel || model : '默认模型'} />
        <ChoiceMenu key={'effort:' + provider + model} kind="effort" label={effort ? effortLabel(effort) : '默认'} />
      </>}
      <Select disabled={!boot || !modes.length} value={mode} onValueChange={value => {
        if (!modes.includes(value)) return;
        setState({ mode: value, modeUserSet: true });
        persist();
        setHint(value === 'projectFull' ? '下一条消息起，项目内的沙箱命令将自动执行' : '权限模式从下一条消息生效');
      }}>
        <SelectTrigger data-permission aria-label={'权限模式 · ' + permissionLabel(provider, mode)}
          title={permissionLabel(provider, mode, true)}
          className={cn(trigger, 'border-none shadow-none bg-transparent dark:bg-transparent shrink-0 [&>svg:last-child]:size-3',
            full && 'text-amber')}>
          <Shield className="option-icon size-4 shrink-0" />
          <SelectValue />
        </SelectTrigger>
        <SelectContent side="top" position="popper" align="start" collisionPadding={8} className="rounded-xl min-w-40">
          <SelectGroup>
            <SelectLabel>权限模式</SelectLabel>
            {modes.map(m => (
              <SelectItem key={m} value={m} title={permissionLabel(provider, m, true)} className="min-h-10 px-3 pr-8">
                {permissionLabel(provider, m)}
              </SelectItem>
            ))}
          </SelectGroup>
          {modes.includes('projectFull') && <p className="max-w-56 border-t px-3 py-2 text-xs leading-5 text-muted-foreground">
            项目完全权限允许读写项目并自动执行明确标记为沙箱内的命令。沙箱外的请求会被拒绝，并可能中断本轮。
          </p>}
        </SelectContent>
      </Select>
    </div>
  );
}
