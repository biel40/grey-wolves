import { DisposableBag } from '../core/lifecycle.ts';
import { MISSIONS, type MissionDefinition } from '../gameplay/missions.ts';
import {
  readBest,
  saveResult,
  type MissionNotice,
  type MissionNoticeDetail,
  type MissionResult,
  type MissionRun,
  type MissionScore,
} from '../gameplay/missionRun.ts';
import type { Vec2 } from '../simulation/types.ts';
import { PACK_ROSTER } from '../simulation/packConfig.ts';
import type { RadioMessage } from '../simulation/packTypes.ts';
import { bearingDeg, distanceM, formatRange } from './chartStation.ts';
import { formatInteger, localeTag, t, type MessageKey } from '../i18n/index.ts';
import { formatClock } from './components.ts';
import { fromTemplate } from './dom.ts';
import { formatHeading, formatSpeed, speedDisplayUnits } from './format.ts';
import { safeLocalStorage } from './uiPreferences.ts';
import './missions.css';

export const tonnage = (value: number) => formatInteger(value) + ' ' + t('unit.grt');
const bestText = (score: MissionScore) => tonnage(score.grt) + ' · ' + formatClock(score.durationS);

export function orders(mission: MissionDefinition): string[] {
  const goal = mission.objectives;
  if ('merchantCount' in goal)
    return [
      t('mission.locate'),
      t('mission.sinkCount', { count: goal.merchantCount }),
      t('mission.evade', {
        seconds: goal.clearTimeS,
        distance: formatInteger(goal.withdrawM),
        radius: formatInteger(goal.exitRadiusM),
      }),
      t('mission.bonus') + ' · ' + secondaryOrders(goal.exceedGrt).join(' · '),
    ];
  const { merchantGrt, optionalGrt } = goal;
  const lines = [t('mission.goal', { grt: tonnage(merchantGrt) }), t('mission.survive')];
  if (optionalGrt) lines.push(t('mission.optionalGoal', { grt: tonnage(optionalGrt) }));
  return lines;
}
function secondaryOrders(grt: number) {
  return [
    t('mission.sinkTanker'),
    t('mission.exceed', { grt: tonnage(grt) }),
    t('mission.surviveIntact'),
  ] as const;
}

/** Comms log source and text for a mission notice; reports give bearing and range from `boat`. */
export function noticeText(
  kind: MissionNotice,
  detail: MissionNoticeDetail | undefined,
  boat: Vec2,
): { source: MessageKey; text: string } {
  const source: MessageKey =
    kind === 'support' || kind === 'alert' || kind === 'report'
      ? 'mission.radio'
      : kind === 'sighted'
        ? 'source.bridge'
        : 'source.controlRoom';
  const report = detail?.report;
  const text = report
    ? t('mission.report', {
        name: report.name,
        bearing: formatHeading(Math.round(bearingDeg(boat, report.positionM)) % 360),
        range: formatRange(distanceM(boat, report.positionM)),
        course: formatHeading(report.courseDeg),
        speed: formatSpeed(speedDisplayUnits(report.speedMps)),
      })
    : t(`mission.${kind}` as MessageKey, {
        name: detail?.name ?? '',
        grt: tonnage(detail?.grt ?? 0),
      });
  return { source, text };
}

/** Comms log source and text for a signal of the pack's radio net, or null for routine traffic. */
export function packSignalText({
  kind,
  from,
  about,
}: RadioMessage): { source: string; text: string; urgent: boolean } | null {
  if (kind === 'position') return null;
  return {
    source: from === 'bdu' ? t('pack.bdu') : PACK_ROSTER[from].name,
    text: kind === 'lost' ? t('pack.lost', { name: PACK_ROSTER[about!].name }) : t(`pack.${kind}`),
    urgent: kind === 'lost' || kind === 'critical' || kind === 'contact' || kind === 'converge',
  };
}

/** One sheet per entry. A single available operation opens directly on its briefing. */
export function missionSelection(): HTMLElement {
  const section = fromTemplate<HTMLElement>(
    `<section class="mission-selection" data-panel="missions" data-i18n-aria-label="menu.missions"></section>`,
  );
  const nav = document.createElement('nav');
  nav.className = 'mission-tabs';
  const missions: readonly MissionDefinition[] = MISSIONS;
  if (missions.length > 1) section.append(nav);
  for (const [index, mission] of missions.entries()) {
    const sheet = fromTemplate<HTMLElement>(`
<article class="mission-sheet">
<header class="mission-cover">
<img alt="">
<div><small></small><h2></h2><p></p></div>
</header>
<div class="mission-paper">
<div class="mission-meta"><time></time><span></span><span></span></div>
<p class="mission-brief"></p>
<h3 data-i18n="log.missionOrders"></h3>
<ul></ul>
<div class="mission-status"><span data-i18n="mission.conditions"></span><strong></strong></div>
</div>
<footer><button type="button" data-action="back" data-i18n="common.back"></button>
<button type="button" data-action="deploy" data-i18n="mission.deploy"></button></footer>
</article>`);
    sheet.hidden = index !== 0;
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.value = mission.id;
    tab.textContent = String(index + 1).padStart(2, '0') + '  ·  ' + t(mission.title);
    tab.setAttribute('aria-pressed', String(!sheet.hidden));
    tab.addEventListener('click', () => {
      for (const button of nav.children)
        button.setAttribute('aria-pressed', String(button === tab));
      for (const article of section.querySelectorAll('article')) article.hidden = article !== sheet;
      section.scrollTop = 0;
    });
    nav.append(tab);
    sheet.querySelector('img')!.src = import.meta.env.BASE_URL + mission.thumbnail;
    sheet.querySelector('small')!.textContent = t('mission.number', {
      number: String(index + 1).padStart(2, '0'),
    });
    sheet.querySelector('h2')!.textContent = t(mission.title);
    sheet.querySelector('p')!.textContent =
      (mission.subtitle ? t(mission.subtitle) + ' · ' : '') + t(mission.location);
    if (mission.conditions)
      sheet.querySelector('.mission-status span')!.textContent = t(mission.conditions);
    const date = sheet.querySelector('time')!;
    date.dateTime = mission.date;
    date.textContent = new Date(mission.date + 'T12:00:00Z').toLocaleDateString(localeTag(), {
      dateStyle: 'long',
      timeZone: 'UTC',
    });
    if (mission.startTimeS !== undefined)
      date.textContent += ' · ' + formatClock(mission.startTimeS).slice(0, 5);
    sheet.querySelector('.mission-meta span')!.textContent = t(mission.difficulty);
    sheet.querySelector('.mission-meta span:last-child')!.textContent = t('mission.duration', {
      min: mission.durationMin[0],
      max: mission.durationMin[1],
    });
    sheet.querySelector('.mission-brief')!.textContent = t(mission.briefing);
    for (const line of orders(mission)) {
      const li = document.createElement('li');
      li.textContent = line;
      sheet.querySelector('ul')!.append(li);
    }
    const best = readBest(safeLocalStorage(), mission.id);
    sheet.querySelector('strong')!.textContent =
      t(best?.outcome === 'success' ? 'mission.completed' : 'mission.pending') +
      (best ? ' · ' + bestText(best) : '');
    sheet.querySelector<HTMLButtonElement>('[data-action="deploy"]')!.value = mission.id;
    section.append(sheet);
  }
  return section;
}

export class MissionWatch {
  readonly element = fromTemplate<HTMLElement>(
    '<div class="mission-watch"><b></b><span></span></div>',
  );
  readonly #objective = this.element.querySelector('b')!;
  readonly #progress = this.element.querySelector('span')!;
  #distance = -1;
  #grt = -1;
  #seconds = -1;
  #sighted = false;
  update(run: MissionRun, x: number): void {
    const goal = run.definition.objectives;
    if ('merchantCount' in goal) {
      const m = Math.ceil(run.remainingM),
        seconds = Math.ceil(run.clearInS);
      if (
        this.#distance === m &&
        this.#seconds === seconds &&
        this.#grt === run.grt &&
        this.#sighted === run.sighted
      )
        return;
      this.#distance = m;
      this.#seconds = seconds;
      this.#sighted = run.sighted;
      this.#grt = run.grt;
      this.#objective.textContent = run.withdrawing
        ? t('mission.disengage', { distance: formatInteger(m), seconds })
        : run.sighted
          ? t('mission.sinkCount', { count: goal.merchantCount })
          : t('mission.locate');
      this.#progress.textContent = t('mission.merchantProgress', {
        count: run.merchants,
        quota: goal.merchantCount,
        grt: tonnage(run.grt),
      });
      this.element.dataset['withdrawing'] = String(run.withdrawing);
      return;
    }
    const distance = Math.ceil(run.distanceWestM(x));
    if (this.#distance !== distance || this.#grt !== run.grt) {
      this.#distance = distance;
      this.#objective.textContent = run.withdrawing
        ? t('mission.exit', { distance: formatInteger(distance) })
        : t('mission.hunt');
      this.element.dataset['withdrawing'] = String(run.withdrawing);
    }
    if (this.#grt === run.grt) return;
    this.#grt = run.grt;
    this.#progress.textContent = formatInteger(run.grt) + ' / ' + tonnage(goal.merchantGrt);
  }
}

export function showMissionReport(
  root: HTMLElement,
  mission: MissionDefinition,
  result: MissionResult,
  retry: () => void,
  selection: () => void,
): DisposableBag {
  const bag = new DisposableBag();
  const store = safeLocalStorage();
  const previous = readBest(store, mission.id);
  saveResult(store, mission.id, result);
  const dialog = fromTemplate<HTMLDialogElement>(`
<dialog class="mission-report mission-sheet" aria-labelledby="mission-result">
<header class="mission-cover">
<img alt="">
<div><small data-i18n="gameover.finalReport"></small><h2 id="mission-result"></h2><p></p></div>
</header>
<dl class="mission-paper"></dl>
<footer><button type="button" data-mission="selection" data-i18n="menu.missions"></button>
<button type="button" data-mission="retry" data-i18n="mission.retry"></button></footer>
</dialog>`);
  dialog.querySelector('img')!.src = import.meta.env.BASE_URL + mission.thumbnail;
  dialog.querySelector('h2')!.textContent = t(
    result.secondary && result.outcome === 'impossible'
      ? 'mission.noTargets'
      : (('mission.' + result.outcome) as MessageKey),
  );
  dialog.querySelector('p')!.textContent = t(mission.title) + ' · ' + t(mission.location);
  const stats = dialog.querySelector('dl')!;
  function row(label: string, value: string | number) {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = String(value);
    stats.append(term, detail);
  }
  row(t('mission.merchants'), result.merchants);
  row(t('gameover.tonnage'), tonnage(result.grt));
  row(t('mission.escorts'), result.escorts);
  if (result.pack) {
    const { sunk, grt, lost } = result.pack;
    row(t('mission.pack'), t('mission.packScore', { sunk, grt: tonnage(grt), lost }));
  }
  row(
    t('mission.torpedoes'),
    result.launched +
      ' · ' +
      (result.launched ? Math.round((100 * result.hits) / result.launched) + '%' : '—'),
  );
  row(t('mission.damage'), Math.round(100 * result.damage) + '%');
  row(t('gameover.duration'), formatClock(result.durationS));
  row(
    t('mission.ammo'),
    t('mission.stock', { torpedoes: result.remaining, shells: result.shells }),
  );
  if (result.secondary && 'exceedGrt' in mission.objectives) {
    const { tanker, tonnage: exceeded, unscathed } = result.secondary;
    const labels = secondaryOrders(mission.objectives.exceedGrt);
    for (const [i, ok] of [tanker, exceeded, unscathed].entries())
      row(labels[i]!, t(ok ? 'mission.met' : 'mission.notMet'));
  }
  if (previous) row(t('mission.best'), bestText(previous));
  bag.listen(dialog.querySelector<HTMLButtonElement>('[data-mission="retry"]')!, 'click', retry);
  bag.listen(
    dialog.querySelector<HTMLButtonElement>('[data-mission="selection"]')!,
    'click',
    selection,
  );
  bag.listen(dialog, 'cancel', (event) => event.preventDefault());
  root.append(dialog);
  bag.add(() => {
    if (dialog.open) dialog.close();
    dialog.remove();
  });
  dialog.showModal();
  return bag;
}
