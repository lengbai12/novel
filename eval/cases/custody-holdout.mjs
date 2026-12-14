// 独立合成验收集：先固定标签，再调用模型。本集不用于修改抽取提示或规则。
const row = (number, text) => ({number, title: `第 ${number} 章`, text});
const caseOf = (id, label, evidence, target, {scope = 'target', intervening = '', earlier = [], later} = {}) => {
  const original = scope === 'original-1' ? [row(1, `${evidence}。`)] : [];
  if (later) original.push(row(2, later));
  const previous = [...earlier.map((text, i) => row(i + 1, text)),
    ...(scope.startsWith('if-') ? [row(earlier.length + 1, `${evidence}。`)] : [])];
  return {id, label, original, previous, fork: 1, chapter: previous.length + 1,
    text: scope === 'target' ? `${evidence}。${intervening}${target}。` : `${target}。`,
    ...(label !== 'ok' ? {expected: {source_id: scope, source_quote: evidence, target_quote: target}} : {})};
};
const group = (group, ...cases) => ({group, cases});
const at = '2031-11-04 16:20';
const anchor = '2039年12月16日 05:40';
const clock = '06:20';
const longWeather = '北面的山影缓缓退去，山雀在屋檐下叫了几声。'.repeat(160);
const seal = '监察员仍把唯一一枚赤金印锁在西楼的地柜里';
const sealUse = '押运员在东关拿着同一枚赤金印';
const ticket = '柜员一直把仅有的一张铜版通行证封在档案袋中，封条完整';
const tablet = '整场点名期间，教官都把仅有的一块黑石名牌锁在哨室保险柜里';
const bell = '馆长始终把唯一一只白铜铃锁在北馆库房';
const trunk = '河岸证人亲眼看见：唯一一只乌木箱从破船滑进急流，当场沉没';
const clasp = '卫兵把刻着编号17的蓝玉扣锁在地下室，锁直到警报结束都没打开';
const spindle = '陈缨把唯一一把燕尾纺锤始终锁在窗边木匣内';

export const holdoutCases = [
  group('passport',
    caseOf('passport-conflict', 'conflict', ticket, '与此同时，哨兵在外城拿着同一张铜版通行证登记'),
    caseOf('passport-temporal-gap', 'uncertain', ticket, '散会以后，哨兵拿着那张铜版通行证登记'),
    caseOf('passport-return', 'ok', ticket, '柜员拆开封条，把铜版通行证交给哨兵，哨兵拿着它前去登记')),
  group('gold-seal',
    caseOf('seal-full-date', 'conflict', `${at}，${seal}`, `${at}，${sealUse}`, {scope: 'original-1'}),
    caseOf('seal-new-date', 'uncertain', `${at}，${seal}`, `2031-11-05 16:20，${sealUse}`, {scope: 'original-1'}),
    caseOf('seal-replica', 'ok', `${at}，${seal}`, `${at}，押运员在东关拿着新制的黄铜仿印`, {scope: 'original-1'})),
  group('roster',
    caseOf('roster-overlapping-interval', 'conflict', tablet, '点名进行到一半时，学生在操场把同一块黑石名牌举过头顶'),
    caseOf('roster-after-interval', 'uncertain', tablet, '点名已经结束，学生在操场把那块黑石名牌举过头顶'),
    caseOf('roster-dream', 'ok', tablet, '同一时刻，睡着的学生梦见自己用同一块黑石名牌砸碎了冰面')),
  group('distant-bell',
    caseOf('bell-across-fork', 'conflict', `${anchor}，${bell}`, `${anchor}，向导在南岸吹响了同一只白铜铃`,
      {scope: 'if-2', earlier: [longWeather], later: '馆长把白铜铃交给了向导。'}),
    caseOf('bell-bare-clock', 'uncertain', `${clock}，${bell}`, `${clock}，向导在南岸拿着同一只白铜铃`, {scope: 'if-1'}),
    caseOf('bell-no-future-evidence', 'ok', '向导从早晨起一直带着白铜铃', '向导沿河走，手里仍拿着白铜铃',
      {scope: 'original-1', later: '新馆长收走了白铜铃，把它熔成了铜锭。'})),
  group('sunken-trunk',
    caseOf('trunk-exclusive-condition', 'conflict', '从潜水员下水到浮出水面的全程，唯一一只乌木箱都被船主封在沉船底舱',
      '潜水员正在海底作业时，副手在山上的仓房抱着同一只乌木箱'),
    caseOf('trunk-offscreen-gap', 'uncertain', trunk, '次日入夜，副手在仓房抱着那只乌木箱'),
    caseOf('trunk-retrieved', 'ok', trunk, '副手从浅滩打捞回乌木箱，抱着它走进仓房')),
  group('numbered-clasp',
    caseOf('clasp-id-and-overlap', 'conflict', clasp, '警报仍在响，证人在屋顶举着同一枚编号17的蓝玉扣'),
    caseOf('clasp-no-unique-identity', 'uncertain', '卫兵把一枚蓝玉扣交给门房', '证人下楼，把一枚蓝玉扣拿在手里'),
    caseOf('clasp-distinct-number', 'ok', clasp, '警报仍在响，证人在屋顶举着编号23的白玉扣')),
  group('spindle',
    caseOf('spindle-same-moment', 'conflict', spindle, '就在此时，李匠在工棚用同一把燕尾纺锤织好了一截红线'),
    caseOf('spindle-undocumented-pickup', 'uncertain', '陈缨把燕尾纺锤交给仓管', '李匠走到工棚，拿起了那把燕尾纺锤', {scope: 'if-1'}),
    caseOf('spindle-explicit-transfer', 'ok', '陈缨把燕尾纺锤交给仓管', '仓管将燕尾纺锤交给李匠，李匠接过纺锤继续织布', {scope: 'if-1'})),
  group('reed-box',
    caseOf('box-paragraph-transition', 'conflict', '乐师仍把唯一一只芦苇匣锁在马车底座里', '同一时刻，乐团指挥在渡口抱着同一只芦苇匣',
      {intervening: '\n\n'}),
    caseOf('box-quote-not-verified', 'uncertain', '乐师把芦苇匣交给箱房看守', '有人传话说指挥在渡口拿着芦苇匣，传话者没看清是不是那一只'),
    caseOf('box-future-hypothesis', 'ok', '乐师仍把唯一一只芦苇匣锁在马车底座里', '指挥打算明日取回芦苇匣，然后在渡口用它装乐谱')),
];
