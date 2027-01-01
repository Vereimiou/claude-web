import { useEffect, useState } from 'react';
import { api } from './api';
import { useStore } from './store';

type Option = { id: string; label: string };
type Efforts = { efforts?: Option[]; defaultEffort?: string };
type ModelOptions = Efforts & { models: (Option & Efforts)[]; currentModel?: string };

export function useModelOptions() {
  const enabled = useStore(s => !!s.boot?.modelOptions);
  const provider = useStore(s => s.provider);
  const [options, setOptions] = useState<ModelOptions>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // 每次打开只查询一次，输入模型 ID 时无需逐字启动 CLI。
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void api<ModelOptions>('/api/cli/models', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider }),
      signal: controller.signal,
    }).then(data => {
      if (!Array.isArray(data?.models)) throw new Error('模型列表格式无效');
      if (!controller.signal.aborted) setOptions(data);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [enabled, provider, attempt]);

  return { enabled, options, failed, retry: () => { setFailed(false); setAttempt(n => n + 1); } };
}

export function modelSelection(options: ModelOptions | undefined, modelId: string) {
  const defaultModel = options?.models.find(m => m.id === options.currentModel);
  const selectedModel = modelId ? options?.models.find(m => m.id === modelId) : defaultModel;
  const efforts = selectedModel?.efforts ?? (modelId ? [] : options?.efforts ?? []);
  return { defaultModel, selectedModel, efforts };
}
