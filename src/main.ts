/**
 * Composition root: creates the engine and the app, wires app-level lifecycle
 * (HMR, fatal errors, PWA updates). Game logic lives in the layers under src/.
 */
import './style.css';
import './ui/periscopeOptics.css';
import './ui/naval.css';
import './ui/settingsPanel.css';
import './ui/titleScreen.css';
import './ui/controlsGuide.css';
import './ui/school.css';
import { GameApp } from './app/gameApp.ts';
import { getLocale, readStoredLocale, setLocale, t } from './i18n/index.ts';
import {
  isGraphicsQuality,
  isLightingPreset,
  readGraphicsPreferences,
} from './core/visualSettings.ts';
import {
  DEFAULT_RENDER_ENGINE_OPTIONS,
  RenderEngine,
  WebGLUnavailableError,
} from './rendering/engine.ts';
import { getQualityProfile } from './rendering/quality.ts';
import { translateTree } from './ui/dom.ts';
import { safeLocalStorage } from './ui/uiPreferences.ts';

// Language first, so every screen (including boot and fatal errors) is built translated.
setLocale(readStoredLocale(safeLocalStorage()));
document.documentElement.lang = getLocale();
translateTree(document.body);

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
    error instanceof WebGLUnavailableError ? t('fatal.webgl') : t('fatal.generic');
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
  // `?debug` shows the developer readouts; `?debug=vectors` also draws the navigation vectors.
  const debugMode = !params.has('debug')
    ? 'off'
    : params.get('debug') === 'vectors'
      ? 'vectors'
      : 'panel';
  // Dev builds: `?navalfx`, `?depthtest`, `?oceantest`, `?destroyer`, `?convoy`, `?encounter`,
  // `?camdebug` / `?debug=camera`, `?colliders` show dev tools (compiled out of production).
  const cameraCollisionDebug =
    import.meta.env.DEV && (params.has('camdebug') || params.get('debug') === 'camera');
  const hullContactDebug = import.meta.env.DEV && params.has('colliders');
  const navalSandbox = import.meta.env.DEV && params.has('navalfx');
  const depthTestPanel = import.meta.env.DEV && params.has('depthtest');
  const oceanTestPanel = import.meta.env.DEV && params.has('oceantest');
  const convoySandbox = import.meta.env.DEV && params.has('convoy');
  const encounterDebug = import.meta.env.DEV && params.has('encounter');
  const navalAiDebug = import.meta.env.DEV && (params.has('aidebug') || params.has('combatdebug'));
  const impactTestPanel =
    import.meta.env.DEV &&
    (params.has('impacttest') ||
      params.has('impactfx') ||
      params.has('blasttest') ||
      params.has('underwatertest'));
  const destroyerSandbox =
    import.meta.env.DEV && (params.has('destroyer') || params.has('enemysandbox') || convoySandbox);
  // The title screen opens the game; dev panels and `?skipmenu` go straight to the patrol.
  const mainMenu =
    !navalSandbox &&
    !depthTestPanel &&
    !oceanTestPanel &&
    !destroyerSandbox &&
    !encounterDebug &&
    !navalAiDebug &&
    !impactTestPanel &&
    !cameraCollisionDebug &&
    !hullContactDebug &&
    !params.has('skipmenu');
  const storedGraphics = readGraphicsPreferences(safeLocalStorage());
  const qualityParam = params.get('quality') ?? '';
  const lightingParam = params.get('lighting') ?? '';
  const quality = isGraphicsQuality(qualityParam) ? qualityParam : storedGraphics.quality;
  const renderScale = storedGraphics.renderScale;

  const renderEngine = new RenderEngine(canvas, {
    ...DEFAULT_RENDER_ENGINE_OPTIONS,
    maxPixelRatio: getQualityProfile(quality).maxPixelRatio,
    renderScale,
  });
  // Dev only: `?uboatstudio` shows the Type VIIC master model on a review stage instead of the game.
  if (import.meta.env.DEV && params.has('uboatstudio')) {
    document.getElementById('boot')?.remove();
    let stopStudio: (() => void) | null = null;
    void import('./rendering/uboatStudio.ts').then(({ startUboatStudio }) => {
      stopStudio = startUboatStudio(renderEngine.engine, params);
    });
    return () => {
      stopStudio?.();
      renderEngine.dispose();
    };
  }
  let app: GameApp;
  try {
    app = new GameApp({
      engine: renderEngine.engine,
      uiRoot,
      focusTarget: canvas,
      quality,
      renderScale,
      ...(isLightingPreset(lightingParam) ? { lighting: lightingParam } : {}),
      onQualityChange: (nextQuality) => {
        renderEngine.setMaxPixelRatio(getQualityProfile(nextQuality).maxPixelRatio);
      },
      onRenderScaleChange: (nextScale) => {
        renderEngine.setRenderScale(nextScale);
      },
      debugMode,
      navalSandbox,
      depthTestPanel,
      oceanTestPanel,
      destroyerSandbox,
      encounterDebug,
      navalAiDebug,
      impactTestPanel,
      cameraCollisionDebug,
      hullContactDebug,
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

  if (import.meta.env.DEV && oceanTestPanel) {
    void import('./gameplay/oceanValidationScenario.ts').then(
      ({ createOceanValidationScenario }) => {
        app.loadScenario(createOceanValidationScenario());
      },
    );
  } else if (import.meta.env.DEV && params.get('colliders') === 'ram') {
    void import('./gameplay/collisionScenario.ts').then(({ createCollisionScenario }) => {
      app.loadScenario(createCollisionScenario());
    });
  } else if (import.meta.env.DEV && params.has('pack')) {
    void import('./gameplay/packSandboxScenario.ts').then(({ createPackSandboxScenario }) => {
      app.loadScenario(createPackSandboxScenario());
    });
  } else if (import.meta.env.DEV && convoySandbox) {
    void import('./gameplay/convoySandboxScenario.ts').then(({ createConvoySandboxScenario }) => {
      app.loadScenario(createConvoySandboxScenario());
    });
  } else if (import.meta.env.DEV && destroyerSandbox) {
    const classParam = params.get('class');
    const presetParam = params.get('preset');
    void import('./gameplay/destroyerSandboxScenario.ts').then(
      ({ createDestroyerSandboxScenario, isDestroyerRoutePresetId }) => {
        app.loadScenario(
          createDestroyerSandboxScenario({
            ...(classParam === 'tribal' ? { shipClass: 'tribalClassDestroyer' as const } : {}),
            ...(classParam === 'both' ? { compareBothClasses: true } : {}),
            ...(presetParam && isDestroyerRoutePresetId(presetParam)
              ? { preset: presetParam }
              : {}),
            ...(classParam === 'both' ? { perceptionEnabled: false } : {}),
          }),
        );
      },
    );
  }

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
