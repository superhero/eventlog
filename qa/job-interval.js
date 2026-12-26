// The rules of the levels of the job-interval step (RFC 0072, "Levels of job-interval"), as pure
// functions, so a test proves each limit with synthetic input (SOP 0021, step 7).
import { spanFacts } from './environment.js';

// A state has two levels when its largest share is at least LEVEL_RATIO times its smallest.
export const LEVEL_RATIO = 1.5;
// Each level needs this number of windows before the frequency can explain the levels. With 8
// windows and 2 in one level, an order by chance separates the frequencies in 1 of 28 cases.
export const LEVEL_WINDOWS = 2;

// One window: the CPU time of the database as a share of one core, and, from the span counters at
// its two edges, the mean frequency of the run CPUs, the CPU time of the neighbors and of the
// other work, and the cycles of the run CPUs as a share of one core at the base frequency. The
// cycles do not depend on the frequency. They are of all work on the run CPUs, not only of the
// database. A value that is not known is null.
export function windowFacts(usageUsec, elapsedUsec, changes)
{
  const facts = changes ? spanFacts([changes], usageUsec) : null;
  const cpus = Object.values(changes?.cpus ?? {});
  const known = cpus.length > 0 && changes.ms > 0 && cpus.every(cpu => typeof cpu.del === 'number' && cpu.base_frequency_khz > 0);
  return {
    share: usageUsec / elapsedUsec,
    cycles_share: known ? cpus.reduce((total, cpu) => total + cpu.del / cpu.base_frequency_khz, 0) / changes.ms : null,
    mean_frequency_khz: facts?.mean_frequency_khz ?? null,
    neighbor_usec: facts?.neighbor_usec ?? null,
    other_work_usec: facts?.other_work_usec ?? null,
    core_throttle_count: facts?.core_throttle_count ?? null,
  };
}

// The largest value over the smallest, or null when a value is not known or not above zero.
export const levelRatio = values => values.length > 0 && values.every(value => typeof value === 'number' && value > 0) ? Math.max(...values) / Math.min(...values) : null;

// The levels of one state over its measured windows. The windows split at the geometric mean of
// the smallest and the largest share. The frequency separates the levels when each window of the
// low level has a higher mean frequency than each window of the high level: the same work takes
// less CPU time at a higher frequency. Then the ratio of the cycles tells if the work itself is
// the same in the two levels. The levels use the share of the state itself, not the net share,
// because the paused window of a row has a level of its own.
export function levels(windows)
{
  const value = (list, key) => list.map(window => window[key]);
  const share = levelRatio(value(windows, 'share')), cycles = levelRatio(value(windows, 'cycles_share'));
  const report = verdict => ({ share_ratio: share, cycles_ratio: cycles, verdict });
  if (share === null) return report('not known');
  if (share < LEVEL_RATIO) return report('one level');
  const middle = Math.sqrt(Math.max(...value(windows, 'share')) * Math.min(...value(windows, 'share')));
  const [low, high] = [windows.filter(window => window.share < middle), windows.filter(window => window.share >= middle)];
  if (Math.min(low.length, high.length) < LEVEL_WINDOWS) return report('two levels, one with too few windows');
  if (value(windows, 'mean_frequency_khz').some(frequency => typeof frequency !== 'number')) return report('two levels, the frequency is not known');
  if (Math.min(...value(low, 'mean_frequency_khz')) <= Math.max(...value(high, 'mean_frequency_khz'))) return report('two levels, the frequency does not separate them');
  return report(cycles !== null && cycles < LEVEL_RATIO ? 'two levels, the frequency separates them and the cycles have one level' : 'two levels, the frequency separates them');
}
