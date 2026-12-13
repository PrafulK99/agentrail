import { MAP_BRANCHES, type MapBranch, type MapThing } from './journey-report';

/**
 * Where the Map draws each thing: the
 * agent in the centre, a branch for each kind of thing, and the things of a
 * branch spread evenly along it. Angles in radians, 0 to the right; the
 * project's files are centred on the right, the rest follow clockwise.
 */

export interface MapLayout {
  hubs: { branch: MapBranch; angle: number; things: number }[];
  leaves: { thing: MapThing; angle: number }[];
}

// The space between two branches, so each reads as its own.
const BRANCH_GAP = 0.3;

export function mapLayout(things: readonly MapThing[]): MapLayout {
  const branches = MAP_BRANCHES.filter((branch) =>
    things.some((thing) => thing.branch === branch),
  );
  const per =
    things.length === 0
      ? 0
      : (2 * Math.PI - BRANCH_GAP * branches.length) / things.length;
  const files = things.filter((thing) => thing.branch === 'files').length;
  let angle = -(files * per) / 2;
  const hubs: MapLayout['hubs'] = [];
  const leaves: MapLayout['leaves'] = [];
  for (const branch of branches) {
    const own = things.filter((thing) => thing.branch === branch);
    const start = angle;
    for (const thing of own) {
      leaves.push({ thing, angle: angle + per / 2 });
      angle += per;
    }
    hubs.push({ branch, angle: (start + angle) / 2, things: own.length });
    angle += BRANCH_GAP;
  }
  return { hubs, leaves };
}
