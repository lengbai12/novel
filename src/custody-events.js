export const KINDS = ['holds', 'use', 'give', 'take', 'lose', 'retrieve', 'gap'];

export const EXTRACT_SYSTEM = `你是小说事实抽取器，不是评论者。只抽取文中**明确写出**的、与物品有关的事件；不推测，不补充文中没有的内容，不判断是否矛盾。
输入 passages 按时间先后排列，每段有 id 和按顺序编号的 sentences（index 从 0 开始）。逐段输出事件。每个事件必须明确给出 passage、sentence（所属句子的 index）和该句中的逐字原句片段 quote：quote 必须是该句文字里连续出现的原文，不得改写、不得拼接；若同一句内相同片段出现多次，请扩大 quote 使其在该句内唯一。

事件类型 kind：
- holds：文中表明某人此刻持有、带着、放着某物（不含交接）。
- use：某人正在使用某物（撑开、打开、拿来写字等）。
- give：某人把某物交给、抵押给、送给另一人。actor=交出者，to=接收者。
- take：某人拿走、要回、取回某物。actor=拿的人；from=原持有者或地点（文中有就填，没有留空）；不要填 to。
- 归还、还给、交回、退还：这是 give，不是 take：actor=归还的人，to=收回的人。
- lose：某物丢失、被冲走、被偷走、毁坏。item 必填，actor 可留空。
- retrieve：某人找回、捞回了此前丢失的物。actor=找回的人。
- gap：时间明显跳跃，如“三天后”“第二天”“次日清晨”。item、actor 留空。

规则：
1. item 用文中的名称，如“蓝伞”“铜钥匙”，不要带“那把”“一把”。**同一件物品在所有段落里必须使用完全相同的名称**：
   选文中最完整、最具体的称呼（如“蓝伞”），之后即使原文只写“伞”“那把伞”，也仍然填“蓝伞”。
   不同的物品（如“铜钥匙”和“备用钥匙”）必须用不同的名称。
2. actor、to、from 用人物名、地点或容器名。**只有“他/她/他们”这样的代词、而且上下文确实无法确定是谁时才填“?”**；
   “访客”“书记员”“门卫”这类有称呼的人，必须照原文填，不能填“?”。
3. plural_hint：文中表明存在多件同类物品（“好几把”“另有一把”“备用”）时填 true，否则 false。
4. 同一句里有多个事件，分别输出。
   即使文中没有说明发生的时间，只要句子表明已经发生了归还、取回、交付（如“不记得什么时候还的”“早已归还”），也要记录这件事。
   写在后面的补叙（“先前已”“早已”）同样要记录。quote 必须来自事件所在的那一句，passage 要填段落 id，sentence 要填句子的 index。
5. 没有相关事件的段落，不输出任何事件。
6. 只返回 JSON。

示例（与任何待处理文本无关）：
段落 a 的句子：index 0“小林把书借给小周。”；index 1“第二天，小周在公园里读那本书。”
输出：{"events":[
 {"passage":"a","sentence":0,"kind":"give","item":"书","actor":"小林","to":"小周","from":"","quote":"小林把书借给小周","plural_hint":false},
 {"passage":"a","sentence":1,"kind":"gap","item":"","actor":"","to":"","from":"","quote":"第二天","plural_hint":false},
 {"passage":"a","sentence":1,"kind":"use","item":"书","actor":"小周","to":"","from":"","quote":"小周在公园里读那本书","plural_hint":false}]}`;

export const EXTRACT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['events'], properties: {
    events: {type: 'array', items: {
      type: 'object', additionalProperties: false,
      required: ['passage', 'sentence', 'kind', 'item', 'actor', 'to', 'from', 'quote', 'plural_hint'],
      properties: {
        passage: {type: 'string'}, sentence: {type: 'integer', minimum: 0}, kind: {type: 'string', enum: KINDS},
        item: {type: 'string'}, actor: {type: 'string'}, to: {type: 'string'}, from: {type: 'string'},
        quote: {type: 'string'}, plural_hint: {type: 'boolean'},
      },
    }},
  },
};

// 原句里这些动词表示“交出”，与 take（拿到）相反。
const GIVE_VERB = /(?:交回|交还|还给|归还|退还|送回|交给|递给)/u;

const PRONOUNS = new Set(['他', '她', '它', '他们', '她们', '对方', '此人', '那人']);

// 去掉“那把/一只”之类的限定词；没有限定词时保留物品名的首字（如“封签”）。**不做同义合并**：
// “蓝伞”和“伞”会被当成两件物品，这是实体对齐的真实难点，由评测暴露，而不是在这里悄悄掩盖。
export function normalizeName(raw) {
  const text = String(raw ?? '').trim().replace(/[“”"'「」]/g, '');
  if (!text) return '';
  if (text === '?' || PRONOUNS.has(text)) return '?';
  return text.replace(/^(?:那|这|某|一)(?:把|只|个|件|条|封|本|串|支|副|枚)(?=.)/u, '');
}

// 物品抽取常把“编号/描述 + 名称”合成一个字符串，例如
// “透明禁忌物ACE－019，提线木偶”或“禁忌物ACE－002天地棋盘”。这类明确带
// 编号分隔结构的名称只取其中的物品名作为规范键，使同一实物的不同写法能对齐；
// 不处理普通同名物品（不会把“红伞”和“蓝伞”“手机”和“备用手机”合并）。
const ITEM_ID = /ACE[－\-—–]?\d+/iu;
export function canonicalItemName(raw) {
  const text = normalizeName(raw);
  if (!text || text === '?') return text;
  const parts = text.split(/[，,、；;]/u).map(part => part.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const idIndexes = parts.map((part, index) => ITEM_ID.test(part) ? index : -1).filter(index => index >= 0);
    const names = parts.filter((part, index) => !idIndexes.includes(index)
      && [...part].length >= 2 && !/^\d+$/.test(part));
    if (idIndexes.length && names.length === 1) return names[0];
  }
  // 无分隔符的“禁忌物ACE－002天地棋盘”写法：仅在有明确编号+中文名称结构时取名称。
  const attached = /^(?:[\p{Script=Han}]{0,6})?(?:禁忌物\s*)?(?:ACE[－\-—–]?\d+)\s*号?\s*([\p{Script=Han}]{2,8})$/iu.exec(text);
  if (attached) return attached[1];
  return text;
}

// 把段落切成带原文字符起点的句子，供模型用 passage + sentence 报告位置。
export function splitSentenceSpans(text) {
  const value = String(text ?? '');
  const spans = [];
  const enders = new Set(['。', '！', '？', '!', '?', '\n', '\r']);
  const closers = new Set(['”', '’', '」', '』', '）', ')', '】', ']', ' ', '\t', '　']);
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (!enders.has(ch)) continue;
    let end = i + 1;
    while (end < value.length && (enders.has(value[end]) || closers.has(value[end]))) end += 1;
    spans.push({start, text: value.slice(start, end)});
    start = end;
    i = end - 1;
  }
  if (start < value.length) spans.push({start, text: value.slice(start)});
  const meaningful = spans.filter(span => span.text.trim().length > 0);
  return meaningful.length ? meaningful : [{start: 0, text: value}];
}

// 校验并清洗模型返回的事件：引用必须在所属句子里逐字出现，否则丢弃并计数。
export function cleanEvents(rawEvents, passages, {requireSentence = false} = {}) {
  const byId = new Map(passages.map(p => [p.id, p]));
  const dropped = {unknown_passage: 0, bad_kind: 0, quote_not_found: 0, missing_field: 0};
  // 被纠正而保留的事件单独计数，不算丢弃：证据仍然逐字存在于输入中。
  const repaired = {relocated: 0, direction: 0};
  const events = [];
  const issues = [];
  const clip = value => [...String(value ?? '')].slice(0, 60).join('');
  const noteIssue = (index, code, raw, hint) => {
    if (issues.length >= 12) return;
    issues.push({event: index, code, passage: typeof raw?.passage === 'string' ? raw.passage : '',
      sentence: Number.isInteger(raw?.sentence) ? raw.sentence : null,
      kind: typeof raw?.kind === 'string' ? raw.kind : '',
      item: clip(raw?.item), quote: clip(raw?.quote), hint});
  };
  const uniqueIndex = (haystack, needle) => {
    const first = haystack.indexOf(needle);
    return first >= 0 && haystack.indexOf(needle, first + 1) < 0 ? first : -1;
  };
  for (const [rawIndex, raw] of (rawEvents ?? []).entries()) {
    let passage = byId.get(raw?.passage);
    if (!passage) { dropped.unknown_passage += 1; noteIssue(rawIndex, 'unknown_passage', raw, 'passage 不在本批输入中，请使用输入给出的段落 id。'); continue; }
    if (!KINDS.includes(raw.kind)) { dropped.bad_kind += 1; noteIssue(rawIndex, 'bad_kind', raw, 'kind 不在允许范围内。'); continue; }
    const quote = String(raw.quote ?? '').trim();
    let relocated = false;
    if (!requireSentence && quote && !passage.text.includes(quote)) {
      // 模型有时把段落 id 标错。只有引用在全部输入中恰好出现一次时才改正，否则丢弃。
      const holders = passages.filter(p => p.text.includes(quote));
      if (holders.length === 1 && holders[0].text.indexOf(quote) === holders[0].text.lastIndexOf(quote)) {
        passage = holders[0];
        relocated = true;
        repaired.relocated += 1;
      }
    }
    if (!quote || !passage.text.includes(quote)) {
      dropped.quote_not_found += 1;
      if (requireSentence && quote && passages.some(p => p.text.includes(quote))) {
        noteIssue(rawIndex, 'wrong_passage', raw, '引文在其他段落中，请重新核对并填写 passage、sentence 和逐字 quote。');
        continue;
      }
      noteIssue(rawIndex, 'quote_not_found', raw, 'quote 必须是输入原文中逐字连续出现的片段，不能改写或拼接；找不到就删除该事件。');
      continue;
    }
    const statedSentence = !relocated && Number.isInteger(raw.sentence) && raw.sentence >= 0 ? raw.sentence : null;
    let locatedOffset = -1;
    if (statedSentence !== null) {
      const span = splitSentenceSpans(passage.text)[statedSentence];
      const local = span ? uniqueIndex(span.text, quote) : -1;
      if (local < 0) {
        // 已明确给出句子位置时，引用必须确实落在该句内；不跨句、不退回全段猜测。
        dropped.quote_not_found += 1;
        noteIssue(rawIndex, 'quote_not_in_sentence', raw, 'quote 未在 passage 的第 sentence 句内唯一出现；请改为该句内连续原文，或删除该事件。');
        continue;
      }
      locatedOffset = span.start + local;
    } else {
      const unique = uniqueIndex(passage.text, quote);
      // 旧协议不含 sentence：重复引用保留给上层报告“位置不唯一”。
      locatedOffset = unique >= 0 ? unique : passage.text.indexOf(quote);
    }
    const event = {
      passage: passage.id, kind: raw.kind, quote, offset: locatedOffset,
      ...(statedSentence === null ? {} : {sentence: statedSentence}),
      item: canonicalItemName(raw.item), actor: normalizeName(raw.actor),
      to: normalizeName(raw.to), from: normalizeName(raw.from), plural_hint: raw.plural_hint === true,
    };
    // “交回/归还”被标成 take 时按 give 处理（actor 交给接收者）。依据有两种：带了接收者 to 却没有来源 from；
    // 或原句里有给予动词，且另一方出现在动词之后而 actor 不在（说明 actor 才是交出者）。
    // 动词之后出现的是 actor 自己时（“归还给陶师”，actor=陶师），模型的 take 本来就对，不改。
    if (event.kind === 'take') {
      const other = event.to || event.from;
      if (other && other !== event.actor) {
        const verb = quote.search(GIVE_VERB);
        const after = verb >= 0 ? quote.slice(verb) : '';
        const giver = verb >= 0 && after.includes(other) && !after.includes(event.actor);
        if (giver) {
          event.kind = 'give';
          event.to = other;
          event.from = '';
          repaired.direction += 1;
        }
      }
    }
    if (event.kind !== 'gap' && !event.item) { dropped.missing_field += 1; noteIssue(rawIndex, 'missing_field', raw, '非 gap 事件必须给出 item。'); continue; }
    if (event.kind === 'give' && !event.to) { dropped.missing_field += 1; noteIssue(rawIndex, 'missing_field', raw, 'give 事件必须给出 to。'); continue; }
    if (['holds', 'use', 'give', 'retrieve'].includes(event.kind) && !event.actor) { dropped.missing_field += 1; noteIssue(rawIndex, 'missing_field', raw, '该事件必须给出 actor。'); continue; }
    if (event.kind === 'take' && !event.actor) { dropped.missing_field += 1; noteIssue(rawIndex, 'missing_field', raw, 'take 事件必须给出 actor。'); continue; }
    events.push(event);
  }
  return {events: orderByText(events, passages), dropped, repaired, issues};
}

// 叙事顺序以正文位置为准：先按段落先后，再按引用在段内的位置；位置相同保持模型给出的相对顺序。
// 模型列出事件的顺序不可信（实测会把“使用”排在“三天后”之前），规则引擎又严格依赖顺序。
// 例外：句子本身标明是更早发生的事（“先前已”“早已”）时，这类补叙排在同一段其他事件之前。
const RETROSPECTIVE = /(?:早已|早就|先前已|此前已|之前已|先前曾|此前曾|之前曾|曾经)/u;

function sentenceAround(text, offset) {
  const breaks = /[。！？!?\n]/u;
  const start = text.slice(0, offset).split(breaks).at(-1);
  const end = text.slice(offset).split(breaks)[0];
  return `${start}${end}`;
}

export function orderByText(events, passages) {
  const rank = new Map(passages.map((p, index) => [p.id, index]));
  const text = new Map(passages.map(p => [p.id, p.text]));
  const key = event => {
    const body = text.get(event.passage);
    const offset = Number.isInteger(event.offset) ? event.offset : body.indexOf(event.quote);
    return {offset, retro: RETROSPECTIVE.test(sentenceAround(body, offset)) ? 0 : 1};
  };
  return events.map((event, index) => ({event, index, ...key(event)}))
    .sort((a, b) => (rank.get(a.event.passage) - rank.get(b.event.passage))
      || (a.retro - b.retro) || (a.offset - b.offset) || (a.index - b.index))
    .map(({event}) => event);
}
