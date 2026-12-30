// 快捷输入 v2.4 设置页
// 支持：就地编辑、删除、一键随机改写（插空格/换标点/挂表情，语义不变）
// 存纯文本、渲染纯文本，标点/空格/换行/emoji 原样保存

const STORAGE_KEY = 'saucelist';

// 旧版用 innerHTML 存内容，历史词条里可能留着 &nbsp; &amp; &quot; 这类实体。
// 这里做一次解码迁移，解码后写回。textarea 的内容是 RCDATA，只解实体、不执行脚本。
const probe = document.createElement('textarea');
function decodeEntities(text) {
  if (!/&(?:nbsp|amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/.test(text)) return text;
  probe.innerHTML = text;
  return probe.value.replace(/\u00a0/g, ' ');
}

function normalize(text) {
  return String(text).replace(/\u00a0/g, ' ');
}

// ---------- 随机改写 ----------

// 全角/半角互换，中文里都读得通，肉眼看不出是同一串
const PUNCT_MAP = {
  '，': ['，', ','],
  '。': ['。', '.'],
  '？': ['？', '?'],
  '！': ['！', '!'],
  '；': ['；', ';'],
  '：': ['：', ':'],
  '、': ['、', '，'],
  '“': ['“', '"'],
  '”': ['”', '"'],
  '（': ['（', '('],
  '）': ['）', ')']
};

const EMOJIS = ['😊', '😄', '🙂', '😉', '👍', '🙏', '✨', '🌟', '💯', '🔥', '🌸', '☕', '🎉', '😃', '😌'];

const PUNCT_RE = /[，。？！；：、（）“”‘’《》【】…—~～,.?!;:()"'\[\]]/;
const isPunct = c => PUNCT_RE.test(c);
const isSpace = c => /\s/.test(c);

/**
 * 生成变体：随机在字间插空格、随机把标点换成全/半角、长句补一个逗号、末尾挂 1~2 个表情。
 * 不做同音字替换、不删词，保证对方读起来意思完全一样。
 * 返回 null 表示内容含链接，跳过改写（免得把 URL 拆坏）。
 */
function jitterText(input) {
  const src = String(input);
  if (/https?:\/\//i.test(src)) return null;
  if (!src.trim()) return src;

  const base = Array.from(src);
  const out = [];
  let changed = 0;

  // 先把原文自带的空格随机换成一个逗号：只落在词边界，绝不拆词
  const origSpaces = [];
  base.forEach((c, i) => { if (c === ' ') origSpaces.push(i); });
  if (origSpaces.length && base.length >= 10 && Math.random() < 0.5) {
    base[origSpaces[Math.floor(Math.random() * origSpaces.length)]] = '，';
    changed++;
  }

  let gap = 99;

  for (let i = 0; i < base.length; i++) {
    const ch = base[i];
    const alts = PUNCT_MAP[ch];
    const c = (alts && Math.random() < 0.55)
      ? alts[Math.floor(Math.random() * alts.length)]
      : ch;
    if (c !== ch) changed++;
    out.push(c);

    gap++;
    const next = base[i + 1];
    if (!next) continue;
    if (isSpace(c) || isSpace(next) || isPunct(c) || isPunct(next)) {
      gap = 0;
      continue;
    }
    // 英文单词、数字内部不拆，免得养出 "iP hone" 这种断词
    if (/[A-Za-z0-9]/.test(c) && /[A-Za-z0-9]/.test(next)) continue;
    // 两个空格之间至少隔两个字，避免整句碎成一片
    if (gap < 3) continue;

    if (Math.random() < 0.18) {
      out.push(' ');
      changed++;
      gap = 0;
    }
  }

  let result = (out.join('').replace(/ {2,}/g, ' ')).trimEnd();

  // 末尾挂表情，放在标点后面，紧贴句尾
  if (Math.random() < 0.62) {
    const n = Math.random() < 0.65 ? 1 : 2;
    const picked = [];
    while (picked.length < n) {
      const e = EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
      if (!picked.includes(e)) picked.push(e);
    }
    const emo = picked.join('');
    const lastCh = Array.from(result).pop() || '';
    result = (isPunct(lastCh) || isSpace(lastCh)) ? result + emo : result + ' ' + emo;
    changed++;
  }

  // 兜底：一次都没改动时，末尾挂一个表情，比硬插空格安全（不会落到标点旁边）
  if (changed === 0) {
    const e = EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
    const lastCh = Array.from(result).pop() || '';
    result = (isPunct(lastCh) || isSpace(lastCh)) ? result + e : result + ' ' + e;
  }

  return result;
}

// ---------- 设置页 ----------

class QrManager {
  constructor() {
    this.list = [];
    this.editingIndex = -1;
    this.initElements();
    this.setupEventListeners();
    this.loadList();
    this.addVersionInfo();
  }

  initElements() {
    this.editor = document.getElementById('editor');
    this.placeholder = document.getElementById('placeholder');
    this.clearBtn = document.getElementById('clear-btn');
    this.addBtn = document.getElementById('add-btn');
    this.listContainer = document.getElementById('list-container');
  }

  setupEventListeners() {
    this.editor.addEventListener('input', this.handleEditorInput.bind(this));
    this.clearBtn.addEventListener('click', this.clearEditor.bind(this));
    this.addBtn.addEventListener('click', this.addItem.bind(this));
  }

  readEditor() {
    let text = this.editor.innerText;
    if (typeof text !== 'string') text = this.editor.textContent || '';
    text = normalize(text);
    return text.replace(/^\s*\n+/, '').replace(/\n+\s*$/, '');
  }

  async loadList() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    let list = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY].map(String) : [];

    let migrated = false;
    list = list.map(item => {
      const fixed = decodeEntities(item);
      if (fixed !== item) migrated = true;
      return fixed;
    });
    this.list = list;

    if (migrated) await this.saveList();

    this.renderList();
    this.handleEditorInput();
  }

  async saveList() {
    await chrome.storage.local.set({ [STORAGE_KEY]: this.list });
  }

  handleEditorInput() {
    const hasContent = this.readEditor().trim() !== '';
    this.placeholder.style.display = hasContent ? 'none' : 'block';
    this.clearBtn.style.visibility = hasContent ? 'visible' : 'hidden';
  }

  clearEditor() {
    this.editor.textContent = '';
    this.editor.focus();
    this.handleEditorInput();
  }

  async addItem() {
    const content = this.readEditor();
    if (!content.trim()) {
      this.editor.focus();
      return;
    }
    if (this.list.includes(content)) {
      alert('内容已存在！');
      return;
    }
    this.list.push(content);
    await this.saveList();
    this.renderList();
    this.clearEditor();
  }

  async deleteItem(index) {
    if (index < 0 || index >= this.list.length) return;
    const preview = this.list[index].replace(/\s+/g, ' ').slice(0, 30);
    if (!confirm('删除这条？\n\n' + preview)) return;

    this.list.splice(index, 1);
    if (this.editingIndex === index) this.editingIndex = -1;
    await this.saveList();
    this.renderList();
  }

  // 点骰子：生成变体后进编辑态预览，不直接覆盖原文
  rollVariant(li, index) {
    const variant = jitterText(this.list[index]);
    if (variant === null) {
      alert('这条含链接，跳过随机改写，免得把地址拆坏。');
      return;
    }
    this.enterEditMode(li, index, variant);
  }

  enterEditMode(li, index, preset) {
    if (this.editingIndex === index && li.querySelector('.edit-input')) return;
    this.editingIndex = index;

    const original = this.list[index];
    li.textContent = '';
    li.classList.add('editing');

    const ta = document.createElement('textarea');
    ta.className = 'edit-input';
    ta.value = (typeof preset === 'string') ? preset : original;
    ta.rows = Math.min(8, Math.max(2, ta.value.split('\n').length + 1));

    const actions = document.createElement('div');
    actions.className = 'edit-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'save-btn';
    saveBtn.textContent = '保存';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cancel-btn';
    cancelBtn.textContent = '取消';

    const rerollBtn = document.createElement('button');
    rerollBtn.type = 'button';
    rerollBtn.className = 'reroll-btn';
    rerollBtn.textContent = '🎲';
    rerollBtn.title = '再随机一次';

    actions.appendChild(saveBtn);
    actions.appendChild(cancelBtn);
    actions.appendChild(rerollBtn);

    li.appendChild(ta);
    li.appendChild(actions);

    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);

    const cancel = () => {
      this.editingIndex = -1;
      this.renderList();
    };

    const commit = async () => {
      const next = normalize(ta.value).replace(/^\s*\n+/, '').replace(/\n+\s*$/, '');
      if (!next.trim()) {
        alert('内容不能为空');
        ta.focus();
        return;
      }
      const dup = this.list.some((v, i) => i !== index && v === next);
      if (dup) {
        alert('内容已存在！');
        ta.focus();
        return;
      }
      this.list[index] = next;
      this.editingIndex = -1;
      await this.saveList();
      this.renderList();
    };

    saveBtn.addEventListener('click', commit);
    cancelBtn.addEventListener('click', cancel);
    rerollBtn.addEventListener('click', () => {
      const v = jitterText(original);
      if (v === null) return;
      ta.value = v;
      ta.focus();
    });

    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        commit();
      }
    });
  }

  renderList() {
    this.listContainer.textContent = '';

    this.list.forEach((item, index) => {
      const li = document.createElement('li');
      li.dataset.index = index;

      const span = document.createElement('span');
      span.className = 'content';
      span.textContent = item;
      span.title = '双击编辑';
      span.style.whiteSpace = 'pre-wrap';
      span.style.wordBreak = 'break-word';
      span.style.flex = '1';
      span.style.minWidth = '0';
      span.addEventListener('dblclick', () => this.enterEditMode(li, index));

      const diceBtn = document.createElement('button');
      diceBtn.className = 'dice-btn';
      diceBtn.type = 'button';
      diceBtn.textContent = '🎲';
      diceBtn.title = '随机改写：插空格 / 换标点 / 挂表情';
      diceBtn.addEventListener('click', () => this.rollVariant(li, index));

      const editBtn = document.createElement('button');
      editBtn.className = 'edit-btn';
      editBtn.type = 'button';
      editBtn.textContent = '✎';
      editBtn.title = '编辑';
      editBtn.addEventListener('click', () => this.enterEditMode(li, index));

      const delBtn = document.createElement('button');
      delBtn.className = 'delete-btn';
      delBtn.type = 'button';
      delBtn.textContent = '×';
      delBtn.title = '删除';
      delBtn.addEventListener('click', () => this.deleteItem(index));

      li.appendChild(span);
      li.appendChild(diceBtn);
      li.appendChild(editBtn);
      li.appendChild(delBtn);
      this.listContainer.appendChild(li);
    });
  }

  addVersionInfo() {
    const versionBar = document.createElement('div');
    versionBar.style.position = 'fixed';
    versionBar.style.top = '15px';
    versionBar.style.right = '20px';
    versionBar.style.backgroundColor = '#f0f0f0';
    versionBar.style.padding = '8px 15px';
    versionBar.style.borderRadius = '15px';
    versionBar.style.boxShadow = '0 2px 6px rgba(0,0,0,0.1)';
    versionBar.style.color = '#666';
    versionBar.style.fontSize = '14px';
    versionBar.textContent = 'v2.4 | 作者：yuensui';
    document.body.appendChild(versionBar);
  }
}

new QrManager();
