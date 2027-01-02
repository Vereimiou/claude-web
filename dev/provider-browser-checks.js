'use strict';
const assert = require('node:assert/strict');

// 在目录选择测试的 375px 页面继续。真实点击选择 CLI，刷新后从服务端转录接回。
module.exports = async function providerChecks({ send, evaluate, click, typeIn, waitFor, project }) {
  const state = 'window.__cw.useStore.getState()';
  const find = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const button = label => '[...document.querySelectorAll("[role=dialog] button")].find(b => b.textContent.trim() === "' + label + '")';
  const dialog = find('[data-slot=dialog-content]');
  const idle = state + '.status === "idle"';
  const model = find('#model-select');
  const effort = find('#effort');
  const settings = find('header button[title^="设置（"]');
  const changeModel = async id => {
    const option = find('[role=menuitemradio][data-model="' + id + '"]');
    await click(find('.composer [data-model-trigger]'));
    await waitFor('!!' + find('[role=menuitemradio][data-model]:not([data-model=""])') + ' && !!' + option, '输入栏打开模型列表');
    await click(option);
    await waitFor('!' + option + ' && ' + state + '.settings.model === ' + JSON.stringify(id), '输入栏选择模型 ' + id);
    assert.equal(await evaluate(state + '.settings.effort'), '');
  };
  const changeEffort = async level => {
    const trigger = find('.composer [data-effort-trigger]');
    const option = find('[role=menuitemradio][data-effort="' + level + '"]');
    await click(trigger);
    await waitFor('!!' + option + ' && !' + option + '.closest("[role=menu]").getAnimations().length', '输入栏打开思考强度');
    await click(option);
    await waitFor('!' + option + ' && ' + state + '.settings.effort === ' + JSON.stringify(level), '输入栏选择强度 ' + level);
  };
  const quota = async (provider, details, summary = '') => {
    const trigger = find('header [data-quota="' + provider + '"]');
    await waitFor(trigger + '?.textContent.includes("额度' + summary + '")', provider + ' 顶栏额度');
    await click(trigger);
    await waitFor(dialog + '?.innerText.includes("更新于") && !' + dialog + '.getAnimations().length', '额度明细');
    const content = await evaluate(dialog + '.innerText');
    for (const detail of details) assert.ok(content.includes(detail), '缺少额度字段 ' + detail);
    assert.ok(await evaluate(dialog + '.scrollWidth <= ' + dialog + '.clientWidth + 1'));
    await click(button('刷新'));
    await waitFor('!!' + button('刷新') + ' && !' + button('刷新') + '.disabled', '刷新完成');
    await click(find('[role="dialog"] [data-slot="dialog-close"]'));
    await waitFor('!' + dialog, '关闭额度明细');
  };
  const checkIcon = async provider => {
    const icon = find('header img[data-provider-icon="' + provider + '"]');
    await waitFor(icon + '?.naturalWidth > 0 && document.querySelector(\'link[rel="icon"]\').href.endsWith("/cli/'
      + provider + '.svg")', '页签与顶栏图标同步为 ' + provider);
  };
  const openSettings = async (trigger = settings) => {
    await click(trigger);
    await waitFor(effort + '?.options.length === 3 && !' + dialog + '.getAnimations().length', '加载模型与强度');
    assert.ok(await evaluate(dialog + '.scrollWidth <= ' + dialog + '.clientWidth + 1'));
    assert.deepEqual(await evaluate('[...' + effort + '.options].map(o => o.value)'), ['', 'low', 'high']);
  };
  const choose = async (element, value) => {
    // 原生 select 的弹出层不属于页面 DOM，通过控件本身选择，触发浏览器的两种事件。
    assert.equal(await evaluate(`(() => {
      const el = ${element};
      if (el.disabled) return false;
      el.value = ${JSON.stringify(value)};
      if (el.selectedIndex < 0) return false;
      for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
      return true;
    })()`), true, '选择 ' + value);
    await waitFor(element + '.value === ' + JSON.stringify(value), '选中 ' + value);
  };
  const saveSettings = async (modelId, level) => {
    await click(button('保存'));
    await waitFor('!' + dialog + ' && ' + state + '.settings.model === ' + JSON.stringify(modelId)
      + ' && ' + state + '.settings.effort === ' + JSON.stringify(level), '保存模型和思考强度');
  };
  const create = async provider => {
    if (!await evaluate('!!document.querySelector("aside")')) {
      await click(find('button[title="会话列表"]'));
      await waitFor('!!document.querySelector("aside") && !document.querySelector("aside").getAnimations().length', '展开手机侧栏');
    }
    await click(find('aside button[title="新建对话"]'));
    const choice = find('[data-provider="' + provider + '"]');
    await waitFor(choice + '?.disabled === false && !' + dialog + '.getAnimations().length', '新建对话的 CLI 选项');
    for (const name of ['claude', 'codex', 'antigravity']) {
      await waitFor(find('[data-provider="' + name + '"] img[data-provider-icon="' + name + '"]') + '?.naturalWidth > 0', name + ' 图标');
    }
    assert.ok(await evaluate(dialog + '.scrollWidth <= ' + dialog + '.clientWidth + 1'));
    await click(choice);
    await waitFor(choice + '?.getAttribute("aria-pressed") === "true"', '选中 ' + provider);
    await click(button('开始'));
    await waitFor('!' + dialog + ' && ' + state + '.provider === "' + provider + '"', '进入 ' + provider);
    await checkIcon(provider);
    assert.equal(await evaluate(state + '.mode'), 'manual');
    assert.equal(await evaluate(state + '.settings.model'), '');
    assert.equal(await evaluate(state + '.settings.effort'), '');
  };
  const submit = async text => {
    await typeIn('main textarea', text);
    const btn = find('button[title="发送"]');
    await waitFor(btn + '?.disabled === false', '可发送 ' + text);
    await click(btn);
    await waitFor(idle + ' && document.querySelector("main").innerText.includes("收到：' + text + '")', text);
    const blocks = await evaluate(state + '.messages.at(-1).blocks');
    assert.deepEqual(blocks.map(b => b.type), ['thinking', 'tool_use', 'text']);
    assert.equal(blocks[1].result, '测试输出');
    assert.equal(blocks[2].text, '收到：' + text);
  };
  const previousModel = await evaluate(state + '.modelId');
  for (const [modelId, summary] of [['claude-opus-4-6', '0%'], ['sonnet', '9%'], ['haiku', '25%'], ['custom', '']]) {
    await evaluate('window.__cw.useStore.setState({modelId:' + JSON.stringify(modelId) + '})');
    await waitFor(find('[data-quota="claude"]') + '?.textContent === "额度' + summary + '"', modelId + ' 适用的最低剩余额度');
  }
  await quota('claude', ['77%', '25%', 'Opus', 'Sonnet', '重置']);
  await evaluate('window.__cw.useStore.setState({modelId:' + JSON.stringify(previousModel) + '})');
  await create('codex');
  for (const width of [320, 375, 430, 375]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 812, deviceScaleFactor: 1, mobile: true });
    await waitFor('document.documentElement.clientWidth === ' + width, '手机输入栏 ' + width);
    assert.ok(await evaluate(`(() => {
      const bar = document.querySelector('.composer-actions');
      const buttons = [...bar.querySelectorAll('button[data-model-trigger],button[data-effort-trigger],button[data-permission],button[title=发送]')];
      return bar.scrollWidth <= bar.clientWidth + 1 && buttons.length === 4
        && buttons.every(b => b.offsetHeight >= 40 && b.offsetWidth >= 40 && b.getBoundingClientRect().right <= innerWidth);
    })()`), '输入栏宽度 ' + width);
  }
  await typeIn('main textarea', '选择档位时保留草稿');
  await changeEffort('low');
  await changeModel('mock-codex');
  assert.equal(await evaluate('document.querySelector("main textarea").value'), '选择档位时保留草稿');
  await changeModel('');
  await typeIn('main textarea', '');
  await quota('codex', ['5 小时', '87%', '7 天', '65%', '19.5', '重置'], '65%');
  await changeEffort('high');
  await submit('手机 Codex');
  assert.equal(await evaluate(state + '.modelId'), 'mock-codex');
  assert.equal(await evaluate(state + '.activeEffort'), 'high');
  const id = await evaluate(state + '.sessionId');
  assert.ok(id.startsWith('codex:'));
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor('!!document.querySelector("aside") && ' + settings + '.offsetWidth > 0', '切回桌面');
  await openSettings();
  assert.equal(await evaluate('!!document.querySelector("#extra-args")'), false);
  await click(find('#model'));
  await send('Input.insertText', { text: 'codex-test-model' });
  await waitFor('document.querySelector("#model")?.value === "codex-test-model"', '输入 Codex 模型');
  assert.ok(await evaluate(effort + '.disabled'), '未知型号不沿用默认型号的档位');
  await saveSettings('codex-test-model', '');
  await create('antigravity');
  await quota('antigravity', ['Gemini', '62%', '40%', 'Claude / GPT', '0%', '8 / 10 次']);
  console.log('✅ 手机与桌面均可查看当前 CLI 的剩余额度、周期、重置时间并手动刷新');
  await openSettings();
  await choose(effort, 'high');
  await choose(model, 'mock-basic');
  await waitFor(effort + '.disabled && ' + effort + '.value === ""', '不支持强度的模型清空并禁用强度');
  await choose(model, 'mock-pro');
  assert.equal(await evaluate(find('#model') + '.value'), 'mock-pro');
  await choose(effort, 'high');
  await saveSettings('mock-pro', 'high');
  await submit('桌面 Antigravity');
  const agyId = await evaluate(state + '.sessionId');
  assert.equal(await evaluate(state + '.modelId'), 'mock-pro');
  assert.equal(await evaluate(state + '.activeEffort'), 'high');
  const previous = await evaluate('performance.timeOrigin');
  await send('Page.reload');
  await waitFor(() => evaluate('performance.timeOrigin !== ' + previous + ' && ' + state + '.provider === "antigravity" && '
    + state + '.messages.length === 2 && ' + state + '.procAlive').catch(() => false), '刷新恢复 Antigravity');
  assert.equal(await evaluate(state + '.contextWindow'), 8192);
  assert.equal(await evaluate(state + '.activeEffort'), 'high');
  await openSettings();
  assert.deepEqual(await evaluate('[' + model + '.value, ' + effort + '.value]'), ['mock-pro', 'high']);
  await click(button('取消'));
  await waitFor('!' + dialog, '从设置返回聊天');
  await changeEffort('low');
  assert.equal(await evaluate(state + '.activeEffort'), 'high', '正在使用的强度保留到下一轮');
  await submit('再次对话');
  assert.equal(await evaluate(state + '.sessionId'), agyId);
  assert.equal(await evaluate(state + '.activeEffort'), 'low');
  console.log('✅ 手机和桌面可选模型和思考强度，按模型限制档位，刷新保留选择，下一轮在原会话生效');
  const resume = find('[data-turn-stopped] button');
  await evaluate("window.__cw.send('模拟取消')");
  await waitFor(idle + ' && !!' + resume, '停止原因及手动继续入口');
  const stoppedCount = await evaluate(state + '.messages.length');
  const stoppedAt = await evaluate('performance.timeOrigin');
  await send('Page.reload');
  await waitFor(() => evaluate('performance.timeOrigin !== ' + stoppedAt + ' && !!' + resume
    + ' && ' + state + '.messages.length === ' + stoppedCount).catch(() => false), '重载后保留停止原因，未自动发送');
  await typeIn('main textarea', '暂存，不要发出');
  await click(resume);
  await waitFor(idle + ' && ' + state + '.messages.at(-1)?.blocks?.at(-1)?.text.startsWith("收到：请从中断处继续")',
    '点击后才接续当前会话');
  assert.equal(await evaluate(state + '.messages.length'), stoppedCount + 2);
  assert.equal(await evaluate(state + '.sessionId'), agyId);
  assert.equal(await evaluate('document.querySelector("main textarea").value'), '暂存，不要发出');
  assert.equal(await evaluate('!!' + resume), false);
  await typeIn('main textarea', '');
  console.log('✅ 中断原因在刷新后可见，手动续接不重复发出任务，保留输入框草稿');
  const row = find('[data-session-id="' + id + '"] button[title="手机 Codex"]');
  await waitFor(row + '?.innerText.includes("Codex")', '侧栏的 CLI 名称');
  assert.ok(await evaluate(row + '.querySelector(\'[data-provider-icon="codex"]\')?.naturalWidth > 0'));
  await click(row);
  await waitFor(state + '.provider === "codex" && ' + state + '.procAlive', '重新打开 Codex');
  await checkIcon('codex');
  assert.equal(await evaluate(state + '.settings.model'), 'codex-test-model');
  assert.equal(await evaluate(state + '.settings.effort'), '');
  await submit('恢复模型');
  assert.equal(await evaluate(state + '.sessionId'), id);
  assert.equal(await evaluate(state + '.modelId'), 'codex-test-model');
  console.log('✅ 手机和桌面可选两种 CLI，流式正文不重复，刷新与切换会话恢复各自的模型、工具和历史');
  await click(find('aside button[title="新建对话"]'));
  await waitFor('!!' + dialog + ' && !' + dialog + '.getAnimations().length', '选择终端会话');
  await click(button('终端会话'));
  const terminal = '[...document.querySelectorAll("[role=dialog] button")].find(b => b.textContent.includes("终端测试"))';
  await waitFor('!!' + terminal, '终端列表');
  await click(terminal);
  await waitFor('!' + dialog + ' && ' + state + '.sessionId === "codex:terminal" && document.querySelector("main").innerText.includes("终端回复")', '导入终端记录');
  assert.equal(await evaluate(state + '.messages.length'), 2);
  await submit('从终端继续');
  assert.equal(await evaluate(state + '.messages.length'), 4);
  console.log('✅ 网页可主动导入终端会话并在原会话继续');

  const card = find('[data-approval-id]');
  const deny = find('[data-approval-decision="deny"]');
  const cwd = await evaluate(state + '.cwd');
  for (const kind of ['子目录', '相同', '未知']) {
    await evaluate(`window.__cw.send('目录审批${kind}')`);
    await waitFor(card + '?.innerText.includes("命令目录")', '显示命令目录');
    const approvalId = await evaluate(card + '.dataset.approvalId');
    const expected = kind === '未知' ? 'CLI 未提供' : kind === '相同' ? cwd : require('node:path').join(cwd, 'child');
    for (const width of [1440, 375]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 820, deviceScaleFactor: 1, mobile: width === 375 });
      if (width === 375) {
        await evaluate('window.__cw.reconnect(true)');
        await waitFor(card + '?.dataset.approvalId === ' + JSON.stringify(approvalId), '重连保留原审批');
      }
      const visible = await evaluate(card + '.innerText');
      assert.ok(visible.includes(expected), visible);
      assert.equal(visible.includes('会话目录'), kind !== '相同');
      if (kind !== '相同') assert.ok(visible.includes(cwd));
      assert.ok(await evaluate(card + '.scrollWidth <= ' + card + '.clientWidth + 1'));
    }
    await waitFor(deny + '?.disabled === false', '审批按钮可用');
    await click(deny);
    await waitFor(idle + ' && !' + card, '拒绝命令');
  }
  console.log('✅ 桌面和手机重连后区分命令与会话目录，缺失时明确标为未提供');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitFor('!!document.querySelector("aside")', '切回桌面');
  await click(find('aside button[title="新建对话"]'));
  await waitFor(find('[data-provider="antigravity"]') + '?.disabled === false && !' + dialog + '.getAnimations().length', '切换到 Antigravity');
  await click(find('[data-provider="antigravity"]'));
  await click(button('开始'));
  await waitFor('!' + dialog + ' && ' + state + '.provider === "antigravity"', '进入无图片支持的对话');
  await evaluate(`window.__cw.send('保留这条图文', [{ id: 'draft', mediaType: 'image/png', data: document.createElement('canvas').toDataURL().split(',')[1] }])`);
  await waitFor(state + '.sendIssues.at(-1)?.reason.includes("不支持图片")', '图片能力不足提示');
  assert.ok(await evaluate(`(s => s.drafts[s.chatId] === '保留这条图文' && s.draftImages[s.chatId]?.length === 1
    && !s.messages.some(m => m.role === 'user'))(${state})`));
  console.log('✅ 不支持图片时保留原图文草稿，移除未投递的用户气泡');
  await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 1, mobile: true });
  await click(find('header button[title="切换项目"]'));
  const desktop = '[...document.querySelectorAll("[data-project-id]")].find(b => b.textContent.includes("桌面示例项目"))';
  await waitFor('!!' + desktop + ' && !' + dialog + '.getAnimations().length', '手机选择桌面项目');
  await typeIn('input[aria-label="搜索项目"]', '桌面示例');
  assert.ok(await evaluate(dialog + '.scrollWidth <= ' + dialog + '.clientWidth + 1'));
  await click(desktop);
  await waitFor('!!' + terminal, '所选项目的历史');
  await click(terminal);
  await waitFor('!' + dialog + ' && ' + state + '.sessionId === "antigravity:terminal"', '从项目打开历史');
  assert.equal(await evaluate(state + '.cwd'), project);
  await submit('项目中继续');
  await click(find('header button[title="切换项目"]'));
  await waitFor('!!' + desktop + ' && !' + dialog + '.getAnimations().length', '再次切换项目');
  await click(desktop);
  await waitFor('!!' + button('新建对话'), '在项目中新建');
  await click(button('新建对话'));
  await waitFor('!' + dialog + ' && !' + state + '.sessionId', '独立新对话');
  assert.equal(await evaluate(state + '.cwd'), project);
  console.log('✅ 手机端从顶栏搜索桌面项目、继续历史会话并在该项目新建对话');
  await typeIn('main textarea', '请检查引用');
  await click(find('header button[title="项目文件"]'));
  await waitFor('!!' + button('文章') + ' && !' + dialog + '.getAnimations().length', '打开项目文件');
  await click(button('文章'));
  await waitFor('!!' + button('论文.tex'), '查看项目子目录');
  await click(button('论文.tex'));
  await waitFor(dialog + '?.querySelector("pre")?.innerText.includes("手机文件预览")', '读取文件预览');
  assert.equal(await evaluate('!!window.injected'), false);
  assert.equal(await evaluate(dialog + '.querySelector("a[download]").download'), '论文.tex');
  assert.ok(await evaluate(dialog + '.scrollWidth <= ' + dialog + '.clientWidth + 1'));
  await click(find('[aria-label="返回上级目录"]'));
  await waitFor('!!' + button('论文.tex'), '文件预览返回子目录');
  await click(button('论文.tex'));
  await waitFor('!!' + button('引用到对话'), '可引用文件');
  await click(button('引用到对话'));
  await waitFor('!' + dialog, '引用后回到草稿');
  assert.equal(await evaluate('document.querySelector("main textarea").value'), '请检查引用\n项目文件 "文章/论文.tex" ');
  assert.equal(await evaluate(state + '.sessionId'), null);
  console.log('✅ 手机浏览项目文件、预览纯文本、返回目录并引用相对路径，未自动发送');

  // 使用真实磁盘的临时文件和 Windows / POSIX 文件 URI，无需向 CLI 再发一条消息。
  const uri = require('node:url').pathToFileURL(require('node:path').join(project, '文章', '论文.tex')).href;
  const content = '[论文](' + uri + '#L2) ![插图](./文章/图%201.svg) [越界](../private.md) '
    + '[网站](https://example.org/) [无效](javascript:alert) [相对路径](文章/论文.tex) '
    + '[图表](文章/图表.pdf) [损坏文件](文章/损坏.pdf)';
  await evaluate('window.__cw.useStore.setState({messages:[{key:988,role:"assistant",blocks:[{type:"text",text:'
    + JSON.stringify(content) + '}]}]});true');
  const link = name => '[...document.querySelectorAll("main [data-file-link]")].find(b=>b.textContent==="' + name + '")';
  const pane = find('[data-preview-panel]');
  const closePane = find('[data-preview-panel] [aria-label="关闭预览"]');
  await waitFor('!!' + link('论文'), '文件 URI 渲染为预览按钮');
  assert.equal(await evaluate('document.querySelectorAll("main .md a").length'), 1);
  assert.equal(await evaluate('document.querySelector("main .md a").href'), 'https://example.org/');
  await click(link('论文'));
  await waitFor(pane + '?.querySelector("mark")?.textContent === "定位第二行" && !' + pane + '.getAnimations().length', '手机定位文件行');
  assert.ok(await evaluate(pane + '.getBoundingClientRect().right <= innerWidth + 1 && !!' + dialog));
  await click(closePane);
  await waitFor('!' + pane, '回到手机会话');
  const canvas = find('[data-preview-panel] canvas');
  const pixel = channel => '(c=>!!c && c.clientWidth > 0 && c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data['
    + channel + '] > 225 && c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data[1]<30)(' + canvas + ')';
  await click(link('图表'));
  await waitFor(pixel(0), '手机显示 PDF 首页红色色块');
  assert.ok(await evaluate('!document.querySelector("[data-preview-panel] iframe") && ' + pane + '.scrollWidth <= ' + pane + '.clientWidth + 1'));
  await click(find('[data-preview-panel] [aria-label=下一页]'));
  await waitFor(pixel(2), 'PDF 翻页后显示蓝色色块');
  const fitted = await evaluate(canvas + '.clientWidth');
  await click(find('[data-preview-panel] [aria-label=放大]'));
  await waitFor(pixel(2) + ' && ' + canvas + '.clientWidth > ' + fitted, 'PDF 放大后重新渲染');
  await click(find('[data-preview-panel] [aria-label=适应宽度]'));
  await waitFor(pixel(2) + ' && ' + canvas + '.clientWidth === ' + fitted, 'PDF 恢复适宽');
  await click(closePane);
  await waitFor('!' + pane, '关闭手机 PDF 预览');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await waitFor('innerWidth===1280 && !!document.querySelector("aside")', '桌面会话');
  await click(link('损坏文件'));
  await waitFor(pane + '?.querySelector("[role=alert]")?.innerText.includes("无法预览")', '损坏的 PDF 有明确错误提示');
  assert.ok(await evaluate('!!' + pane + '.querySelector("[download]")'));
  await click(link('图表'));
  await waitFor(pixel(0) + ' && ' + canvas + '.clientWidth > ' + fitted, '桌面分栏显示 PDF 第一页');
  console.log('✅ PDF 在手机和桌面实际绘制，翻页、缩放和错误回退正常');
  await click(link('相对路径'));
  await waitFor(pane + '?.querySelector("pre")?.innerText.includes("手机文件预览")', '打开右侧预览');
  assert.ok(await evaluate('!' + dialog + ' && document.querySelector("main").getBoundingClientRect().right <= '
    + pane + '.getBoundingClientRect().left + 1 && ' + pane + '.getBoundingClientRect().right <= innerWidth + 1'));
  await click(link('插图'));
  await waitFor(pane + '?.querySelector("img")?.naturalWidth === 100', '分栏内切换到含空格的 SVG 路径');
  assert.equal(await evaluate('!!window.injected || !!document.querySelector("[data-preview-panel] script")'), false);
  await click(find('[aria-label=放大]'));
  await waitFor(pane + '?.innerText.includes("150%")', '放大图片');
  await click(link('越界'));
  await waitFor(pane + '?.innerText.includes("项目以外")', '明确提示项目外的路径不可读');
  assert.equal(await evaluate('document.querySelectorAll("[data-preview-panel]").length'), 1);
  assert.equal(await evaluate('document.querySelector("main textarea").value'), '请检查引用\n项目文件 "文章/论文.tex" ');
  await click(link('论文'));
  await waitFor('!!' + pane + '?.querySelector("mark")', '恢复文件预览');
  await evaluate('window.__cw.useStore.setState({chatId:"n:next-project"});true');
  await waitFor('!' + pane, '会话切换后自动关闭旧预览');
  console.log('✅ 点击会话文件链接按行预览，宽屏并排、手机抽屉、图片缩放和项目边界正常');

  // 模拟仅共享一条桌面会话的文件接口。Markdown 使用文件 URI，轮播内使用 Windows 盘符。
  const artifactId = '00000000-0000-4000-8000-000000000001';
  const dir = 'C:/Users/demo/.gemini/antigravity/brain/' + artifactId + '/';
  const page = '# 报告\n\n````carousel\n![图一](' + dir + 'a.png)\n<!-- slide -->\n![图二](' + dir + 'b.png)\n````';
  const sample = '[预览](file:///' + dir + 'demo.md) [未分享](file:///' + dir + 'private.md)';
  await evaluate(`(() => {
    const store = window.__cw.useStore;
    const scope = { id: '${artifactId}', files: ['demo.md', 'a.png', 'b.png'] };
    store.setState({sessionId: 'antigravity:desktop-${artifactId}-123', boot: {...store.getState().boot,
      sharedProject: 'demo', home: 'C:/Users/demo', defaultCwd: 'C:/Users/demo/project', desktopArtifacts: scope},
      messages: [{key:989,role:'assistant',blocks:[{type:'text',text:${JSON.stringify(sample)}}]}]});
    const original = window.fetch;
    window.fetch = async (url, opts) => {
      if (url !== '/api/project-files') return original(url, opts);
      const { file, artifact, parts } = JSON.parse(opts.body);
      if (artifact !== scope.id || parts.length || !scope.files.includes(file)) return new Response(null, {status:403});
      if (file === 'demo.md') return new Response(${JSON.stringify(page)});
      const canvas = document.createElement('canvas');
      canvas.width = file === 'a.png' ? 80 : 120;
      return new Response(await new Promise(resolve => canvas.toBlob(resolve)));
    };
  })()`);
  const slide = find('[data-preview-panel] figure img');
  await waitFor('!!' + link('预览'), '显示会话文件按钮');
  await click(link('预览'));
  await waitFor(slide + '?.naturalWidth === 80', '会话 Markdown 中的第一张图片');
  assert.equal(await evaluate('!!' + find('[aria-label="返回上级目录"]')), false);
  await click(find('[data-preview-panel] [aria-label="下一张"]'));
  await waitFor(slide + '?.naturalWidth === 120 && ' + slide + '.alt === "图二"', '轮播切换图片与说明');
  await click(link('未分享'));
  await waitFor(pane + '?.innerText.includes("项目以外")', '拒绝该会话中未指定的文件');
  console.log('✅ 指定的桌面会话文件可以预览 Markdown 轮播图，目录和未分享文件保持私有');
};
