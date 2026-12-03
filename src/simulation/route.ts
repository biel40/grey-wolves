import { normalizeHeadingDeg } from './math.ts';
import type { Vec2 } from './types.ts';

/**
 * Waypoint route pilot (pure). While engaged it gives the helmsman a course to the active waypoint
 * every tick, exactly like a `setHeading` order: the boat still turns with its own rudders,
 * inertia and turning circle and is never moved directly. A waypoint counts as reached inside
 * `arrivalRadiusM`, which is kept at least as large as the turning radius so a point close
 * abeam is still reached on the turn instead of being circled forever.
 */
export interface RouteConfig {
  /** Distance at which the active waypoint counts as reached, m. */
  readonly arrivalRadiusM: number;
  /** Largest number of waypoints a route may hold. */
  readonly maxWaypoints: number;
}

export interface RouteState {
  readonly waypoints: readonly Vec2[];
  /** Waypoint being steered for; equals the waypoint count once the route is complete. */
  readonly activeIndex: number;
  /** True while the route pilot is giving course orders. */
  readonly engaged: boolean;
}

export const EMPTY_ROUTE: RouteState = Object.freeze({
  waypoints: Object.freeze([]) as readonly Vec2[],
  activeIndex: 0,
  engaged: false,
});

/** True course from `from` to `to`, degrees [0, 360) (0 = +Z, 90 = +X). */
export function bearingToDeg(from: Vec2, to: Vec2): number {
  return normalizeHeadingDeg((Math.atan2(to.x - from.x, to.z - from.z) * 180) / Math.PI);
}

/** Copies a requested route, dropping invalid points and capping its length. */
export function sanitizeRoute(
  waypoints: readonly Vec2[],
  activeIndex: number,
  engaged: boolean,
  cfg: RouteConfig,
): RouteState {
  const clean = waypoints
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z))
    .slice(0, cfg.maxWaypoints)
    .map((p) => Object.freeze({ x: p.x, z: p.z }));
  const index = Number.isFinite(activeIndex)
    ? Math.min(clean.length, Math.max(0, Math.trunc(activeIndex)))
    : 0;
  return Object.freeze({
    waypoints: Object.freeze(clean),
    activeIndex: index,
    engaged: engaged && index < clean.length,
  });
}

/** Engages (or resumes) the route; a completed route starts again from its first waypoint. */
export function engageRoute(route: RouteState): RouteState {
  if (route.waypoints.length === 0) return route;
  const activeIndex = route.activeIndex >= route.waypoints.length ? 0 : route.activeIndex;
  return { ...route, activeIndex, engaged: true };
}

export function disengageRoute(route: RouteState): RouteState {
  return route.engaged ? { ...route, engaged: false } : route;
}

export interface RouteStep {
  readonly route: RouteState;
  /** Course order for this tick, or null when the route pilot is not steering. */
  readonly headingDeg: number | null;
}

/** Advances past every waypoint already reached, then orders the course to the next one. */
export function stepRoute(route: RouteState, position: Vec2, cfg: RouteConfig): RouteStep {
  if (!route.engaged) return { route, headingDeg: null };
  let index = route.activeIndex;
  while (index < route.waypoints.length) {
    const target = route.waypoints[index]!;
    if (Math.hypot(target.x - position.x, target.z - position.z) > cfg.arrivalRadiusM) break;
    index++;
  }
  if (index >= route.waypoints.length) {
    return { route: { ...route, activeIndex: index, engaged: false }, headingDeg: null };
  }
  const next = index === route.activeIndex ? route : { ...route, activeIndex: index };
  return { route: next, headingDeg: bearingToDeg(position, route.waypoints[index]!) };
}

/** Distance still to run along the route from `position`, m (0 when complete or empty). */
export function routeRemainingM(route: RouteState, position: Vec2): number {
  let total = 0;
  let from = position;
  for (let i = route.activeIndex; i < route.waypoints.length; i++) {
    const p = route.waypoints[i]!;
    total += Math.hypot(p.x - from.x, p.z - from.z);
    from = p;
  }
  return total;
}

/** Time to run `distanceM` at the present speed, s; null when the boat is not making way. */
export function etaS(distanceM: number, speedMps: number, minSpeedMps = 0.3): number | null {
  return speedMps >= minSpeedMps ? distanceM / speedMps : null;
}
