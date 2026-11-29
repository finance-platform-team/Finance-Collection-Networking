import { CHECKIN_MATCHED_M, CHECKIN_RADIUS_M, type CheckInProximity } from '../lib/checkInRules';

interface Point {
  lat: number;
  lng: number;
}

interface LocationRadarProps {
  /** The account's approved location — the radar's centre. null = nothing to compare (first location). */
  account: Point | null;
  /** The agent's reading. */
  agent: Point & { accuracy: number };
  proximity: CheckInProximity | null;
  lowAccuracy: boolean;
  distance: number | null;
}

const SIZE = 200;
const C = SIZE / 2;
const MAX_R = 84;
/** Beyond this the agent sits on the outer edge, pointing the right way. */
const MAX_D = 5000;

/** Log scale so 10 m, 500 m and 5 km all fit on one small radar. */
function scale(d: number): number {
  return (MAX_R * Math.log10(1 + Math.min(d, MAX_D))) / Math.log10(1 + MAX_D);
}

/** Bearing in radians from a to b (0 = north, clockwise). */
function bearing(a: Point, b: Point): number {
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLng);
  return Math.atan2(y, x);
}

/**
 * Self-drawn "radar" of the Check In: the account at the centre, the matched and
 * allowed-radius rings around it, and the agent placed by real bearing on a log
 * distance scale. Pure SVG — no map tiles, so nothing for the code-app CSP to block.
 */
export default function LocationRadar({ account, agent, proximity, lowAccuracy, distance }: LocationRadarProps) {
  const tone = lowAccuracy ? 'warn' : proximity === 'away' ? 'warn' : proximity ? 'ok' : 'plain';
  let ax = C;
  let ay = C;
  let beyond = false;
  if (account && distance != null) {
    const r = scale(distance);
    const t = bearing(account, agent);
    ax = C + r * Math.sin(t);
    ay = C - r * Math.cos(t);
    beyond = distance > MAX_D;
  }
  const halo = Math.max(9, Math.min(MAX_R, scale(agent.accuracy)));
  const rMatched = scale(CHECKIN_MATCHED_M);
  const rRadius = scale(CHECKIN_RADIUS_M);

  return (
    <svg className={`ci-radar ci-radar-${tone}`} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label="Your position relative to the account">
      <defs>
        <clipPath id="ci-radar-clip">
          <circle cx={C} cy={C} r={MAX_R + 8} />
        </clipPath>
      </defs>
      <circle className="ci-radar-bg" cx={C} cy={C} r={MAX_R + 8} />
      <g className="ci-radar-grid">
        <line x1={C} y1={C - MAX_R - 8} x2={C} y2={C + MAX_R + 8} />
        <line x1={C - MAX_R - 8} y1={C} x2={C + MAX_R + 8} y2={C} />
        <circle cx={C} cy={C} r={MAX_R} />
      </g>
      {account && (
        <>
          <circle className="ci-radar-zone" cx={C} cy={C} r={rRadius} />
          <circle className="ci-radar-ring" cx={C} cy={C} r={rRadius} />
          <circle className="ci-radar-ring ci-radar-ring-in" cx={C} cy={C} r={rMatched} />
          <text className="ci-radar-label" x={C + 3} y={C - rRadius - 3}>
            {CHECKIN_RADIUS_M} m
          </text>
          <text className="ci-radar-label" x={C + 3} y={C - rMatched - 3}>
            {CHECKIN_MATCHED_M} m
          </text>
          {distance != null && distance > 3 && <line className="ci-radar-path" x1={C} y1={C} x2={ax} y2={ay} />}
        </>
      )}
      <g clipPath="url(#ci-radar-clip)">
        <circle className="ci-radar-halo" cx={ax} cy={ay} r={halo} />
      </g>
      {account && (
        <g className="ci-radar-account" transform={`translate(${C} ${C})`}>
          <rect x={-7} y={-7} width={14} height={14} rx={4} />
        </g>
      )}
      <circle className="ci-radar-pulse" cx={ax} cy={ay} r={7} />
      <circle className="ci-radar-agent" cx={ax} cy={ay} r={6.5} />
      {beyond && (
        <text className="ci-radar-label ci-radar-beyond" x={ax} y={ay + (ay > C ? -12 : 18)} textAnchor="middle">
          further
        </text>
      )}
      <text className="ci-radar-n" x={C} y={11} textAnchor="middle">
        N
      </text>
    </svg>
  );
}
