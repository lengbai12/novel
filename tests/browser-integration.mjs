// 独立无头 Chrome + 真实 IndexedDB；仅生成合成数据，不访问外部模型。
// 运行：node tests/browser-integration.mjs（需本机 Chrome）。不自动加入 npm test。
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdtemp} from 'node:fs/promises';
import {execFileSync, spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp(join(tmpdir(), 'novel-integration-'));
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    let body;
    if (pathname.startsWith('/baseline/src/')) {
      body = execFileSync('git', ['show', `50e38a1:${pathname.slice('/baseline/'.length)}`], {cwd: root});
    } else {
      const relative = pathname === '/' ? 'static/index.html'
        : ['app.js', 'app.css'].includes(pathname.slice(1)) ? `static${pathname}` : pathname.slice(1);
      const path = resolve(root, relative);
      if (!path.startsWith(root)) throw new Error('invalid path');
      body = await readFile(path);
    }
    response.setHeader('Content-Type', pathname.endsWith('.js') ? 'text/javascript'
      : pathname.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
    response.end(body);
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-dev-shm-usage',
  '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
{stdio: ['ignore', 'ignore', 'pipe']});
let ws;
try {
  const browserUrl = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error('Chrome 启动超时')), 30000);
    chrome.once('error', reject);
    chrome.stderr.on('data', chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  ws = new WebSocket(browserUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, {once: true}));
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.id) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
    }
    for (const listener of listeners) listener(message);
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, {resolve, reject});
    ws.send(JSON.stringify({id, method, params, sessionId}));
  });
  const {targetId} = await call('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await call('Target.attachToTarget', {targetId, flatten: true});
  const page = (method, params) => call(method, params, sessionId);
  const exceptions = [];
  listeners.add(message => {
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails);
  });
  await page('Runtime.enable'); await page('Page.enable');
  const navigate = async (method, params) => {
    const loaded = new Promise(resolve => {
      const listener = message => {
        if (message.sessionId === sessionId && message.method === 'Page.loadEventFired') {
          listeners.delete(listener); resolve();
        }
      };
      listeners.add(listener);
    });
    await page(method, params); await loaded;
  };
  const evaluate = async expression => {
    const result = await page('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await navigate('Page.navigate', {url: `${origin}/`});
  const fixture = await readFile(join(root, 'tests/fixtures/browser-scenarios.js'), 'utf8');
  const results = await evaluate(`(async () => {${fixture}\nreturn await scenarios();})()`);
  for (const result of results) console.log(`PASS ${result}`);
  // 场景将真实引擎生成后、归档失败的草稿留在 sessionStorage，再刷新 UI。
  await navigate('Page.reload');
  await evaluate(`new Promise((resolve, reject) => {
    const timer = setTimeout(() => { observer.disconnect(); reject(Error('恢复面板超时')); }, 10000);
    const observer = new MutationObserver(check);
    function check() { if (document.querySelector('.job-output')?.textContent.includes('合成修订正文')) {
      clearTimeout(timer); observer.disconnect(); resolve();
    }}
    observer.observe(document, {subtree:true, childList:true}); check();
  })`);
  const restored = await evaluate(`({text:document.querySelector('[aria-label="后台任务"]').textContent,
    snapshot:JSON.parse(sessionStorage.getItem('qilu.job-recovery'))})`);
  assert.match(restored.text, /已恢复本标签页最近任务/);
  assert.match(restored.text, /合成修订正文/);
  assert.equal(restored.snapshot.published, undefined);
  const revision = await evaluate(`(async () => {
    const engine = await import('/src/engine.js');
    const store = await import('/src/store.js');
    const before = JSON.parse(await store.exportData());
    if (before.branch_chapters.length !== 0) throw Error('刷新前失败任务意外发布');
    const calls=[];
    const original=window.fetch;
    window.fetch=async (url, options) => {
      if (!String(url).startsWith('https://synthetic.invalid/')) throw Error('意外联网请求');
      const payload=JSON.parse(options.body);
      const summary=payload.messages[0].content.includes('"summary"');
      calls.push(summary ? 'summary' : 'prose');
      const text=summary ? JSON.stringify({summary:'旅人仍在廊下等待，雨伞由守门人保管。'})
        : '刷新后修订正文\\n\\n'+'旅人在廊下等待，守门人仍握着蓝色雨伞，两人继续交谈。'.repeat(12);
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\\n\\ndata: [DONE]\\n\\n');
    };
    try {
      const id=engine.recoverJobId();
      const model={provider:'openai',api_url:'https://synthetic.invalid/v1',model:'mock',reasoning_effort:'none'};
      const task=await engine.startRevise(id,{feedback:'保持蓝色雨伞归属，补充对话。',model});
      const job=await new Promise((resolve,reject)=>{
        const end=Date.now()+10000;
        const check=()=>{const j=engine.getJob(task.job_id);if(['error','done','cancelled'].includes(j.status))resolve(j);
          else if(Date.now()>end)reject(Error('刷新后修订超时'));else setTimeout(check,10)};check();
      });
      const data=JSON.parse(await store.exportData());
      return {status:job.status,published:job.published,chapters:data.branch_chapters.length,
        memories:data.branch_memories.length,text:data.branch_chapters[0]?.text,calls};
    } finally {window.fetch=original;}
  })()`);
  assert.equal(revision.status, 'done');
  assert.equal(revision.published, true);
  assert.equal(revision.chapters, 1);
  assert.equal(revision.memories, 1);
  assert.match(revision.text, /^刷新后修订正文/);
  assert.deepEqual(revision.calls, ['prose', 'summary']);
  console.log('PASS 真正刷新页面后经公开修订 API 完成正文/记忆发布一次');
  await evaluate(`(() => {
    const job=JSON.parse(sessionStorage.getItem('qilu.job-recovery'));
    job.published=false; job.status='done'; job.draft='界面合成完整草稿';job.draft_chapter=2;
    job.check_report={chapter:2,draft_job_id:'synthetic-source',scope:'合成证据范围',model:'mock',checked_at:'测试',
      findings:[{id:1,category:'custody',certainty:'conflict',reason:'缺少取回蓝伞动作',target_quote:'旅人撑伞',
        source_label:'原作第 1 章',evidence_quote:'雨伞交给守门人',target_offset:0,evidence_offset:0}]};
    sessionStorage.setItem('qilu.job-recovery',JSON.stringify(job));
  })()`);
  await navigate('Page.reload');
  await evaluate(`new Promise((resolve,reject)=>{
    const end=Date.now()+5000;const check=()=>{
      const button=Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='确认问题');
      if(button){button.click();resolve();}else if(Date.now()>end)reject(Error('检查报告未渲染'));else setTimeout(check,10);
    };check();
  })`);
  await evaluate(`new Promise(resolve=>setTimeout(resolve,50))`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='带入草稿修订反馈').click()`);
  await evaluate(`new Promise(resolve=>setTimeout(resolve,50))`);
  assert.match(await evaluate(`document.querySelector('textarea[aria-label="草稿修订反馈"]').value`), /缺少取回蓝伞动作/);
  console.log('PASS 检查结果 UI 可确认问题并带入草稿修订反馈');
  // 关闭含未发布草稿的任务面板需二次确认，确认后清除最新任务快照。
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent==='关闭').click()`);
  await evaluate(`new Promise((resolve, reject) => {
    const end = Date.now() + 3000;
    const check = () => {
      const button = Array.from(document.querySelectorAll('.ant-modal button')).find(b => b.textContent === '丢弃并关闭');
      if (button) { button.click(); resolve(); return; }
      if (Date.now() > end) { reject(Error('关闭确认弹窗未出现')); return; }
      setTimeout(check, 10);
    };
    check();
  })`);
  await evaluate(`new Promise(resolve => setTimeout(resolve, 50))`);
  assert.equal(await evaluate(`sessionStorage.getItem('qilu.job-recovery')`), null);
  // 通过实际 React 设置表单验证换地址留空 Key 时不会发送请求。
  await page('Page.addScriptToEvaluateOnNewDocument', {source: `
    window.__modelRequests=[];
    window.fetch=async (url,options={})=>{
      window.__modelRequests.push({url:String(url),authorization:options.headers?.Authorization});
      return new Response(JSON.stringify({data:[{id:'mock'}]}),{headers:{'Content-Type':'application/json'}});
    };
    localStorage.setItem('qilu.model',JSON.stringify({provider:'openai',api_url:'https://old.synthetic.invalid/v1',
      model:'mock',reasoning_effort:'none',api_key:'synthetic-not-a-real-key'}));
  `});
  await navigate('Page.reload');
  const credentialResult = await evaluate(`(async()=>{
    async function waitFor(fn){const end=Date.now()+5000;while(!fn()){
      if(Date.now()>end)throw Error('设置表单等待超时');await new Promise(r=>setTimeout(r,10));}}
    await waitFor(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='我的模型'));
    Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='我的模型').click();
    await waitFor(()=>document.querySelector('input[aria-label="API URL"]'));
    const input=document.querySelector('input[aria-label="API URL"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'https://new.synthetic.invalid/v1');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    const before=window.__modelRequests.length;
    Array.from(document.querySelectorAll('.ant-modal button')).find(b=>b.textContent==='保存并测试').click();
    await waitFor(()=>document.body.textContent.includes('API 地址已更改'));
    return {requests:window.__modelRequests.slice(before),
      saved:JSON.parse(localStorage.getItem('qilu.model')).api_url,
      keyInput:document.querySelector('input[aria-label="API 密钥"]').value};
  })()`);
  assert.deepEqual(credentialResult.requests, []);
  assert.equal(credentialResult.saved, 'https://old.synthetic.invalid/v1');
  assert.equal(credentialResult.keyInput, '');
  console.log('PASS 实际设置表单换源留空 Key 显示阻止提示，未发送请求、未覆盖原配置');
  await page('Page.addScriptToEvaluateOnNewDocument', {source: `
    localStorage.setItem('qilu.models', JSON.stringify({active_id:'p1', profiles:[
      {id:'p1', name:'配置一', provider:'openai', api_url:'https://old.synthetic.invalid/v1', model:'mock', reasoning_effort:'none', api_key:'synthetic-key-one'},
      {id:'p2', name:'配置二', provider:'openai', api_url:'https://old.synthetic.invalid/v1', model:'mock', reasoning_effort:'none', api_key:'synthetic-key-two'}
    ]}));
    localStorage.setItem('qilu.model', JSON.stringify({provider:'openai', api_url:'https://old.synthetic.invalid/v1', model:'mock', reasoning_effort:'none', api_key:'synthetic-key-one'}));
  `});
  await navigate('Page.reload');
  const profileSwitch = await evaluate(`(async()=>{
    async function waitFor(fn){const end=Date.now()+5000;for(;;){const value=fn();
      if(value)return value;if(Date.now()>end)throw Error('配置切换等待超时');await new Promise(r=>setTimeout(r,10));}}
    await waitFor(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='我的模型'));
    Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='我的模型').click();
    await waitFor(()=>document.querySelector('input[aria-label="选择已保存模型"]'));
    const selector=document.querySelector('input[aria-label="选择已保存模型"]').closest('.ant-select').querySelector('.ant-select-selector');
    selector.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
    const option=await waitFor(()=>[...document.querySelectorAll('.ant-select-item-option')].find(el=>el.textContent.startsWith('配置二')));
    if(!option) throw Error('配置二选项不存在');
    option.click();
    await waitFor(()=>document.querySelector('input[aria-label="配置名称"]')?.value==='配置二');
    const saveButton=await waitFor(()=>[...document.querySelectorAll('.ant-modal button')].find(b=>b.textContent.replace(/\\s+/g,'')==='保存并测试'));
    if(!saveButton) throw Error('保存按钮不存在：'+document.querySelector('.ant-modal')?.innerText);
    saveButton.click();
    await waitFor(()=>!document.querySelector('.ant-modal-wrap:not([style*="display: none"]) .ant-modal'));
    const saved=JSON.parse(localStorage.getItem('qilu.models'));
    return {active:saved.active_id, keys:saved.profiles.map(p=>p.api_key), mirror:JSON.parse(localStorage.getItem('qilu.model')).api_key};
  })()`);
  assert.equal(profileSwitch.active, 'p2');
  assert.deepEqual(profileSwitch.keys, ['synthetic-key-one', 'synthetic-key-two']);
  assert.equal(profileSwitch.mirror, 'synthetic-key-two');
  console.log('PASS 实际设置表单切换两份模型配置，两个 API Key 分别保留且当前配置跟随切换');
  // 使用实际按钮和真实 IndexedDB 验证两条续查路径。
  await evaluate(`(async()=>{
    const {exportData, importData} = await import('/src/store.js');
    const data = JSON.parse(await exportData());
    data.chapters[0].text = '序章\\n\\n' + '廊下吹过一阵微风。'.repeat(600) + '\\n\\n旅人把蓝色雨伞交给守门人。';
    data.chapters.push({...data.chapters[0], number: 2, text: '不应发送的分叉后原作：旅人取回蓝色雨伞。'});
    const first = data.branch_chapters.find(chapter => chapter.branch_id === 'existing' && chapter.number === 1);
    first.title = 'IF 第一章';
    first.text = 'IF 第一章\\n\\n旅人撑开蓝色雨伞留在门廊。';
    data.branch_chapters.push({...first, number: 2, title: 'IF 第二章', text: 'IF 第二章\\n\\n旅人撑开蓝色雨伞走向石阶。'});
    await importData(JSON.stringify(data));
    localStorage.setItem('qilu.book', 'synthetic');
    localStorage.setItem('qilu.branch', 'existing');
    sessionStorage.clear();
  })()`);
  await page('Page.addScriptToEvaluateOnNewDocument', {source: `
    window.fetch = async (url, options) => {
      if (String(url) === 'https://old.synthetic.invalid/v1/models') {
        return Response.json({data:[{id:'mock'}]});
      }
      if (String(url) !== 'https://old.synthetic.invalid/v1/chat/completions') throw Error('意外联网请求');
      const request = JSON.parse(options.body);
      const {passages,pairs,related} = JSON.parse(request.messages.at(-1).content);
      if (pairs) {
        if (related.some(s=>s.text.includes('不应发送') || s.text.length>2000)) throw Error('复核范围错误');
        const findings = [{id:pairs[0].id, verdict:'uncertain', identity_match:true, time_overlap:false,
          source_id:'original-1', evidence_quote:'旅人把蓝色雨伞交给守门人', reason:'合成复核：时点不明'}];
        return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify({findings})},finish_reason:'stop'}]})+'\\n\\ndata: [DONE]\\n\\n');
      }
      const fullText = p => (p.sentences || [{index:0, text:p.text}]).map(s => s.text).join('');
      if (passages.some(part => fullText(part).includes('不应发送') || fullText(part).length > 2000)) throw Error('证据超出检索范围');
      const target = passages.some(part => part.id === 'target');
      const calls = JSON.parse(sessionStorage.getItem('test-check-calls') || '[]');
      calls.push(target ? 'target' : 'history');
      sessionStorage.setItem('test-check-calls', JSON.stringify(calls));
      if (!target && calls.filter(call => call === 'history').length <= 2) return new Response('合成限流', {status:429});
      const events = passages.flatMap(p => {
        const list = p.sentences || [{index:0, text:p.text}];
        const give = p.id.startsWith('original-');
        const quote = give ? '旅人把蓝色雨伞交给守门人' : '旅人撑开蓝色雨伞';
        const found = list.find(s => s.text.includes(quote));
        return fullText(p).includes(quote) ? [{passage:p.id, sentence:found?.index, kind:give?'give':'use', item:'蓝色雨伞', actor:'旅人', to:give?'守门人':'', from:'', quote, plural_hint:false}] : [];
      });
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify({events})},finish_reason:'stop'}]})+'\\n\\ndata: [DONE]\\n\\n');
    };
  `});
  await navigate('Page.reload');
  async function clickAndReadCheck(label, expectedReused) {
    return evaluate(`(async()=>{
      const waitFor = async predicate => {
        for (let attempt=0; attempt<400; attempt+=1) {
          const value=predicate(); if (value) return value;
          await new Promise(resolve=>setTimeout(resolve,25));
        }
        throw Error('等待检查界面超时：'+document.body.innerText.slice(0,500));
      };
      const previous=JSON.parse(sessionStorage.getItem('qilu.job-recovery'))?.id;
      const button=await waitFor(()=>[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)} && !b.disabled));
      button.click();
      return waitFor(()=>{
        const job=JSON.parse(sessionStorage.getItem('qilu.job-recovery'));
        const report=document.querySelector('[aria-label="一致性检查结果"]');
        return job?.id!==previous && job?.status==='done' && job.check_report?.coverage?.reused===${expectedReused} && report?.textContent.includes('完成 ') && {report:job.check_report,text:report.textContent,calls:JSON.parse(sessionStorage.getItem('test-check-calls'))};
      });
    })()`);
  }
  async function selectCheckChapter(number) {
    await evaluate(`(async()=>{
      const waitFor = async fn => {
        for (let i=0; i<200; i+=1) { const value=fn(); if (value) return value; await new Promise(resolve=>setTimeout(resolve,25)); }
        throw Error('等待章节选项超时');
      };
      const input=await waitFor(()=>document.querySelector('input[aria-label="检查 IF 章节"]'));
      input.closest('.ant-select').querySelector('.ant-select-selector').dispatchEvent(new MouseEvent('mousedown', {bubbles:true,button:0}));
      const option=await waitFor(()=>[...document.querySelectorAll('.ant-select-item-option')].find(el=>el.textContent.startsWith('IF '+${number}+' · ')));
      option.click();
    })()`);
  }
  await selectCheckChapter(1);
  const interrupted = await clickAndReadCheck('检查所选章节', 0);
  const {checked,total} = interrupted.report.coverage;
  assert.ok(checked > 0);
  assert.equal(checked, total - 1);
  assert.match(interrupted.text, /HTTP 429/);
  const retried = await clickAndReadCheck('继续检查未完成批次', checked);
  assert.deepEqual(retried.calls.slice(interrupted.calls.length), ['history']);
  assert.equal(retried.report.incomplete, true);
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='关闭').click()`);
  assert.equal(await evaluate(`sessionStorage.getItem('qilu.job-recovery')`), null);
  await navigate('Page.reload');
  await selectCheckChapter(1);
  const resumed = await clickAndReadCheck('检查所选章节', checked);
  assert.deepEqual(resumed.calls.slice(retried.calls.length), ['history']);
  assert.equal(resumed.report.incomplete, false);
  assert.equal(resumed.report.coverage.checked, total);
  console.log('PASS 通过实际按钮续查，以及关闭面板、刷新后重新检查：均只请求缺失批次');
  const citations = await evaluate(`(async()=>{
    const waitFor = async predicate => {
      for (let i=0;i<200;i++){const value=predicate();if(value)return value;await new Promise(resolve=>setTimeout(resolve,25));}
      throw Error('引用未高亮，或原文面板未关闭');
    };
    const root = '.check-citation-drawer.ant-drawer-open';
    const buttons = [...document.querySelectorAll('.consistency-finding button')];
    const texts=[];
    for (const button of buttons.filter(button=>button.textContent.startsWith('查看'))) {
      button.click();
      const mark=await waitFor(()=>document.querySelector(root+' .check-citation-mark:focus'));
      const heading=document.querySelector(root+' .ant-drawer-title');
      texts.push({text:mark.textContent, heading:heading.textContent});
      document.querySelector(root+' .ant-drawer-close').click();
      await waitFor(()=>!document.querySelector(root+' .check-citation-mark'));
    }
    return texts;
  })()`);
  assert.deepEqual(citations[0], {text: '旅人撑开蓝色雨伞', heading: 'IF 第一章'});
  assert.equal(citations[1].text, '旅人把蓝色雨伞交给守门人');
  assert.equal(citations[1].heading, '第一章 雨后');
  await selectCheckChapter(2);
  const next = await clickAndReadCheck('检查所选章节', 1);
  assert.deepEqual(next.calls.slice(resumed.calls.length), ['target', 'history']);
  assert.equal(next.report.chapter, 2);
  assert.equal(next.report.findings.length, 0);
  console.log('PASS 两端引文打开正确正文并高亮，检查下一章复用前文抽取且不发送分叉后原作');
  await evaluate(`(async()=>{
    const {exportData,importData}=await import('/src/store.js');
    const data=JSON.parse(await exportData());
    data.branch_chapters.find(c=>c.branch_id==='existing'&&c.number===1).text='旅人在院里等待。';
    await importData(JSON.stringify(data));
  })()`);
  const distant=await clickAndReadCheck('检查所选章节',2);
  assert.equal(distant.report.findings[0].reviewed,true);
  assert.match(distant.text,/合成复核：时点不明/);
  assert.match(distant.text,/D3/);
  console.log('PASS 非相邻候选复用抽取后复核，界面显示距离与复核原因');
  await evaluate(`(async()=>{
    const {exportData, importData} = await import('/src/store.js');
    const data = Object.fromEntries(Object.keys((await import('/src/store.js')).STORES).map(name => [name, []]));
    data.books = [{id:'rejoin-book', title:'接回验证小说', filename:'rejoin.txt', digest:'rejoin', created_at:'2026-01-01'}];
    data.chapters = [1,2,3,4].map(number => ({book_id:'rejoin-book', number,
      title: number===1?'第一章 出发':number===4?'第四章 接回':'第'+number+'章 原作中段',
      text: number===1?'第一章 出发\\n\\n旅人离开院子。':number===4?'第四章 接回\\n\\n旅人回到码头，故事在此接回。':'第'+number+'章 原作中段\\n\\n不应采用的旧情节。'}));
    data.branches = [{id:'rejoin', book_id:'rejoin-book', title:'只改中间两章', fork_chapter:1, rejoin_chapter:4,
      premise:'旅人绕道回城', style:'简洁', chapter_words:400, outline:'绕道', created_at:'2026-01-01'}];
    data.branch_chapters = [{branch_id:'rejoin', number:1, title:'IF 第一章', text:'IF 第一章\\n\\n旅人在城里留宿。', memory:'留宿。', review:'[]'}];
    data.branch_memories = [{branch_id:'rejoin', start:1, end:1, level:0, text:'留宿。'}];
    await importData(JSON.stringify(data));
    localStorage.setItem('qilu.book','rejoin-book');
    localStorage.setItem('qilu.branch','rejoin');
    localStorage.setItem('qilu.tab','branches');
    sessionStorage.clear();
  })()`);
  await navigate('Page.reload');
  const rejoinUi = await evaluate(`(async()=>{
    const waitFor = async fn => {
      for (let i=0;i<300;i+=1) { const value=fn(); if (value) return value; await new Promise(resolve=>setTimeout(resolve,25)); }
      throw Error('接回界面等待超时：'+document.body.innerText.slice(0,500));
    };
    await waitFor(()=>document.querySelector('[aria-label="接回原作章节"]'));
    const panelText=document.querySelector('.branch-rejoin').textContent;
    const ifButton=await waitFor(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='阅读支线'));
    ifButton.click();
    const card=await waitFor(()=>document.querySelector('.rejoin-card'));
    const branchText=card.textContent;
    const continueButton=[...card.querySelectorAll('button')].find(b=>b.textContent.includes('从原作第 4 章继续阅读'));
    continueButton.click();
    const heading=await waitFor(()=>document.querySelector('.prose-scroll h1')?.textContent==='第四章 接回' && document.querySelector('.prose-scroll h1').textContent);
    const tag=document.querySelector('.reader-toolbar .ant-tag')?.textContent;
    const prose=document.querySelector('.prose-scroll .prose')?.textContent;
    return {panelText,branchText,heading,tag,prose};
  })()`);
  assert.match(rejoinUi.panelText, /第 4 章/);
  assert.match(rejoinUi.branchText, /接回原作 · 第 4 章/);
  assert.match(rejoinUi.branchText, /由本支线 IF 章节替代/);
  assert.equal(rejoinUi.heading, '第四章 接回');
  assert.match(rejoinUi.tag, /经《只改中间两章》接回的原作/);
  assert.match(rejoinUi.prose, /旅人回到码头，故事在此接回/);
  assert.doesNotMatch(rejoinUi.prose, /不应采用的旧情节/);
  console.log('PASS 接回点界面展示替代范围，点击可从 IF 正文接回原作目标章并显示接回标记');
  for (const width of [375, 768, 1024, 1440]) {
    await page('Emulation.setDeviceMetricsOverride', {width, height: 900, deviceScaleFactor: 1, mobile: false});
    await evaluate(`new Promise(resolve => setTimeout(resolve, 80))`);
    const layout = await evaluate(`({
      innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      nav: getComputedStyle(document.querySelector('.mobile-navigation')).display,
      workspace: getComputedStyle(document.querySelector('.workspace')).display,
      selectWidth: document.querySelector('.book-select')?.getBoundingClientRect().width || 0,
    })`);
    assert.ok(layout.scrollWidth <= layout.innerWidth + 1,
      `视口 ${width}px 出现横向溢出：${JSON.stringify(layout)}`);
    assert.equal(layout.nav, width <= 1024 ? 'flex' : 'none', `视口 ${width}px 导航显示不符`);
  }
  await page('Emulation.clearDeviceMetricsOverride');
  console.log('PASS 375/768/1024/1440 视口无横向溢出，1024 以下切换单栏导航');
  await evaluate(`(async () => {
    const oldStore = await import('/baseline/src/store.js');
    const store = await import('/src/store.js');
    const {identity, normalizeConfig} = await import('/src/model.js');
    const oldBackup = await oldStore.exportData();
    await store.importData(oldBackup);
    const data = JSON.parse(await store.exportData());
    if (data.branch_chapters[0].title !== 'IF 第一章') throw Error('旧版备份恢复失败');
    const model = normalizeConfig(JSON.parse(localStorage.getItem('qilu.model')));
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity(model)));
    const key = 'original-scan-v1:rejoin-book:' + Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
    const report = {book_id:'rejoin-book', model:model.model, checked_at:'synthetic-test', total:4, complete:true,
      findings:[{id:1, item:'合成雨伞', certainty:'uncertain', target_label:'第4章', source_label:'第1章',
        target_chapter:4, source_chapter:1, target_quote:'旅人回到码头', evidence_quote:'旅人离开院子',
        target_offset:data.chapters[3].text.indexOf('旅人回到码头'), evidence_offset:data.chapters[0].text.indexOf('旅人离开院子')}]};
    data.summary_cache.push({digest:key,text:JSON.stringify({version:1,phase:'done',report,complete:true,events:[],reviewed:{}})});
    await store.importData(JSON.stringify(data));
  })()`);
  for (const restored of [false, true]) {
    await navigate('Page.reload');
    await evaluate(`(async () => {
      const wait = async fn => {
        const end = Date.now()+10000;
        while (Date.now()<end) { const value=fn(); if(value) return value; await new Promise(r=>setTimeout(r,30)); }
        throw Error('人工核对交互超时：'+document.querySelector('.scan-panel')?.textContent.slice(0,250));
      };
      const panel = await wait(()=>document.querySelector('.scan-panel'));
      panel.querySelector('[aria-label="展开原书初筛"]')?.click();
      const details = await wait(()=>panel.querySelector('.scan-findings-details'));
      details.open=true;
      const button = name => [...details.querySelectorAll('button')].find(b=>b.textContent.replace(/\\s/g,'')===name && !b.disabled);
      const count = text => wait(()=>panel.textContent.includes(text));
      if (!${restored}) (await wait(()=>button('确认问题'))).click();
      await count('确认 1 · 驳回 0');
      if (${restored}) {
        (await wait(()=>button('驳回'))).click();
        await count('确认 0 · 驳回 1');
        const filter = [...panel.querySelectorAll('label')].find(l=>l.textContent.includes('仅看未核对'));
        filter.click(); await count('匹配 0 / 1 条'); filter.click();
        (await wait(()=>button('清除标记'))).click();
        await count('人工已核对 0/1');
      }
    })()`);
  }
  console.log('PASS 生产旧版备份可恢复，初筛人工确认、刷新、驳回、筛选与清除交互正常');
  assert.deepEqual(exceptions, []);
  console.log('PASS 真实失败任务草稿经页面刷新恢复、关闭清除，无 JS 异常');
} finally {
  ws?.close(); chrome.kill(); server.close();
  console.log(`隔离浏览器数据：${profile}`);
}
