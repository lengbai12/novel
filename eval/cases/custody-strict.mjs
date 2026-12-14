// 原创合成样本。对照变体按情节分组，不拆到调参与验收两侧。
const chapter = (number, text) => ({number, title: `第 ${number} 章`, text});
const same = (id, label, first, second, evidence) => ({id, label, original: [], previous: [], fork: 1, chapter: 1,
  text: `${first}。${second}。`, ...(evidence ? {expected: {source_id: 'target', source_quote: first, target_quote: second}} : {})});
const cross = (id, label, first, second, extra = [], evidence = false) => ({id, label, original: extra, previous: [chapter(1, `${first}。`)],
  fork: 1, chapter: 2, text: `${second}。`, ...(evidence ? {expected: {source_id: 'if-1', source_quote: first, target_quote: second}} : {})});

const compass = '值守员仍把唯一的银罗盘锁在地堡的保险箱里';
const navigation = '与此同时，远在海岛的船长正拿着同一只银罗盘';
const stamp = '2034年6月8日 09:15';
const dye = '库管仍把唯一一盒朱砂颜料封在北院的铁匣中';
const drawing = '画师在南塔用同一盒朱砂颜料画了一条线';
const horn = '小满把白瓷哨寄存给柜台管理员';
const plainTake = '小满走出大厅，在门外拿起了那枚白瓷哨';

export const strictCases = [
  {group: 'compass', cases: [
    same('locked-and-held', 'conflict', compass, navigation, true),
    same('parallel-spare', 'ok', compass, '与此同时，远在海岛的船长拿着另一只备用罗盘'),
    same('dreamed-use', 'ok', compass, '与此同时，船长梦见自己拿着同一只银罗盘'),
    same('recovered-first', 'ok', compass, '船长随后从值守员手里取回银罗盘，并拿着它参照海图'),
    same('sequence-alone', 'uncertain', compass, '船长随后拿着那只银罗盘', true),
  ]},
  {group: 'dye', cases: [
    cross('same-full-timestamp', 'conflict', `${stamp}，${dye}`, `${stamp}，${drawing}`, [], true),
    cross('repeated-clock-only', 'uncertain', `09:15，${dye}`, `09:15，${drawing}`, [], true),
    cross('different-full-date', 'uncertain', `${stamp}，${dye}`, `2034年6月9日 09:15，${drawing}`, [], true),
    cross('fork-future-not-a-rescue', 'conflict', `${stamp}，${dye}`, `${stamp}，${drawing}`,
      [chapter(1, '两院分开办公。'), chapter(2, '库管当场把朱砂颜料交给画师。')], true),
  ]},
  {group: 'horn', cases: [
    cross('bare-pickup', 'uncertain', horn, plainTake, [], true),
    cross('recorded-return', 'ok', horn, '柜台管理员在门口把白瓷哨还给了小满，小满拿起白瓷哨吹响了它'),
    same('sealed-and-picked-up', 'conflict', '管理员仍把唯一一枚白瓷哨锁在柜里', '同一时刻，小满在门外拿起了同一枚白瓷哨', true),
  ]},
];
