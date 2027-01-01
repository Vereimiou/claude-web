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
function EffortItems() {
  const provider = useStore(s => s.provider);
  const { model, effort } = useStore(s => s.settings);
  const { options, failed, retry } = useModelOptions();
  const { selectedModel, efforts } = modelSelection(options, model);
  const recommended = provider === 'antigravity' && selectedModel?.defaultEffort;
  const choose = (value: string) => {
    const s = getState();
    if (s.provider !== provider || s.settings.model !== model || value === s.settings.effort) return;
    const settings = { ...s.settings, effort: value };
    const saved = saveSettings(s.boot, provider, settings);
    setState({ settings });
    persist();
    setHint(saved ? '思考强度从下一条消息生效' : '无法保存偏好，本次选择仅在当前页面生效。', !saved);
  };
  return <>
    <DropdownMenu.Label className="px-3 py-2 text-xs text-muted-foreground">
      <div className="font-medium text-foreground">思考强度</div>
      <div className="mt-1 truncate">{selectedModel?.label || model || 'CLI 默认模型'}</div>
    </DropdownMenu.Label>
    <DropdownMenu.Separator className="my-1 h-px bg-border" />
    <DropdownMenu.RadioGroup value={effort || ''} onValueChange={choose}>
      {[{ id: '', label: 'CLI 默认' + (recommended ? '（' + effortLabel(recommended) + '）' : '') }, ...efforts].map(e => (
        <DropdownMenu.RadioItem key={e.id} value={e.id} data-effort={e.id}
          className={cn(item, 'cursor-pointer justify-between data-[state=checked]:text-primary')}>
          <span>{effortLabel(e.id) === e.id ? e.label : effortLabel(e.id)}</span>
          <DropdownMenu.ItemIndicator><Check size={16} /></DropdownMenu.ItemIndicator>
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
    {failed ? <DropdownMenu.Item className={cn(item, 'text-primary')} onSelect={event => {
      event.preventDefault();
      retry();
    }}>读取失败，点此重试</DropdownMenu.Item>
      : !options ? <div role="status" className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />读取可选档位…
      </div> : !efforts.length && <p className="px-3 py-2 text-xs text-muted-foreground">当前模型没有可选的思考强度。</p>}
  </>;
}

export function ComposerOptions() {
  const provider = useStore(s => s.provider);
  const boot = useStore(s => s.boot);
  const mode = useStore(s => s.mode);
  const effort = useStore(s => s.settings.effort);
  const label = effort ? effortLabel(effort) : '默认';
  const modes = boot?.providers?.find(p => p.id === provider)?.permissionModes ?? boot?.permissionModes ?? [];
  const Shield = mode === 'bypassPermissions' ? ShieldAlert : ShieldCheck;
  return (
    <div className="composer-options flex items-center min-w-0 gap-0.5">
      {boot?.modelOptions && <DropdownMenu.Root key={provider}>
        <DropdownMenu.Trigger type="button" className={trigger} data-effort-trigger
          title={'思考强度 · ' + label} aria-label={'思考强度 · ' + label}>
          <BrainCircuit className="option-icon size-4 shrink-0" />
          <span className="truncate"><span className="effort-title">思考 </span>{label}</span>
          <ChevronDown className="option-chevron size-3 opacity-60 shrink-0" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content side="top" align="start" sideOffset={6} collisionPadding={8}
            className="z-50 w-56 max-w-[calc(100vw-1rem)] max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-1 shadow-lg text-popover-foreground">
            <EffortItems />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>}
      <Select disabled={!boot || !modes.length} value={mode} onValueChange={value => {
        if (!modes.includes(value)) return;
        setState({ mode: value, modeUserSet: true });
        persist();
        setHint('权限模式从下一条消息生效');
      }}>
        <SelectTrigger data-permission aria-label={'权限模式 · ' + permissionLabel(provider, mode)}
          title={permissionLabel(provider, mode, true)}
          className={cn(trigger, 'border-none shadow-none bg-transparent dark:bg-transparent min-w-0 [&>svg:last-child]:size-3',
            mode === 'bypassPermissions' && 'text-amber')}>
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
        </SelectContent>
      </Select>
    </div>
  );
}
