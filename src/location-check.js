// 只核对同段中有明确同时标记的地点观察。地点层级无法从名称可靠判断，
// 因此这里提供待核对的线索，并对本版明确互斥的场景单独升级。
const oppositeSides = new Map([['台上', '台下'], ['台下', '台上'], ['门内', '门外'], ['门外', '门内'], ['屋内', '屋外'], ['屋外', '屋内']]);
const observation = /^(?<actor>[\p{Script=Han}]{1,12}?)(?:始终|一直|仍然|仍|却|又)*(?:在|身处|守在|待在)(?<place>台上|台下|门内|门外|屋内|屋外)/u;
const modal = /如果|假如|若是|梦见|梦里|以为|据说|仿佛|想象|计划|准备|并非|并未|未曾|不在|没有在|不可能/u;

function locationOf(clause) {
  // 限定主语之后只能跟时间副词或位置动词，不能跨过另一动作猜主语。
  const match = clause.match(observation);
  if (!match) return null;
  const {actor, place} = match.groups;
  const predicate = match[0].slice(actor.length);
  if (!/^(?:(?:始终|一直|仍然|仍|却|又))*(?:在|身处|守在|待在)/u.test(predicate)) return null;
  return {actor, place};
}

export function checkExplicitLocations(sources) {
  const target = sources.find(source => source.id === 'target');
  if (!target) return [];
  const findings = [];
  for (const paragraph of target.text.matchAll(/[^\r\n]+/gu)) {
    const clauses = [...paragraph[0].matchAll(/[^。！？!?；;]+/gu)];
    for (let index = 1; index < clauses.length; index += 1) {
      const prior = clauses[index - 1];
      const current = clauses[index];
      const cue = current[0].match(/^\s*(?:同一时刻|同一时间|与此同时|就在此时)[，、 \t]+/u);
      if (!cue || modal.test(`${prior[0]}${current[0]}`)) continue;
      const first = locationOf(prior[0].trim());
      const second = locationOf(current[0].slice(cue[0].length));
      if (!first || !second || oppositeSides.get(first.place) !== second.place) continue;
      if (/^(?:他|她|它|他们|她们)$/u.test(first.actor)) continue;
      // 代词没有消歧证据，不能直接提升为冲突。
      const same = first.actor === second.actor;
      if (!same && !/^(?:他|她)$/u.test(second.actor)) continue;
      findings.push({category: 'location', certainty: same ? 'conflict' : 'uncertain',
        source_id: target.id, source_label: target.label,
        evidence_quote: prior[0], evidence_offset: paragraph.index + prior.index,
        target_quote: current[0], target_offset: paragraph.index + current.index,
        reason: same ? `同一时刻，正文把「${first.actor}」写在${first.place}和${second.place}。请核对这两处是否属于同一场景。`
          : `两处写的是同一时刻，地点分别为${first.place}和${second.place}。如果「${second.actor}」指「${first.actor}」，地点可能冲突。`});
    }
  }
  return findings;
}
