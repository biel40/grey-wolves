/**
 * Composition root: creates the engine and the app, wires app-level lifecycle
 * (HMR, fatal errors, PWA updates). Game logic lives in the layers under src/.
 */
import './style.css';
import './ui/naval.css';
import './ui/titleScreen.css';
import { GameApp } from './app/gameApp.ts';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  isGraphicsQuality,
  isLightingPreset,
} from './core/visualSettings.ts';
import {
  DEFAULT_RENDER_ENGINE_OPTIONS,
  RenderEngine,
  WebGLUnavailableError,
} from './rendering/engine.ts';
import { getQualityProfile } from './rendering/quality.ts';

function byId<T extends HTMLElement>(id: string, type: abstract new (...args: never[]) => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing #${id}`);
  return element;
}

function showFatal(error: unknown): void {
  console.error(error);
  const panel = document.getElementById('fatal');
  const message = document.getElementById('fatal-message');
  if (!panel || !message) return;
  message.textContent =
    error instanceof WebGLUnavailableError
      ? 'GREY WOLVES needs WebGL. Enable hardware acceleration or try another browser.'
      : 'Something went wrong while running the simulation. Reloading usually fixes it.';
  document
    .getElementById('fatal-reload')
    ?.addEventListener('click', () => location.reload(), { once: true });
  panel.hidden = false;
  document.getElementById('boot')?.remove();
}

function start(): () => void {
  const canvas = byId('scene', HTMLCanvasElement);
  const uiRoot = byId('ui', HTMLElement);
  const params = new URLSearchParams(location.search);
  const debugVisible = params.has('debug');
  // Dev builds: `?navalfx` and `?depthtest` show dev testing panels (compiled out of production).
  const navalSandbox = import.meta.env.DEV && params.has('navalfx');
  const depthTestPanel = import.meta.env.DEV && params.has('depthtest');
  // The title screen opens the game; dev panels and `?skipmenu` go straight to the patrol.
  const mainMenu = !navalSandbox && !depthTestPanel && !params.has('skipmenu');
  const qualityParam = params.get('quality') ?? '';
  const lightingParam = params.get('lighting') ?? '';
  const quality = isGraphicsQuality(qualityParam) ? qualityParam : DEFAULT_GRAPHICS_QUALITY;
  const lighting = isLightingPreset(lightingParam) ? lightingParam : DEFAULT_LIGHTING_PRESET;

  const renderEngine = new RenderEngine(canvas, {
    ...DEFAULT_RENDER_ENGINE_OPTIONS,
    maxPixelRatio: getQualityProfile(quality).maxPixelRatio,
  });
  let app: GameApp;
  try {
    app = new GameApp({
      engine: renderEngine.engine,
      uiRoot,
      focusTarget: canvas,
      quality,
      lighting,
      onQualityChange: (nextQuality) => {
        renderEngine.setMaxPixelRatio(getQualityProfile(nextQuality).maxPixelRatio);
      },
      debugVisible,
      navalSandbox,
      depthTestPanel,
      mainMenu,
      reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
      webGLVersion: renderEngine.webGLVersion,
      gpuDescription: renderEngine.gpuDescription,
      onFatalError: (error) => {
        app.dispose();
        showFatal(error);
      },
    });
  } catch (error) {
    renderEngine.dispose();
    throw error;
  }

  document.getElementById('boot')?.remove();
  canvas.focus({ preventScroll: true });

  return () => {
    app.dispose();
    renderEngine.dispose();
  };
}

try {
  const stop = start();
  // Dev only: tear everything down before a hot update re-runs this module, so no
  // engine, listener or loop is duplicated.
  import.meta.hot?.dispose(stop);

  if (import.meta.env.PROD) {
    void import('./ui/pwaUpdate.ts').then(({ setupPwaUpdates }) =>
      setupPwaUpdates(byId('ui', HTMLElement)),
    );
  }
} catch (error) {
  showFatal(error);
}
