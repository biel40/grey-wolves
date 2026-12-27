// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { createConvoySandboxScenario } from '../../src/gameplay/convoySandboxScenario.ts';
import { createMissionScenario, MISSIONS } from '../../src/gameplay/missions.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const FRAME_MS = 1000 / 60;

function key(type: 'keydown' | 'keyup', code: string): void {
  document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

describe('convoy autopilot end-to-end flow (NullEngine)', () => {
  let engine: NullEngine | null = null;
  let app: GameApp | null = null;

  afterEach(() => {
    app?.dispose();
    engine?.dispose();
    app = null;
    engine = null;
    document.body.innerHTML = '';
    localStorage.clear();
  });

  function mountScenario(scenario: ReturnType<typeof createMissionScenario>) {
    localStorage.clear();
    engine = new NullEngine();
    const scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      focusTarget: document.querySelector('canvas')!,
      scenario,
      scheduler,
      attachCameraControls: false,
      onFatalError: vi.fn<(error: unknown) => void>(),
    });
    scheduler.frame(0);
    const tap = (code: string) => {
      key('keydown', code);
      scheduler.frames(2, FRAME_MS);
      key('keyup', code);
      scheduler.frames(2, FRAME_MS);
    };
    return { scheduler, tap, session: () => app!.session! };
  }

  it.each(MISSIONS)(
    'follows $id from radio chart fix through periscope, manual cancel and clean restart',
    (mission) => {
      const { scheduler, tap, session } = mountScenario(createMissionScenario(mission));

      // Advance a few frames so MissionRun emits the initial BdU radio report into simulation.
      scheduler.frames(6, FRAME_MS);
      expect(session().snapshot.convoyContacts).toHaveLength(1);
      expect(session().snapshot.convoyContacts?.[0]?.name).toBe(mission.convoy.name);

      // Open nautical chart (F5).
      tap('F5');
      expect(session().station).toBe('chart');

      const contactEl = document.querySelector<SVGGElement>('.convoy-contact');
      expect(contactEl).not.toBeNull();

      // Select convoy and click "Navigate to convoy".
      contactEl!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(document.querySelector('.chart-panel')?.textContent).toContain(
        mission.id === 'wolfpack' ? '23:15:00' : '00:00:00',
      );
      expect(document.querySelector('.chart-panel .panel-sub')?.textContent).toBe(
        createMissionScenario(mission).title,
      );
      const navBtn = document.querySelector<HTMLButtonElement>(
        '.chart-contact-menu [data-action="navigate"]',
      )!;
      expect(navBtn).not.toBeNull();
      navBtn.click();
      scheduler.frames(4, FRAME_MS);

      expect(session().snapshot.submarine.convoyAutopilot?.status).toBe('active');
      expect(document.querySelector('.convoy-route-line')).not.toBeNull();
      expect(document.querySelector<HTMLElement>('.chart-autopilot-bar')?.hidden).toBe(false);

      // Switch from chart to external camera (F2) -> discrete HUD autopilot pill appears!
      tap('F2');
      expect(session().station).toBe('command');
      const hudPill = document.querySelector<HTMLElement>('[data-hud="convoy-autopilot"]')!;
      expect(hudPill.hidden).toBe(false);
      expect(hudPill.textContent).toContain(mission.convoy.name);
      expect(hudPill.textContent).toContain('nm');
      expect(document.querySelector('[data-hud="helm"]')?.textContent).toContain(
        mission.convoy.name,
      );

      // Switch to periscope (F3) -> autopilot stays active and HUD indicator stays visible.
      tap('F3');
      expect(session().station).toBe('periscope');
      expect(hudPill.hidden).toBe(false);

      // Manual heading input (A / turnPort) cancels autopilot and restores manual control!
      tap('KeyA');
      scheduler.frames(4, FRAME_MS);
      expect(session().snapshot.submarine.convoyAutopilot?.status).toBe('cancelled');
      expect(hudPill.hidden).toBe(true);

      // Re-engage autopilot, then restart session -> autopilot state resets cleanly.
      session().issue({
        type: 'engageConvoyAutopilot',
        contactId: session().snapshot.convoyContacts![0]!.id,
      });
      scheduler.frames(4, FRAME_MS);
      expect(session().snapshot.submarine.convoyAutopilot?.status).toBe('active');

      app!.restart();
      scheduler.frames(2, FRAME_MS);
      expect(session().snapshot.submarine.convoyAutopilot?.status).toBe('idle');
      expect(document.querySelector<HTMLElement>('[data-hud="convoy-autopilot"]')?.hidden).toBe(
        true,
      );
    },
  );

  it('works in non-Happy-Times scenarios (convoy sandbox): visual periscope detection -> chart autopilot -> HUD cancel button', () => {
    const baseSandbox = createConvoySandboxScenario({ perceptionEnabled: false });
    // Place submarine ~2.3 km west of convoy (within periscope sighting range, outside 1.2 km arrival zone).
    const convoySandbox = {
      ...baseSandbox,
      initialSubmarine: {
        ...baseSandbox.initialSubmarine,
        positionM: { x: -1300, z: -480 },
      },
    };
    const { scheduler, tap, session } = mountScenario(convoySandbox);

    scheduler.frames(4, FRAME_MS);
    // Convoy HX-14 starts within periscope visual range -> detected automatically!
    expect(session().snapshot.convoyContacts).toHaveLength(1);
    expect(session().snapshot.convoyContacts?.[0]?.status).toBe('detected');

    // Open chart and engage autopilot via the contextual menu.
    tap('F5');
    const contactEl = document.querySelector<SVGGElement>('.convoy-contact')!;
    expect(contactEl).not.toBeNull();
    contactEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document
      .querySelector<HTMLButtonElement>('.chart-contact-menu [data-action="navigate"]')!
      .click();
    scheduler.frames(4, FRAME_MS);
    expect(session().snapshot.submarine.convoyAutopilot?.status).toBe('active');

    // Close chart back to command view and cancel using the HUD Cancel button.
    tap('Escape');
    expect(session().station).toBe('command');
    const cancelBtn = document.querySelector<HTMLButtonElement>(
      '[data-hud="convoy-autopilot-cancel"]',
    )!;
    cancelBtn.click();
    scheduler.frames(4, FRAME_MS);
    expect(session().snapshot.submarine.convoyAutopilot?.status).toBe('cancelled');
  });
});
