import { describe, expect, it } from 'vitest';
import { MENU_AUDIO, MENU_CREDITS_THEME, MENU_THEME } from '../../src/audio/audioConfig.ts';
import {
  MenuMusic,
  menuMusicVolume,
  stepFade,
  type MenuAudioElement,
} from '../../src/audio/menuMusic.ts';

class FakeAudio implements MenuAudioElement {
  src = '';
  loop = false;
  preload = '';
  volume = 1;
  currentTime = 0;
  paused = true;
  plays = 0;
  play(): Promise<void> {
    this.plays++;
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }
  load(): void {}
}

function setup(settings = { volume: 0.5, muted: false }) {
  const audio = new FakeAudio();
  const frames: Array<(t: number) => void> = [];
  const music = new MenuMusic({
    settings: () => settings,
    createElement: () => audio,
    requestFrame: (cb) => frames.push(cb),
    cancelFrame: () => {},
  });
  let now = 0;
  const run = (seconds: number): void => {
    const end = now + seconds * 1000;
    while (frames.length > 0 && now < end) {
      now += 16;
      frames.shift()!(now);
    }
  };
  return { audio, music, settings, run };
}

describe('menu theme fades', () => {
  it('reports the live track position only while the main theme is audible', () => {
    const { audio, music, settings } = setup();
    expect(music.themeTimeS).toBeNull();
    music.start();
    expect(music.themeTimeS).toBe(0);
    audio.currentTime = 6.2;
    expect(music.themeTimeS).toBe(6.2);
    settings.muted = true;
    expect(music.themeTimeS).toBeNull();
    settings.muted = false;
    music.stop();
    expect(music.themeTimeS).toBeNull();
    music.dispose();
  });

  it('steps towards the target without overshooting', () => {
    expect(stepFade(0, 1, 0.5, 2)).toBeCloseTo(0.25);
    expect(stepFade(0.9, 1, 1, 2)).toBe(1);
    expect(stepFade(1, 0, 0.5, 1)).toBeCloseTo(0.5);
    expect(stepFade(0.2, 0, 5, 1)).toBe(0);
    expect(stepFade(0.3, 1, 0.1, 0)).toBe(1);
  });

  it('scales by master volume and theme level and is silent when muted', () => {
    expect(menuMusicVolume({ volume: 0.5, muted: false }, 1)).toBeCloseTo(0.5 * MENU_THEME.level);
    expect(menuMusicVolume({ volume: 1, muted: true }, 1)).toBe(0);
    expect(menuMusicVolume({ volume: 1, muted: false }, 0)).toBe(0);
  });

  it('streams the local looping theme and fades it in from silence', () => {
    const { audio, music, run } = setup();
    music.start();
    expect(audio.src).toContain(`assets/audio/${MENU_THEME.file}`);
    expect(audio.src).not.toMatch(/^https?:/);
    expect(audio.loop).toBe(true);
    expect(audio.plays).toBe(1);
    expect(audio.volume).toBe(0);
    run(MENU_THEME.fadeInS / 2);
    expect(music.fade).toBeGreaterThan(0.3);
    expect(music.fade).toBeLessThan(0.7);
    run(MENU_THEME.fadeInS);
    expect(music.fade).toBe(1);
    expect(audio.volume).toBeCloseTo(0.5 * MENU_THEME.level);
  });

  it('fades out and pauses on stop, then restarts from the top', () => {
    const { audio, music, run } = setup();
    music.start();
    run(MENU_THEME.fadeInS + 1);
    audio.currentTime = 42;
    music.stop();
    run(MENU_THEME.fadeOutS + 1);
    expect(music.fade).toBe(0);
    expect(audio.paused).toBe(true);
    music.start();
    expect(audio.currentTime).toBe(0);
    expect(audio.plays).toBe(2);
  });

  it('stays silent when autoplay is refused and fades in when a gesture retries', async () => {
    const { audio, music, run } = setup();
    let refuse = true;
    const play = audio.play.bind(audio);
    audio.play = () => {
      if (!refuse) return play();
      audio.plays++;
      return Promise.reject(new DOMException('blocked', 'NotAllowedError'));
    };
    music.start();
    run(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(audio.paused).toBe(true);
    expect(music.fade).toBe(0);
    expect(audio.volume).toBe(0);

    refuse = false;
    music.start();
    expect(audio.paused).toBe(false);
    run(MENU_THEME.fadeInS / 2);
    expect(music.fade).toBeGreaterThan(0.3);
    expect(music.fade).toBeLessThan(0.7);
  });

  it('follows volume changes and releases the element on dispose', () => {
    const { audio, music, settings, run } = setup();
    music.start();
    run(MENU_THEME.fadeInS + 1);
    settings.muted = true;
    music.refresh();
    expect(audio.volume).toBe(0);
    music.dispose();
    expect(audio.paused).toBe(true);
    expect(audio.src).toBe('');
    music.start();
    expect(audio.plays).toBe(1);
  });

  it('plays restrained periscope ambience, mechanical transition cue, and crossfades to surface reveal without restarting Legionnaire', () => {
    const created: FakeAudio[] = [];
    const frames: Array<(t: number) => void> = [];
    const settings = { volume: 0.8, muted: false };
    const music = new MenuMusic({
      settings: () => settings,
      createElement: () => {
        const el = new FakeAudio();
        created.push(el);
        return el;
      },
      requestFrame: (cb) => frames.push(cb),
      cancelFrame: () => {},
    });
    let now = 0;
    const run = (seconds: number): void => {
      const end = now + seconds * 1000;
      while (frames.length > 0 && now < end) {
        now += 16;
        frames.shift()!(now);
      }
    };

    music.startPeriscopeAmbience();
    const periscopeEl = created[0]!;
    expect(periscopeEl.src).toContain(`assets/audio/${MENU_AUDIO.periscopeAmbience.file}`);
    expect(periscopeEl.loop).toBe(true);
    run(MENU_AUDIO.periscopeAmbience.fadeInS + 0.2);
    expect(music.periscopeAmbienceFade).toBe(1);

    // Engage: mechanical transition sound + Legionnaire starts smoothly.
    music.playPeriscopeTransition();
    const transitionEl = created[1]!;
    expect(transitionEl.src).toContain(`assets/audio/${MENU_AUDIO.periscopeTransition.file}`);
    expect(transitionEl.loop).toBe(false);
    music.start();
    const themeEl = created[2]!;
    expect(themeEl.src).toContain(`assets/audio/${MENU_THEME.file}`);
    run(0.5);
    themeEl.currentTime = 0.5;

    // Hidden camera switch -> surface reveal crossfades ambience without restarting Legionnaire.
    music.enterSurfaceReveal();
    const surfaceEl = created[3]!;
    expect(surfaceEl.src).toContain(`assets/audio/${MENU_AUDIO.surfaceAmbience.file}`);
    expect(surfaceEl.loop).toBe(true);
    expect(themeEl.plays).toBe(1);
    expect(themeEl.currentTime).toBe(0.5);

    run(MENU_THEME.fadeInS + 0.5);
    expect(music.periscopeAmbienceFade).toBe(0);
    expect(periscopeEl.paused).toBe(true);
    expect(music.surfaceAmbienceFade).toBe(1);
    expect(music.fade).toBe(1);

    music.dispose();
    for (const el of created) {
      expect(el.paused).toBe(true);
      expect(el.src).toBe('');
    }
  });

  it('scales music, ambience and sfx channels independently', () => {
    const created: FakeAudio[] = [];
    const frames: Array<(t: number) => void> = [];
    const settings = {
      volume: 0.8,
      musicVolume: 0.5,
      ambienceVolume: 0.25,
      sfxVolume: 0.6,
      muted: false,
    };
    const music = new MenuMusic({
      settings: () => settings,
      createElement: () => {
        const el = new FakeAudio();
        created.push(el);
        return el;
      },
      requestFrame: (cb) => frames.push(cb),
      cancelFrame: () => {},
    });
    let now = 0;
    const run = (seconds: number): void => {
      const end = now + seconds * 1000;
      while (frames.length > 0 && now < end) {
        now += 16;
        frames.shift()!(now);
      }
    };

    music.startPeriscopeAmbience();
    music.start();
    run(MENU_THEME.fadeInS + 0.5);
    expect(created[0]!.volume).toBeCloseTo(0.8 * 0.25 * MENU_AUDIO.periscopeAmbience.level);
    expect(created[1]!.volume).toBeCloseTo(0.8 * 0.5 * MENU_THEME.level);

    music.playPeriscopeTransition();
    expect(created[2]!.volume).toBeCloseTo(0.8 * 0.6 * MENU_AUDIO.periscopeTransition.level);
    music.dispose();
  });

  it('crossfades to the credits music while the panel is open and back to the theme after', () => {
    const created: FakeAudio[] = [];
    const frames: Array<(t: number) => void> = [];
    const music = new MenuMusic({
      settings: () => ({ volume: 1, muted: false }),
      createElement: () => {
        const el = new FakeAudio();
        created.push(el);
        return el;
      },
      requestFrame: (cb) => frames.push(cb),
      cancelFrame: () => {},
    });
    let now = 0;
    const run = (seconds: number): void => {
      const end = now + seconds * 1000;
      while (frames.length > 0 && now < end) {
        now += 16;
        frames.shift()!(now);
      }
    };
    music.start();
    run(MENU_THEME.fadeInS + 0.1);
    const theme = created[0]!;
    theme.currentTime = 42;

    music.showCredits(true);
    const credits = created[1]!;
    expect(credits.src).toBe(`/assets/audio/${MENU_CREDITS_THEME.file}`);
    run(Math.max(MENU_CREDITS_THEME.fadeInS, MENU_CREDITS_THEME.fadeOutS) + 0.1);
    expect(credits.volume).toBeCloseTo(MENU_CREDITS_THEME.level);
    expect(theme.paused).toBe(true);

    music.showCredits(false);
    expect(theme.paused).toBe(false);
    expect(theme.currentTime).toBe(42);
    run(MENU_THEME.fadeInS + 0.1);
    expect(credits.paused).toBe(true);
    expect(music.fade).toBe(1);
    music.dispose();
  });
});
