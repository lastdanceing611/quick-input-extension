// 快捷输入 v2.2
// 本次修复：
// 1. 标点、空格、换行、表情插入后变成 &nbsp; &amp; &quot; 等 HTML 实体的问题
// 2. 菜单标题里的 & 被当成助记符吞掉、导致标点显示不全的问题
// 3. emoji 截断时被切成半个字符、显示成乱码的问题
// 4. 重试菜单 id 解析出 NaN、插入 "undefined" 的问题
// 5. 删除 MV3 下必然失效的 keep-alive / getBackgroundPage 死代码
// 6. 菜单重建并发竞争导致 "Cannot find menu item with id qr-root" 的问题

const defaultList = [
  "非常感谢楼主的分享!谢谢",
  "坐等小白鼠的说 - - ",
  "没图没真相，纯支持下了",
  "看起来很不错哦，收了",
  "我就看看，飘过~~",
  "拒绝伸手党，回复个~",
  "潜力贴留名，字数补丁.字数加强补丁...",
  "不明真相的围观群众",
  "虽然不知道LZ在说什么但是感觉很厉害的样子～"
];

const MENU_ROOT = 'qr-root';
const MAX_TITLE = 20;

// 菜单标题：换行压成空格，按码点截断（不会切断 emoji），& 转义成 && 才显示成 &
function toMenuTitle(text) {
  const flat = String(text).replace(/[\r\n\t]+/g, ' ');
  const chars = Array.from(flat);
  let short = chars.length > MAX_TITLE
    ? chars.slice(0, MAX_TITLE - 1).join('') + '…'
    : chars.join('');
  if (!short.trim()) short = '（空白）';
  return short.replace(/&/g, '&&');
}

function createMenu(opts) {
  return new Promise((resolve, reject) => {
    chrome.contextMenus.create(opts, () => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message || String(err)));
      else resolve();
    });
  });
}

function removeAllMenus() {
  return new Promise(resolve => {
    try {
      chrome.contextMenus.removeAll(() => resolve());
    } catch (e) {
      resolve();
    }
  });
}

async function loadList() {
  const data = await chrome.storage.local.get('saucelist');
  return Array.isArray(data.saucelist) ? data.saucelist : defaultList;
}

// 父菜单不存在时 create 会报 "Cannot find menu item with id qr-root"，
// 这种错误要往上抛，让整体重建重来一次；单项数据问题则忽略继续
async function buildChildren(list) {
  for (let i = 0; i < list.length; i++) {
    const text = list[i];
    if (typeof text !== 'string' || !text.trim()) continue;
    try {
      await createMenu({
        id: 'qr-' + i,
        parentId: MENU_ROOT,
        title: toMenuTitle(text),
        contexts: ['editable']
      });
    } catch (e) {
      if (/Cannot find menu item/i.test(e.message)) throw e;
      console.error('菜单项创建失败 #' + i, e);
    }
  }
}

async function doRebuild() {
  const list = await loadList();
  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    await removeAllMenus();
    try {
      await createMenu({ id: MENU_ROOT, title: '快捷输入', contexts: ['editable'] });
      await buildChildren(list);
      return;
    } catch (e) {
      lastError = e;
      // duplicate 说明 removeAll 还没落地，稍等再清一次
      await new Promise(r => setTimeout(r, 80));
    }
  }
  console.error('菜单重建失败', lastError);
}

// 所有重建走同一条串行链，并发调用只保留一次执行，杜绝 removeAll 与 create 交错
let chain = Promise.resolve();
let scheduled = false;

function rebuildMenu() {
  if (scheduled) return chain;
  scheduled = true;
  chain = chain.then(async () => {
    scheduled = false;
    await doRebuild();
  }).catch(e => {
    scheduled = false;
    console.error('菜单重建异常', e);
  });
  return chain;
}

// 注入到页面执行：纯字符串插入，不走 innerHTML，标点/空格/emoji 原样进去
function pasteIntoPage(text) {
  const el = document.activeElement;
  if (!el) return false;

  const tag = el.tagName;
  const isField = tag === 'INPUT' || tag === 'TEXTAREA';
  const isCE = el.isContentEditable === true;
  if (!isField && !isCE) return false;

  try { el.focus(); } catch (e) {}

  if (isField) {
    const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    let setter = null;
    try { setter = Object.getOwnPropertyDescriptor(proto, 'value').set; } catch (e) {}

    const old = el.value == null ? '' : String(el.value);
    let start = old.length;
    let end = old.length;
    try {
      if (typeof el.selectionStart === 'number') start = el.selectionStart;
      if (typeof el.selectionEnd === 'number') end = el.selectionEnd;
    } catch (e) {}

    const next = old.slice(0, start) + text + old.slice(end);
    // 用原型上的 setter 赋值，React/Vue 的受控组件才认得住这次修改
    if (setter) setter.call(el, next);
    else el.value = next;

    try { el.setSelectionRange(start + text.length, start + text.length); } catch (e) {}
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  // contenteditable：交给浏览器原生输入通道，换行会转成正常段落/换行符
  let done = false;
  try { done = document.execCommand('insertText', false, text); } catch (e) { done = false; }

  if (!done) {
    const sel = window.getSelection();
    if (!sel) return false;
    let range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    el.dispatchEvent(new InputEvent('input', {
      bubbles: true, inputType: 'insertText', data: text
    }));
  }
  return true;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const m = /^qr-(\d+)$/.exec(String(info.menuItemId || ''));
  if (!m || !tab || !tab.id) return;

  const list = await loadList();
  const text = list[Number(m[1])];
  if (typeof text !== 'string' || !text) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: pasteIntoPage,
      args: [text]
    });
  } catch (e) {
    console.error('插入失败', e);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  (async () => {
    const data = await chrome.storage.local.get('saucelist');
    if (!Array.isArray(data.saucelist)) {
      await chrome.storage.local.set({ saucelist: defaultList });
    }
  })().catch(e => console.error(e)).finally(() => rebuildMenu());
});

chrome.runtime.onStartup.addListener(() => { rebuildMenu(); });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.saucelist) rebuildMenu();
});

// service worker 每次启动都整体重建一次：
// 重新加载扩展后旧菜单可能还挂在浏览器里，id 对不上，不重建就会点了没反应
rebuildMenu();
