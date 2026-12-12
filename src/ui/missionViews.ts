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
  const { merchantGrt, optionalGrt } = mission.objectives;
  const lines = [t('mission.goal', { grt: tonnage(merchantGrt) }), t('mission.survive')];
  if (optionalGrt) lines.push(t('mission.optionalGoal', { grt: tonnage(optionalGrt) }));
  return lines;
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

/** One sheet per entry. A single available operation opens directly on its briefing. */
export function missionSelection(): HTMLElement {
  const section = fromTemplate<HTMLElement>(
    `<section class="mission-selection" data-panel="missions" data-i18n-aria-label="menu.missions"></section>`,
  );
  for (const [index, mission] of MISSIONS.entries()) {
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
    sheet.querySelector('img')!.src = import.meta.env.BASE_URL + mission.thumbnail;
    sheet.querySelector('small')!.textContent = t('mission.number', {
      number: String(index + 1).padStart(2, '0'),
    });
    sheet.querySelector('h2')!.textContent = t(mission.title);
    sheet.querySelector('p')!.textContent = t(mission.location);
    const date = sheet.querySelector('time')!;
    date.dateTime = mission.date;
    date.textContent = new Date(mission.date + 'T12:00:00Z').toLocaleDateString(localeTag(), {
      dateStyle: 'long',
      timeZone: 'UTC',
    });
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
  update(run: MissionRun, x: number): void {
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
    this.#progress.textContent =
      formatInteger(run.grt) + ' / ' + tonnage(run.definition.objectives.merchantGrt);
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
  dialog.querySelector('h2')!.textContent = t(('mission.' + result.outcome) as MessageKey);
  dialog.querySelector('p')!.textContent = t(mission.title) + ' · ' + t(mission.location);
  const stats = dialog.querySelector('dl')!;
  function row(label: MessageKey, value: string | number) {
    const term = document.createElement('dt');
    term.textContent = t(label);
    const detail = document.createElement('dd');
    detail.textContent = String(value);
    stats.append(term, detail);
  }
  row('mission.merchants', result.merchants);
  row('gameover.tonnage', tonnage(result.grt));
  row('mission.escorts', result.escorts);
  row(
    'mission.torpedoes',
    result.launched +
      ' · ' +
      (result.launched ? Math.round((100 * result.hits) / result.launched) + '%' : '—'),
  );
  row('mission.damage', Math.round(100 * result.damage) + '%');
  row('gameover.duration', formatClock(result.durationS));
  row('mission.ammo', t('mission.stock', { torpedoes: result.remaining, shells: result.shells }));
  if (previous) row('mission.best', bestText(previous));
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
