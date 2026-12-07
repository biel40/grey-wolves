import { describe, expect, it } from 'vitest';
import { MUSIC_MOODS, SOUNDTRACK } from '../../src/audio/audioConfig.ts';
import { PatrolMusic, type MusicElement } from '../../src/audio/patrolMusic.ts';

class FakeAudio implements MusicElement {
  src = '';
  loop = false;
  preload = '';
  volume = 1;
  currentTime = 0;
  paused = true;
  ended = false;
  refuse = false;
  play(): Promise<void> {
    if (this.refuse) return Promise.reject(new Error('NotAllowedError'));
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

function setup(settings = { volume: 1, musicVolume: 1, muted: false }) {
  const elements: FakeAudio[] = [];
  const music = new PatrolMusic({
    settings: () => settings,
    createElement: () => {
      const element = new FakeAudio();
      elements.push(element);
      return element;
    },
    // Frames are driven by hand through `advance`.
    requestFrame: () => 1,
    cancelFrame: () => {},
  });
  const run = (seconds: number): void => {
    for (let t = 0; t < seconds; t += 0.05) music.advance(0.05);
  };
  const live = (): FakeAudio[] => elements.filter((element) => element.src !== '');
  return { music, elements, live, run, settings };
}

describe('PatrolMusic', () => {
  it('streams the first track of a mood from local assets and fades it in', () => {
    const { music, elements, run } = setup();
    music.setPlaying(true);
    music.setMood('surfaceCalm');
    const first = elements[0]!;
    expect(first.src).toBe(`/assets/audio/${SOUNDTRACK.theGreatSea.file}`);
    expect(first.loop).toBe(false);
    expect(first.paused).toBe(false);
    run(MUSIC_MOODS.surfaceCalm.fadeInS + 0.1);
    expect(first.volume).toBeCloseTo(SOUNDTRACK.theGreatSea.level);
  });

  it('crossfades to the new mood and frees the old element', () => {
    const { music, elements, live, run } = setup();
    music.setPlaying(true);
    music.setMood('surfaceCalm');
    run(8);
    music.setMood('attack');
    expect(music.track).toBe('escapeVelocity');
    expect(elements[1]!.loop).toBe(true);
    run(1);
    expect(live()).toHaveLength(2);
    run(MUSIC_MOODS.surfaceCalm.fadeOutS);
    expect(live()).toEqual([elements[1]]);
    expect(elements[0]!.paused).toBe(true);
  });

  it('does not restart a looping track shared by the next mood', () => {
    const { music, elements, run } = setup();
    music.setPlaying(true);
    music.setMood('destroyerCombat');
    run(3);
    music.setMood('hullDanger');
    music.setMood('destroyerCombat');
    expect(elements).toHaveLength(1);
    expect(elements[0]!.src).toContain('goliath');
    expect(music.mood).toBe('destroyerCombat');
  });

  it('moves through a sequence pool and resumes the rotation on the next visit', () => {
    const { music, elements, run } = setup();
    music.setPlaying(true);
    music.setMood('surfaceCalm');
    run(1);
    elements[0]!.ended = true;
    run(0.1);
    expect(music.track).toBe('pathThroughTheMountains');
    music.setMood('submergedCalm');
    music.setMood('surfaceCalm');
    expect(music.track).toBe('aphelion');
    expect(elements.at(-1)!.src).toContain('aphelion');
  });

  it('leaves silence after a one-off cue ends', () => {
    const { music, elements, run } = setup();
    music.setPlaying(true);
    music.setMood('dive');
    run(1);
    elements[0]!.ended = true;
    run(1);
    expect(elements).toHaveLength(1);
  });

  it('pauses in place and resumes', () => {
    const { music, elements } = setup();
    music.setPlaying(true);
    music.setMood('tension');
    music.setPlaying(false);
    expect(elements[0]!.paused).toBe(true);
    expect(elements[0]!.src).not.toBe('');
    music.setPlaying(true);
    expect(elements[0]!.paused).toBe(false);
  });

  it('does not stack silent elements when the mood changes while stopped', () => {
    const { music, live } = setup();
    music.setMood('surfaceCalm');
    music.setMood('dive');
    music.setMood('submergedCalm');
    expect(live()).toHaveLength(1);
  });

  it('retries a refused play and follows volume and mute changes', async () => {
    const { music, elements, run, settings } = setup();
    music.setMood('chase');
    const element = elements[0]!;
    element.refuse = true;
    music.setPlaying(true);
    await Promise.resolve();
    expect(element.paused).toBe(true);
    element.refuse = false;
    run(1.1);
    expect(element.paused).toBe(false);
    run(MUSIC_MOODS.chase.fadeInS);
    settings.muted = true;
    run(0.1);
    expect(element.volume).toBe(0);
    settings.muted = false;
    settings.musicVolume = 0.5;
    run(0.1);
    expect(element.volume).toBeCloseTo(SOUNDTRACK.intoTheWilds.level * 0.5);
  });

  it('stops everything when the session ends', () => {
    const { music, live } = setup();
    music.setPlaying(true);
    music.setMood('hullDanger');
    music.stop();
    expect(live()).toHaveLength(0);
    expect(music.mood).toBeNull();
  });
});
